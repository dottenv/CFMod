// Страница «Заказы» CrmFix:
//  • иконки рядом с номером заказа: комментарии, задачи, перемещения;
//  • пункт «Добавить комментарий» и «Перемещение» в контекстном меню таблицы;
//  • счётчики читаются отдельно от номера, чтобы не склеиваться с ним.
(() => {
  if (window.__crmfixOrdersMounted) return;
  window.__crmfixOrdersMounted = true;

  // Должно совпадать с константами в background.js.
  const TRANSFER_TO_SC_ID = "__crmfix_to_service_center__";
  const TRANSFER_TO_SC_NAME = "Отправлен в СЦ";
  const TRANSFER_ARRIVED_TO_SC_ID = "__crmfix_arrived_service_center__";
  const TRANSFER_ARRIVED_TO_SC_NAME = "Прибыл в СЦ";
  const TRANSFER_CUSTOM_OPTIONS = [
    { id: TRANSFER_TO_SC_ID, name: TRANSFER_TO_SC_NAME },
    { id: TRANSFER_ARRIVED_TO_SC_ID, name: TRANSFER_ARRIVED_TO_SC_NAME }
  ];
  // Статус «Аутсорсер в работе» — тот же id, что и в автоматике background.
  const OUTSOURCER_STATUS_ID = "28175252-43bd-11e8-810a-005056011ef2";

  // CFMod пишет служебные маркеры в обычный комментарий CrmFix: так история
  // перемещений и задачи синхронизируются между ПК. Маркеры пользователю
  // показывать не нужно — они остаются в данных, но скрываются в UI.
  // Общий регекс с backreference: начало и конец одного и того же типа.
  const TRANSFER_MARKER_RE = /\[crmfix-(transfer|task):v1\][\s\S]*?(?:\[\/crmfix-\1:v1\]|$)/g;

  function transferMarkerCount(text) {
    return (String(text || "").match(/\[crmfix-(?:transfer|task):v1\]/g) || []).length;
  }

  function stripTransferMarkers(text) {
    return String(text || "")
      .replace(TRANSFER_MARKER_RE, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function looksLikeCommentItem(el) {
    if (!el || el === document.body || el === document.documentElement) return false;
    if (el.tagName && el.tagName.toLowerCase() === "li") return true;
    const cls = typeof el.className === "string" ? el.className : "";
    return /comment|history|log|event|note|message|record|entry|feed|timeline|activity|item/i.test(cls);
  }

  /** Скрываем служебные комментарии в живой истории заказа CrmFix. */
  function hideTransferMarkers(root = document.body) {
    if (!root || (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE)) return;
    const starts = new Set();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        return transferMarkerCount(node.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      }
    });
    while (walker.nextNode() && starts.size < 200) {
      const el = walker.currentNode.parentElement;
      if (el) starts.add(el);
    }

    for (const start of starts) {
      if (!start.isConnected || transferMarkerCount(start.textContent) !== 1) continue;
      let target = start;
      for (let cur = start; cur && cur !== document.body && cur !== document.documentElement; cur = cur.parentElement) {
        if (transferMarkerCount(cur.textContent) !== 1) break;
        if (looksLikeCommentItem(cur)) target = cur;
      }
      if (!target.isConnected || transferMarkerCount(target.textContent) !== 1) continue;
      target.dataset.crmfixTransferHidden = "1";
      target.style.setProperty("display", "none", "important");
    }
  }

  const state = {
    map: {},
    ids: {},
    // Число открытых задач по номеру заказа — читается из chrome.storage.local.todoState.
    taskCounts: {},
    error: "",
    loading: false,
    context: null,
    drawer: { num: null, tab: null, seq: 0 },
    reloadRetryScheduled: false,
    // Ровно одна тихая повторная попытка при временной недоступности CrmFix.
    apiRetryScheduled: false
  };

  // Наблюдатель сетки объявляем заранее: decorateAll() отключает его на время
  // своего прохода, чтобы наши же DOM-изменения не вызывали новый проход.
  let gridObserver = null;
  let gridEl = null;

  // Плоская SVG-иконка «комментарий с точками» — без внешних шрифтов.
  const COMMENT_ICON_HTML = `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="14" height="14" aria-hidden="true">
      <path fill="currentColor" d="M512 240c0 114.9-114.9 208-256 208-18.7 0-37.1-2.2-55.3-6.4L16 432l14.4-56.3C2.6 316.5 0 278.7 0 240 0 125.1 114.9 32 256 32s256 92.9 256 208z"/>
      <circle cx="160" cy="240" r="24" fill="currentColor"/>
      <circle cx="256" cy="240" r="24" fill="currentColor"/>
      <circle cx="352" cy="240" r="24" fill="currentColor"/>
    </svg><span class="cnt" aria-hidden="true"></span>`;

  /** Подпись отметки: количество комментариев + текст последнего. */
  function commentIconTitle(info) {
    const count = Math.max(0, Number(info && info.count) || 0);
    const text = String((info && info.text) || "");
    return count > 0 ? `Комментарии (${count}): ${text}` : `Комментарий: ${text}`;
  }

  /** Обновить счётчик на уже существующей отметке (AG Grid переиспользует строки). */
  function setCommentCount(icon, info) {
    const count = Math.max(0, Number(info && info.count) || 0);
    icon.classList.toggle("has-comments", count > 0);
    const badge = icon.querySelector(".cnt");
    if (badge) badge.textContent = count > 99 ? "99+" : String(count);
    icon.setAttribute("aria-label", count > 0
      ? `Комментарии к заказу: ${count}`
      : "Комментарий к заказу");
  }

  function setTaskCount(icon, count) {
    const n = Math.max(0, Number(count) || 0);
    icon.classList.toggle("has-tasks", n > 0);
    const badge = icon.querySelector(".cnt");
    if (badge) badge.textContent = n > 99 ? "99+" : String(n);
    icon.setAttribute("aria-label", n > 0
      ? `Открытые задачи по заказу: ${n}`
      : "Задачи по заказу");
    icon.title = n > 0
      ? `Задачи по заказу: ${n} (открыть планер)`
      : "Задачи по заказу (открыть планер)";
  }

  // Та же плоская иконка в стиле COMMENT_ICON_HTML: чек-лист задач.
  const TASK_ICON_HTML = `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="14" height="14"
         fill="none" stroke="currentColor" stroke-width="2"
         stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M9 6h11M9 12h11M9 18h11"></path>
      <path d="m3 6 1.5 1.5L7 5"></path>
      <path d="m3 12 1.5 1.5L7 11"></path>
      <path d="m3 18 1.5 1.5L7 17"></path>
    </svg><span class="cnt" aria-hidden="true"></span>`;

  // Иконка «грузовик» для badge перемещения.
  const TRANSFER_ICON_HTML = `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 512" width="13" height="13" aria-hidden="true">
      <path fill="currentColor" d="M624 352h-16V243.9c0-12.7-5.1-24.9-14.1-33.9L494 110.1c-9-9-21.2-14.1-33.9-14.1H416V48c0-26.5-21.5-48-48-48H48C21.5 0 0 21.5 0 48v320c0 26.5 21.5 48 48 48h16c0 53 43 96 96 96s96-43 96-96h128c0 53 43 96 96 96s96-43 96-96h48c8.8 0 16-7.2 16-16v-32c0-8.8-7.2-16-16-16zM160 464c-26.5 0-48-21.5-48-48s21.5-48 48-48 48 21.5 48 48-21.5 48-48 48zm320 0c-26.5 0-48-21.5-48-48s21.5-48 48-48 48 21.5 48 48-21.5 48-48 48zm80-208H414.5l-50.7-50.7c-5.9-5.9-9.3-13.9-9.3-22.3V128h27.3l96.6 96.6c4.5 4.5 7.1 10.6 7.1 17v66.4z"/>
    </svg>`;

  function isOrdersPage() {
    try {
      const path = location.pathname.replace(/\/+$/, "");
      return path === "/orders" || path.endsWith("/orders");
    } catch (_) {
      return false;
    }
  }

  function normNum(text) {
    const value = String(text || "")
      .replace(/[\s\u00a0\u200b]/g, "")
      .replace(/[\u2010-\u2015\u2212]/g, "-");
    const m = value.match(/(\d+-\d+)/);
    return m ? m[1] : "";
  }

  function rowOf(el) {
    return el && el.closest ? el.closest(".ag-row") : null;
  }

  let cachedNumberColId = null;

  function findNumberColId() {
    if (cachedNumberColId) return cachedNumberColId;
    const headers = document.querySelectorAll('.ag-header-cell, [role="columnheader"]');
    for (const header of headers) {
      const text = String(header.innerText || header.textContent || "").replace(/[\s\u00a0\u200b]/g, "");
      if (!/номерзаказа/i.test(text) && !/^number$/i.test(text.trim())) continue;
      const id =
        header.getAttribute("col-id") ||
        header.getAttribute("data-field") ||
        header.dataset.colId ||
        header.dataset.field;
      if (id) {
        cachedNumberColId = id;
        return id;
      }
    }
    return null;
  }

  function findNumberCell(row) {
    if (!row) return null;
    const selectors = [
      '.ag-cell[col-id="Number"]',
      '.ag-cell[data-field="Number"]',
      '.ag-cell[col-id="Номер заказа"]',
      '[role="gridcell"][col-id="Number"]'
    ];
    for (const selector of selectors) {
      const cell = row.querySelector(selector);
      if (cell) return cell;
    }
    const colId = findNumberColId();
    if (colId) {
      for (const cell of row.querySelectorAll(".ag-cell")) {
        if (cell.getAttribute("col-id") === colId || cell.getAttribute("data-field") === colId) {
          return cell;
        }
      }
    }
    return null;
  }

  /**
   * Ячейка номера содержит наши бейджи комментариев/задач/перемещений.
   * innerText склеивает их с номером ("2644-01818 \n1"), а normNum удаляет
   * переводы строк — получался несуществующий номер "2644-018181".
   * Читаем только текст самой ячейки, минуя CFMod-иконки; запасной путь —
   * первая строка, как в content/todo.js.
   */
  const OWN_NUMBER_SKIP = ".crmfix-orders-icon, .crmfix-task-icon, .crmfix-transfer-badge, .cnt, .lbl";
  function ownNumberText(cell) {
    if (!cell) return "";
    let out = "";
    for (const node of Array.from(cell.childNodes || [])) {
      if (node.nodeType === 3) {
        out += String(node.nodeValue || "");
      } else if (node.nodeType === 1 && typeof node.matches === "function" && !node.matches(OWN_NUMBER_SKIP)) {
        out += String(node.innerText || node.textContent || "");
      }
    }
    return out || String(cell.innerText || cell.textContent || "").split(/\r?\n/)[0];
  }

  function numOfRow(row) {
    const cell = findNumberCell(row);
    return cell ? normNum(ownNumberText(cell)) : "";
  }

  // После нажатия ↻ в chrome://extensions старый content script в открытой
  // вкладке на время теряет связь с новым service worker. Это не ошибка страницы:
  // делаем одну тихую повторную попытку и не пугаем пользователя консолью.
  const RELOAD_RETRY_DELAY_MS = 350;

  // Единый мост в background (shared/ui/bridge.js): таймаут, один тихий
  // повтор после перезапуска воркера и одинаковые тексты ошибок.
  const { send } = window.__cfBridge.createBridge({
    timeoutMs: 20000,
    retryDelayMs: RELOAD_RETRY_DELAY_MS,
    timeoutText: "Нет ответа от расширения.",
    brokenText: "Связь с расширением прервалась.",
    finalText: "CFMod сейчас перезапускается. Если данные не появятся — обновите страницу."
  });

  function injectStyle() {
    // Единые токены/компоненты уже публикуются branding.js; вызов идемпотентен.
    if (window.__cfUi && typeof window.__cfUi.injectUiStyles === "function") {
      window.__cfUi.injectUiStyles(document);
    }
    if (document.getElementById("crmfix-orders-style")) return;
    const style = document.createElement("style");
    style.id = "crmfix-orders-style";
    style.textContent = `
      .crmfix-orders-icon {
        position: relative;
        display: inline-flex; align-items: center; justify-content: center;
        width: 22px; height: 22px; margin-left: 8px; border-radius: var(--cf-radius-sm);
        background: var(--cf-warn-strong-bg); color: var(--cf-warn-strong);
        border: 1px solid var(--cf-warn-strong-border); box-shadow: var(--cf-shadow-icon);
        cursor: pointer; vertical-align: middle; flex: 0 0 auto; user-select: none;
        transition: background var(--cf-motion-fast), transform var(--cf-motion-fast);
      }
      .crmfix-orders-icon svg { width: 14px; height: 14px; display: block; }
      .crmfix-orders-icon:hover { background: var(--cf-warn-hover-bg); transform: translateY(-1px); }
      /* Счётчик комментариев — компактная antd-подобная плашка у угла иконки. */
      .crmfix-orders-icon .cnt {
        position: absolute; top: -6px; right: -7px;
        display: none; align-items: center; justify-content: center;
        min-width: 15px; height: 15px; padding: 0 3px;
        border: 1px solid var(--cf-white); border-radius: var(--cf-radius-pill);
        background: var(--cf-err); color: var(--cf-white);
        font: 700 9px / 1 var(--cf-font); white-space: nowrap;
        box-sizing: border-box; pointer-events: none;
      }
      .crmfix-orders-icon.has-comments .cnt { display: inline-flex; }
      /* Задачи: тот же antd-подобный ряд иконок, но синяя палитра cf-токенов. */
      .crmfix-orders-icon.is-task {
        background: var(--cf-info-bg); color: var(--cf-primary-dark);
        border-color: var(--cf-info-border); box-shadow: var(--cf-shadow-1);
      }
      .crmfix-orders-icon.is-task:hover { background: var(--cf-primary-soft); }
      .crmfix-orders-icon.has-tasks .cnt { display: inline-flex; }
      .crmfix-orders-menu-option .crmfix-orders-menu-text { color: var(--cf-black); }

      /* Badge текущего перемещения */
      .crmfix-transfer-badge {
        display: inline-flex; align-items: center; gap: 4px;
        height: 22px; max-width: 170px; padding: 0 7px; margin-left: 6px;
        border-radius: var(--cf-radius-sm); font-size: 11px; font-weight: 600; line-height: 1;
        background: var(--cf-warn-bg); color: var(--cf-warn); border: 1px solid var(--cf-warn-border);
        cursor: pointer; vertical-align: middle; user-select: none;
        transition: background var(--cf-motion-fast), transform var(--cf-motion-fast);
      }
      /* Аутсорсер — оранжевый, «Отправлен в СЦ» — синий (в пути),
         «Прибыл в СЦ» — зелёный. */
      .crmfix-transfer-badge.is-sent {
        background: var(--cf-info-bg); color: var(--cf-primary-dark); border-color: var(--cf-info-border);
      }
      .crmfix-transfer-badge.is-arrived {
        background: var(--cf-ok-bg); color: var(--cf-ok-fg); border-color: var(--cf-ok-border);
      }
      .crmfix-transfer-badge svg { width: 13px; height: 13px; display: block; flex: 0 0 auto; }
      .crmfix-transfer-badge .lbl {
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      }
      .crmfix-transfer-badge:hover { transform: translateY(-1px); filter: brightness(.97); }

      /* Правый offcanvas вместо центрированной модалки: таблица заказов
         остаётся видимой и кликабельной, backdrop не используется.
         Геометрия и z-index — прежние; палитра приходит из shared/ui/tokens.css. */
      .crmfix-drawer.cf-panel {
        position: fixed; top: 0; right: 0; bottom: 0;
        width: 380px; max-width: calc(100vw - 24px);
        z-index: 2147483002; display: flex; flex-direction: column;
        background: var(--cf-white); color: var(--cf-text);
        border: 0; border-left: 1px solid var(--cf-border); border-radius: 0;
        box-shadow: var(--cf-shadow-drawer); overflow: visible;
        font: var(--cf-font-size) / var(--cf-line-height) var(--cf-font);
        /* Единая анимация открытия offcanvas: те же токены движения, что у
           планера Todo — сдвиг справа + лёгкое проявление. Токены и
           reduced-motion-гарант живут в shared/ui/components.css (.cf-panel). */
        opacity: .6; transform: translateX(100%);
        transition: transform var(--cf-motion-slow) var(--cf-ease-out),
                    opacity var(--cf-motion-slow) var(--cf-ease-out);
      }
      .crmfix-drawer.is-open { opacity: 1; transform: translateX(0); }
      .crmfix-drawer * { box-sizing: border-box; }
      .crmfix-drawer-head.cf-panel__head {
        flex: 0 0 auto; padding: 12px 14px 10px; border-bottom: 1px solid var(--cf-border-soft);
        background: linear-gradient(180deg, var(--cf-soft), var(--cf-white));
      }
      /* Верхний ряд: только маркер CF и номер заказа; закрытие перенесено в строку табов. */
      .crmfix-drawer-top { display: flex; align-items: center; gap: var(--cf-space-2); }
      .crmfix-drawer-order { display: flex; align-items: center; gap: var(--cf-space-2); min-width: 0; font-size: 14px; font-weight: 700; }
      .crmfix-drawer-order .title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .crmfix-drawer-mark {
        display: inline-flex; align-items: center; justify-content: center;
        width: 28px; height: 28px; border-radius: var(--cf-radius); flex: 0 0 auto;
        background: var(--cf-primary); color: var(--cf-white); font-size: 11px; font-weight: 700;
      }
      .crmfix-drawer-close.cf-panel__close {
        width: 26px; height: 26px; flex: 0 0 auto; margin-left: auto; display: grid; place-items: center;
        border: 1px solid var(--cf-border); border-radius: var(--cf-radius-sm);
        background: var(--cf-white); color: var(--cf-muted-2);
        font-size: 14px; line-height: 1; cursor: pointer; padding: 0;
      }
      .crmfix-drawer-close:hover { border-color: var(--cf-primary); color: var(--cf-primary); }

      /* Переключатель разделов: две равные кнопки с читаемым активным состоянием;
         кнопка закрытия стоит в той же строке после табов, справа. */
      .crmfix-drawer-tabs.cf-tabs {
        display: flex; align-items: stretch;
        min-height: 34px; margin-top: 10px; padding: 3px; gap: 4px;
        border: 1px solid var(--cf-border); border-radius: var(--cf-radius); background: var(--cf-soft);
      }
      .crmfix-drawer-tabs button[data-tab] {
        flex: 1 1 0; min-width: 0; height: 26px; padding: 0 6px;
        border: 1px solid transparent; border-radius: var(--cf-radius-sm);
        background: transparent; color: var(--cf-text-2); font: inherit; font-size: 12px;
        font-weight: 600; cursor: pointer;
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      }
      .crmfix-drawer-tabs button[data-tab]:hover { color: var(--cf-primary); background: var(--cf-primary-soft); }
      .crmfix-drawer-tabs button[data-tab].is-active {
        background: var(--cf-white); color: var(--cf-primary-dark);
        border-color: var(--cf-border); box-shadow: var(--cf-shadow-1);
      }

      /* Лента перемещений: вертикальный таймлайн. Новые записи — сверху,
         каждая запись — маркер на общей вертикальной линии. */
      .crmfix-transfer-title {
        margin: 0 0 var(--cf-space-3); color: var(--cf-muted);
        font-size: 11px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase;
      }
      .crmfix-transfer-timeline {
        position: relative; display: flex; flex-direction: column;
        gap: var(--cf-space-3); min-width: 0; max-width: 100%;
      }
      .crmfix-transfer-timeline::before {
        content: ""; position: absolute; left: 6px; top: 6px; bottom: 6px;
        width: 2px; background: var(--cf-border);
      }
      .crmfix-transfer-item {
        position: relative; display: flex; align-items: flex-start;
        gap: var(--cf-space-3); min-width: 0; max-width: 100%;
      }
      .crmfix-transfer-marker {
        position: relative; z-index: 1; flex: 0 0 auto;
        width: 14px; height: 14px; margin-top: 9px;
        border-radius: 50%; background: var(--cf-warn-bg);
        border: 3px solid var(--cf-warn);
        box-shadow: 0 0 0 3px var(--cf-soft-2);
      }
      .crmfix-transfer-item.is-sent .crmfix-transfer-marker {
        border-color: var(--cf-primary); background: var(--cf-primary-soft);
      }
      .crmfix-transfer-item.is-arrived .crmfix-transfer-marker {
        border-color: var(--cf-ok); background: var(--cf-ok);
      }
      .crmfix-drawer .crmfix-transfer-item .msg.cf-card {
        flex: 1 1 auto; min-width: 0; margin-bottom: 0;
      }

      .crmfix-drawer-body.cf-body {
        flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain;
        padding: 12px 14px 14px; background: var(--cf-soft-2);
      }
      .crmfix-drawer-foot.cf-footer {
        flex: 0 0 auto; padding: 11px 14px 13px; border-top: 1px solid var(--cf-border);
        background: var(--cf-white);
      }
      .crmfix-drawer .empty.cf-empty { color: var(--cf-muted); text-align: center; padding: 26px 10px; }
      .crmfix-drawer .msg.cf-card {
        background: var(--cf-white); border: 1px solid var(--cf-border); border-radius: var(--cf-radius);
        padding: 9px 11px; margin-bottom: var(--cf-space-2); box-shadow: var(--cf-shadow-1);
      }
      .crmfix-drawer .msg .meta.cf-card__meta {
        display: flex; flex-wrap: wrap; justify-content: space-between; gap: 2px var(--cf-space-2);
        min-width: 0; max-width: 100%;
        font-size: 11.5px; color: var(--cf-muted); margin-bottom: 3px;
        overflow-wrap: anywhere;
      }
      .crmfix-drawer .msg .meta.cf-card__meta > * { min-width: 0; max-width: 100%; }
      .crmfix-drawer .msg .txt { white-space: pre-wrap; word-break: break-word; overflow-wrap: anywhere; }
      .crmfix-drawer .msg.is-transfer { border-left: 3px solid var(--cf-warn); }
      .crmfix-drawer .msg.is-transfer.is-sent { border-left-color: var(--cf-primary); }
      .crmfix-drawer .msg.is-transfer.is-arrived { border-left-color: var(--cf-ok); }
      .crmfix-drawer .msg .to { font-weight: 700; margin-bottom: 2px; }
      .crmfix-drawer .msg .to.sent { color: var(--cf-primary-dark); }
      .crmfix-drawer .msg .to.arrived { color: var(--cf-ok); }
      .crmfix-drawer .msg .note { font-size: 12px; color: var(--cf-text-2); white-space: pre-wrap; overflow-wrap: anywhere; }
      .crmfix-drawer .route-line {
        display: flex; align-items: center; flex-wrap: wrap; gap: 6px;
        min-width: 0; max-width: 100%; margin-top: 6px;
        font-size: 11.5px; color: var(--cf-muted); overflow-wrap: anywhere;
      }
      .crmfix-drawer .route-line .from,
      .crmfix-drawer .route-line .to-name {
        max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
        padding: 1px 7px; border-radius: var(--cf-radius-pill);
        background: var(--cf-primary-soft); color: var(--cf-primary-dark); font-weight: 600;
      }
      .crmfix-drawer .route-line .arrow { color: var(--cf-arrow); }
      .crmfix-drawer .route-line.is-sent .to-name { background: var(--cf-info-bg); color: var(--cf-primary-dark); }
      .crmfix-drawer .route-line.is-arrived .to-name { background: var(--cf-ok-bg); color: var(--cf-ok); }

      .crmfix-drawer textarea.cf-textarea {
        width: 100%; max-width: 100%; box-sizing: border-box;
        min-height: 72px; resize: vertical; padding: 8px 10px;
        border: 1px solid var(--cf-input-border); border-radius: var(--cf-radius);
        font: inherit; outline: none; background: var(--cf-white); color: var(--cf-text);
        transition: border-color var(--cf-motion-fast), box-shadow var(--cf-motion-fast);
      }
      .crmfix-drawer textarea.compact { min-height: 50px; }
      .crmfix-drawer textarea:focus,
      .crmfix-drawer select:focus {
        border-color: var(--cf-primary); box-shadow: var(--cf-shadow-focus);
      }
      .crmfix-drawer select.cf-select {
        width: 100%; max-width: 100%; box-sizing: border-box;
        height: 34px; padding: 0 8px; margin-bottom: var(--cf-space-2);
        border: 1px solid var(--cf-input-border); border-radius: var(--cf-radius);
        background: var(--cf-white); color: inherit; font: inherit; outline: none;
      }
      .crmfix-drawer .label { display: block; margin: 0 0 5px; font-size: 12px; color: var(--cf-muted); }
      .crmfix-drawer .err { color: var(--cf-err); min-height: 18px; margin-top: 6px; font-size: 12px; overflow-wrap: anywhere; }
      .crmfix-drawer .actions {
        display: flex; flex-wrap: wrap; justify-content: flex-end;
        min-width: 0; max-width: 100%; gap: var(--cf-space-2);
      }
      .crmfix-drawer .actions button.cf-btn {
        flex: 0 1 auto; min-width: 0; max-width: 100%;
        height: 34px; padding: 0 14px; border-radius: var(--cf-radius); cursor: pointer;
        font-family: inherit; font-size: 13px; font-weight: 600; line-height: 1.4;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        border: 1px solid var(--cf-input-border); background: var(--cf-white); color: var(--cf-text-3);
      }
      .crmfix-drawer .actions button.primary.cf-btn--primary {
        border-color: var(--cf-primary); background: var(--cf-primary); color: var(--cf-white);
      }
      .crmfix-drawer .actions button.primary:hover { border-color: var(--cf-primary-hover); background: var(--cf-primary-hover); }
      .crmfix-drawer .actions button:disabled { opacity: .6; cursor: default; }

      /* Плавающие кнопки уезжают из-под drawer, но остаются доступны.
         Один --cf-widget-shift управляет плавающими виджетами, включая
         шестерёнку настроек; Todo-панель меняет только его. */
      #crmfix-settings-widget.crmfix-widget-shifted { transform: translateX(var(--cf-widget-shift)); }
      #crmfix-suppliers-widget.crmfix-widget-shifted { transform: translateX(var(--cf-widget-shift-suppliers)); }
      .crmfix-widget-animated { transition: transform var(--cf-motion-fast) ease; }

      @media (prefers-reduced-motion: reduce) {
        .crmfix-drawer, .crmfix-widget-animated, .crmfix-orders-icon,
        .crmfix-transfer-badge { transition: none !important; }
      }

      /* Скрыть кнопку "Запчасть не оприходована" в форме добавления работ,
         чтобы избежать быстрого прихода, который ломает парсер. */
      [data-act="add-part-not-received"],
      [data-act="quick-part-receipt"],
      [data-act="part-not-received"] {
        display: none !important;
      }

      /* Модалка выбора аутсорсера по статусу «Аутсорсер в работе». */
      .crmfix-outsourcer-modal {
        position: fixed; inset: 0; z-index: 2147483005;
        display: flex; align-items: center; justify-content: center;
        padding: var(--cf-space-4);
        background: rgba(15, 23, 42, .38);
        font-family: var(--cf-font);
      }
      .crmfix-outsourcer-panel {
        display: flex; flex-direction: column;
        width: min(460px, 100%); max-height: min(640px, 90vh);
        overflow: hidden;
        background: var(--cf-white); color: var(--cf-text);
        border: 1px solid var(--cf-border-panel);
        border-radius: var(--cf-radius-lg); box-shadow: var(--cf-shadow-4);
      }
      .crmfix-outsourcer-head {
        display: flex; align-items: flex-start; justify-content: space-between; gap: var(--cf-space-3);
        padding: var(--cf-space-4); border-bottom: 1px solid var(--cf-border-soft);
      }
      .crmfix-outsourcer-head strong { font-size: 15px; }
      .crmfix-outsourcer-head .sub { margin-top: 2px; font-size: 12px; color: var(--cf-text-2); }
      .crmfix-outsourcer-body { display: flex; flex-direction: column; gap: var(--cf-space-2); padding: var(--cf-space-4); min-height: 0; }
      .crmfix-outsourcer-body input[type="search"] {
        width: 100%; height: 34px; padding: 0 10px; box-sizing: border-box;
        border: 1px solid var(--cf-input-border, var(--cf-border)); border-radius: var(--cf-radius);
        font: inherit; font-size: 13px; background: var(--cf-white); color: var(--cf-text);
      }
      .crmfix-outsourcer-list { overflow-y: auto; min-height: 60px; }
      .crmfix-outsourcer-list button {
        display: block; width: 100%; padding: 9px 10px; margin-bottom: 6px;
        text-align: left; cursor: pointer;
        border: 1px solid var(--cf-border); border-radius: var(--cf-radius);
        background: var(--cf-white); color: var(--cf-text-3); font: inherit; font-size: 13px;
      }
      .crmfix-outsourcer-list button:hover { border-color: var(--cf-primary); background: var(--cf-primary-soft); }
      .crmfix-outsourcer-list button:disabled { opacity: .6; cursor: default; }
      .crmfix-outsourcer-foot {
        display: flex; justify-content: flex-end; gap: var(--cf-space-2);
        padding: var(--cf-space-3) var(--cf-space-4); border-top: 1px solid var(--cf-border-soft);
      }
      .crmfix-outsourcer-foot button {
        height: 32px; padding: 0 12px; cursor: pointer;
        border: 1px solid var(--cf-border); border-radius: var(--cf-radius);
        background: var(--cf-white); color: var(--cf-text-3); font: inherit; font-size: 13px;
      }
      .crmfix-outsourcer-modal .err { color: var(--cf-err); font-size: 12px; }
      @media (max-width: 600px) {
        .crmfix-outsourcer-modal { padding: var(--cf-space-2); }
      }

    `;
    document.head.appendChild(style);
  }

  // Обсервер для скрытия кнопки "Запчасть не оприходована" при ее появлении
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        const button = node.querySelector?.('[data-act="add-part-not-received"], [data-act="quick-part-receipt"], [data-act="part-not-received"]');
        if (button) button.style.display = 'none';
        if (node.matches?.('[data-act="add-part-not-received"], [data-act="quick-part-receipt"], [data-act="part-not-received"]')) {
          node.style.display = 'none';
        }
      }
    }
  });

  observer.observe(document.body, { childList: true, subtree: true });

  // Скрыть кнопку "Запчасть не оприходована" в форме добавления работ
  function hideQuickPartReceiptButton() {
    const hideButtonByText = (text) => {
      const buttons = document.querySelectorAll('button');
      for (const btn of buttons) {
        if (btn.textContent.includes(text)) {
          btn.style.display = 'none';
          return true;
        }
      }
      return false;
    };

    hideButtonByText('Запчасть не оприходована');

    const receiptObserver = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE) continue;
          if (node.matches && node.matches('button') && node.textContent.includes('Запчасть не оприходована')) {
            node.style.display = 'none';
          }
          const btn = node.querySelector?.('button');
          if (btn && btn.textContent.includes('Запчасть не оприходована')) {
            btn.style.display = 'none';
          }
        }
      }
    });

    receiptObserver.observe(document.body, { childList: true, subtree: true });
  }

  /** Открыть планер, сразу привязанный к заказу. */
  function openOrderTask(num) {
    const info = state.map[num] || {};
    const detail = { orderNum: num, orderId: String(info.id || ""), filter: "order" };
    if (typeof window.__crmfixTodoOpen === "function") {
      window.__crmfixTodoOpen(detail);
      return;
    }
    document.dispatchEvent(new CustomEvent("crmfix:todo-open", { detail }));
  }

  function decorateTransferBadge(numberCell, num, info) {
    const transfer = info.transfer;
    let badge = numberCell.querySelector(".crmfix-transfer-badge");

    if (!transfer) {
      if (badge) badge.remove();
      return;
    }

    const isSent = transfer.toId === TRANSFER_TO_SC_ID;
    const isArrived = transfer.toId === TRANSFER_ARRIVED_TO_SC_ID;
    const custom = TRANSFER_CUSTOM_OPTIONS.find((o) => o.id === transfer.toId);
    const label = custom ? custom.name : String(transfer.toName || transfer.toId || "Аутсорс");
    const date = transfer.at
      ? new Date(transfer.at).toLocaleString("ru-RU", {
          day: "2-digit", month: "2-digit", year: "numeric",
          hour: "2-digit", minute: "2-digit"
        })
      : "";
    const count = Number(info.transferCount) || 1;
    const kind = isSent ? "Отправлен в СЦ" : isArrived ? "Прибыл в СЦ" : "Передано аутсорсеру";
    const title = `${kind}: ${label}${date ? ` · ${date}` : ""}\nПеремещений: ${count}\nНажмите, чтобы открыть историю`;

    if (!badge) {
      badge = document.createElement("span");
      badge.className = "crmfix-transfer-badge";
      badge.innerHTML = `${TRANSFER_ICON_HTML}<span class="lbl"></span>`;
      badge.setAttribute("role", "img");
      badge.setAttribute("aria-label", "История перемещений");
      badge.dataset.num = num;
      badge.__crmfixNum = num;
      badge.addEventListener("click", (e) => {
        e.stopPropagation();
        openDrawer(badge.__crmfixNum, "transfers");
      });
      badge.addEventListener("dblclick", (e) => e.stopPropagation());
      numberCell.appendChild(badge);
    }
    badge.classList.toggle("is-sent", isSent);
    badge.classList.toggle("is-arrived", isArrived);
    badge.title = title;
    badge.dataset.num = num;
    badge.__crmfixNum = num;
    const lbl = badge.querySelector(".lbl");
    if (lbl) {
      // ВАЖНО: lbl.textContent = ... каждый раз создаёт новый текстовый узел,
      // что даёт childList-мутацию внутри сетки и заставляет MutationObserver
      // снова вызвать decorateAll() — бесконечный цикл с нагрузкой на CPU.
      // Меняем значение существующего текстового узла: это characterData,
      // который наш observer (childList: true) не отслеживает.
      if (!lbl.firstChild) lbl.appendChild(document.createTextNode(label));
      else if (lbl.firstChild.nodeValue !== label) lbl.firstChild.nodeValue = label;
    }
  }

  /** Жёсткий порядок в строке: комментарии → задачи → перемещения. */
  function orderIcons(numberCell, commentIcon, taskIcon, transferIcon) {
    if (commentIcon && taskIcon && commentIcon.nextElementSibling !== taskIcon) {
      numberCell.insertBefore(taskIcon, commentIcon.nextElementSibling);
    }
    if (taskIcon && transferIcon && taskIcon.nextElementSibling !== transferIcon) {
      numberCell.insertBefore(transferIcon, taskIcon.nextElementSibling);
    }
  }

  function decorateTaskIcon(numberCell, num, commentIcon) {
    const count = Math.max(0, Number(state.taskCounts[num]) || 0);
    let icon = numberCell.querySelector(".crmfix-task-icon");
    if (!icon) {
      icon = document.createElement("span");
      icon.className = "crmfix-orders-icon crmfix-task-icon is-task";
      icon.innerHTML = TASK_ICON_HTML;
      icon.setAttribute("role", "img");
      icon.addEventListener("click", (e) => {
        e.stopPropagation();
        openOrderTask(icon.__crmfixNum);
      });
      icon.addEventListener("dblclick", (e) => e.stopPropagation());
      numberCell.appendChild(icon);
    }
    setTaskCount(icon, count);
    icon.dataset.num = num;
    icon.__crmfixNum = num;
    orderIcons(numberCell, commentIcon, icon, numberCell.querySelector(".crmfix-transfer-badge"));
  }

  /** Счётчики задач приходят из chrome.storage.local.todoState. */
  function applyTaskCounts(todoState) {
    const util = window.__cfTodoStatsUtil;
    state.taskCounts = util && typeof util.countOpenTasksByOrder === "function"
      ? util.countOpenTasksByOrder(todoState)
      : {};
    decorateAll();
  }

  async function loadTaskCounts() {
    try {
      if (!chrome.storage || !chrome.storage.local) return;
      const stored = await chrome.storage.local.get({ todoState: null });
      applyTaskCounts(stored.todoState);
    } catch (_) {
      /* хранилище временно недоступно — иконки останутся без счётчика */
    }
  }

  function decorateAll() {
    if (!isOrdersPage()) return;
    // На время декорации отключаем наблюдателя сетки: иначе наши собственные
    // изменения DOM попадают в observer и вызывают новый проход → бесконечный
    // цикл и 100% CPU. Повторно подключаем observer после текущего тика.
    if (gridObserver) gridObserver.disconnect();
    try {
      decorateAllInner();
    } finally {
      if (gridObserver && gridEl) {
        queueMicrotask(() => {
          if (gridObserver && gridEl && document.body.contains(gridEl)) {
            gridObserver.observe(gridEl, { childList: true, subtree: true });
          }
        });
      }
    }
  }

  function decorateAllInner() {
    injectStyle();
    const rows = document.querySelectorAll(".ag-row");
    for (const row of rows) {
      const num = numOfRow(row);
      if (!num) continue;
      // Иконка у номера заказа: в этой колонке на неё не влияет ширина
      // наименования устройства, и она всегда видна в начале строки.
      const numberCell = findNumberCell(row);
      if (!numberCell) continue;
      const info = state.map[num] || {};

      let commentIcon = null;
      if (state.map[num]) {
        commentIcon = numberCell.querySelector(".crmfix-comment-icon, .crmfix-orders-icon:not(.is-task)");
        if (commentIcon) {
          commentIcon.classList.add("crmfix-comment-icon");
          // Подсказка и счётчик обновляются сразу после добавления комментария,
          // даже если AG Grid переиспользовал ту же строку.
          commentIcon.title = commentIconTitle(info);
          setCommentCount(commentIcon, info);
          commentIcon.dataset.num = num;
          commentIcon.__crmfixNum = num;
        } else {
          commentIcon = document.createElement("span");
          commentIcon.className = "crmfix-orders-icon crmfix-comment-icon";
          commentIcon.innerHTML = COMMENT_ICON_HTML;
          commentIcon.setAttribute("role", "img");
          commentIcon.title = commentIconTitle(info);
          setCommentCount(commentIcon, info);
          commentIcon.dataset.num = num;
          commentIcon.__crmfixNum = num;
          commentIcon.addEventListener("click", (e) => {
            e.stopPropagation();
            openDrawer(commentIcon.__crmfixNum, "comments");
          });
          commentIcon.addEventListener("dblclick", (e) => e.stopPropagation());
          numberCell.appendChild(commentIcon);
        }
      }

      // Задачи всегда доступны: в счётчике — только открытые, без done/cancelled.
      decorateTaskIcon(numberCell, num, commentIcon);

      // Badge текущего перемещения — обновляем независимо от других иконок.
      decorateTransferBadge(numberCell, num, info);
      orderIcons(numberCell, commentIcon, numberCell.querySelector(".crmfix-task-icon"),
        numberCell.querySelector(".crmfix-transfer-badge"));
    }
  }

  // ---------- классификация ошибок ORDERS_COMMENT_MAP ----------
  const ORDERS_MAP_AUTH_ERROR =
    "Токен CrmFix истёк. Откройте CrmFix, обновите страницу и повторите.";
  const ORDERS_MAP_NETWORK_ERROR =
    "Нет связи с CrmFix. Проверьте интернет и повторите.";
  // Одна тихая повторная попытка для временного сбоя и для перезапуска
  // service worker — не бесконечный таймер.
  const ORDERS_MAP_RETRY_DELAY_MS = 800;
  const ORDERS_MAP_RESTART_RETRY_DELAY_MS = 1500;

  function ordersMapLooksLikeHtml(text) {
    return /<\s*(?:!doctype|html|head|body|title|script)\b/i.test(String(text || ""));
  }

  function sanitizeOrdersMapError(text) {
    const raw = String(text || "");
    if (!raw || ordersMapLooksLikeHtml(raw)) return "";
    // Не отдаём наружу JWT/токены/заголовки и прочие длинные дампы.
    if (/eyJ[A-Za-z0-9_-]{5,}|bearer\s|authorization|install_id|set-cookie/i.test(raw)) return "";
    return raw.replace(/\s+/g, " ").trim().slice(0, 200);
  }

  function classifyOrdersMapError(res) {
    const status = Number(res && (res.apiStatus || res.status)) || 0;
    const kind = String((res && (res.apiKind || res.kind)) || "");
    const raw = String((res && res.error) || "");
    if (kind === "auth" || status === 401 || status === 403) {
      return { kind: "auth", retryable: false, message: ORDERS_MAP_AUTH_ERROR };
    }
    if (
      kind === "network" ||
      /нет\s+связи|failed to fetch|networkerror|err_network|econn|net::/i.test(raw)
    ) {
      return { kind: "network", retryable: false, message: ORDERS_MAP_NETWORK_ERROR };
    }
    if (kind === "transient" || status === 408 || status === 429 || status >= 500) {
      return {
        kind: "transient",
        retryable: true,
        message: `CrmFix временно недоступен${status ? ` (${status})` : ""}, попробуйте позже.`
      };
    }
    return {
      kind: "error",
      retryable: false,
      message: sanitizeOrdersMapError(raw) || "Не удалось загрузить данные заказов"
    };
  }

  async function refresh(force = false, allowRetry = true) {
    if (state.loading) return;
    // Пока ждём уже запланированную тихую попытку, новые вызовы (фокус окна,
    // visibilitychange, фоновая синхронизация) не должны отправлять лишний
    // запрос и тем более писать warning до того, как ретрай вообще прошёл.
    if (allowRetry && (state.apiRetryScheduled || state.reloadRetryScheduled)) return;
    state.loading = true;
    let res;
    try {
      res = await send({ type: "ORDERS_COMMENT_MAP", force });
    } catch (_) {
      // send() normally resolves even on transport failures; this is a guard
      // against an unexpected throw so state.loading never gets stuck.
      res = { ok: false, kind: "network", error: ORDERS_MAP_NETWORK_ERROR };
    } finally {
      state.loading = false;
    }
    if (!res || !res.ok) {
      // Раньше ошибка молча гасилась — вместо реальной причины (401, нет СЦ)
      // пользователь видел общее «Не найден ID заказа». Теперь причина
      // классифицируется: авторизация ≠ временная недоступность ≠ сеть.
      const info = classifyOrdersMapError(res);
      state.error = info.message;
      if (res && res.transient) {
        // Перезапуск расширения — обычное явление после ↻. Не пишем warning
        // и даём service worker ещё один шанс подняться (ровно один раз).
        if (allowRetry && !state.reloadRetryScheduled) {
          state.reloadRetryScheduled = true;
          setTimeout(() => {
            state.reloadRetryScheduled = false;
            refresh(force, false);
          }, ORDERS_MAP_RESTART_RETRY_DELAY_MS);
        }
        return;
      }
      // CrmFix временно недоступен (503/429/…) — ровно одна тихая попытка.
      // Любой вызов с allowRetry = true молча ждёт ретрай, даже если он уже
      // запланирован; warning пишется только после второй (allowRetry = false)
      // попытки или для неретраируемых ошибок.
      if (info.retryable && allowRetry) {
        if (!state.apiRetryScheduled) {
          state.apiRetryScheduled = true;
          setTimeout(() => {
            state.apiRetryScheduled = false;
            refresh(force, false);
          }, ORDERS_MAP_RETRY_DELAY_MS);
        }
        return;
      }
      console.warn(`[crmfix] ORDERS_COMMENT_MAP: ${state.error}`);
      return;
    }
    state.error = "";
    state.map = res.map || {};
    state.ids = res.ids || {};
    decorateAll();
    syncDrawerTitle();
  }

  /** Id заказа по видимому номеру: карта → кэш → отдельный запрос в фон. */
  async function resolveOrderId(num) {
    if (!num) throw new Error("Не удалось определить номер заказа.");
    if (state.ids[num]) return state.ids[num];
    if (state.map[num] && state.map[num].id) {
      state.ids[num] = state.map[num].id;
      return state.ids[num];
    }
    const res = await send({ type: "RESOLVE_ORDER_ID_BY_NUMBER", number: num });
    if (res && res.ok && res.id) {
      state.ids[num] = res.id;
      return res.id;
    }
    if (res && res.error) throw new Error(res.error);
    throw new Error(state.error || "Не найден ID заказа. Попробуйте ещё раз.");
  }

  // ---------- правый drawer: комментарии и перемещения ----------
  // Один постоянный DOM-узел на странице. Переключение заказа/таба только
  // меняет содержимое — никакого закрытия и повторного открытия (без мигания).

  let drawerEl = null;

  function drawerIsOpen() {
    return !!(drawerEl && drawerEl.classList.contains("is-open"));
  }

  function drawerCurrent(seq, tab) {
    return drawerIsOpen() && state.drawer.seq === seq && (!tab || state.drawer.tab === tab);
  }

  function shiftFloatingWidgets(on) {
    for (const id of ["crmfix-suppliers-widget", "crmfix-settings-widget"]) {
      const el = document.getElementById(id);
      if (!el) continue;
      el.classList.add("crmfix-widget-animated");
      el.classList.toggle("crmfix-widget-shifted", on);
    }
  }

  function ensureDrawer() {
    if (drawerEl && document.documentElement.contains(drawerEl)) return drawerEl;
    drawerEl = document.createElement("div");
    drawerEl.className = "crmfix-drawer cf-panel";
    drawerEl.setAttribute("role", "complementary");
    drawerEl.innerHTML = `
      <div class="crmfix-drawer-head cf-panel__head">
        <div class="crmfix-drawer-top">
          <div class="crmfix-drawer-order">
            <span class="crmfix-drawer-mark">CF</span><span class="title cf-panel__title">Заказ №—</span>
          </div>
        </div>
        <div class="crmfix-drawer-tabs cf-tabs" role="tablist" aria-label="Разделы заказа">
          <button type="button" id="crmfix-tab-comments" class="cf-tab" role="tab" data-tab="comments" aria-controls="crmfix-drawer-body" aria-selected="true">Комментарии</button>
          <button type="button" id="crmfix-tab-transfers" class="cf-tab" role="tab" data-tab="transfers" aria-controls="crmfix-drawer-body" aria-selected="false">Перемещения</button>
          <button type="button" class="crmfix-drawer-close cf-panel__close" data-act="close" aria-label="Закрыть панель">✕</button>
        </div>
      </div>
      <div class="crmfix-drawer-body cf-body" id="crmfix-drawer-body" role="log" aria-live="polite"></div>
      <div class="crmfix-drawer-foot cf-footer"></div>
    `;
    document.documentElement.appendChild(drawerEl);
    drawerEl.addEventListener("click", onDrawerClick);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && drawerIsOpen()) closeDrawer();
    });
    return drawerEl;
  }

  function closeDrawer() {
    if (!drawerEl) return;
    state.drawer.seq += 1; // отменяем отложенные ответы старого контекста
    drawerEl.classList.remove("is-open");
    shiftFloatingWidgets(false);
  }

  function onDrawerClick(e) {
    const tabBtn = e.target.closest("[data-tab]");
    if (tabBtn && drawerEl.contains(tabBtn)) {
      const tab = tabBtn.dataset.tab;
      if (state.drawer.tab !== tab) openDrawer(state.drawer.num, tab);
      return;
    }
    const actionEl = e.target.closest("[data-act]");
    if (!actionEl || !drawerEl.contains(actionEl)) return;
    switch (actionEl.dataset.act) {
      case "close": closeDrawer(); break;
      case "send-comment": submitComment(); break;
      case "save-transfer": submitTransfer(); break;
      default: break;
    }
  }

  /** Обновляем заголовок, когда карта заказов пришла фоном. */
  function syncDrawerTitle() {
    if (!drawerEl) return;
    const num = state.drawer.num;
    const title = drawerEl.querySelector(".crmfix-drawer-order .title");
    if (title) title.textContent = `Заказ №${num || "—"}`;
    drawerEl.setAttribute("aria-label", `Заказ №${num || "—"} — комментарии и перемещения`);
  }

  function openDrawer(num, tab = "comments") {
    injectStyle();
    const el = ensureDrawer();
    const d = state.drawer;
    d.num = num;
    d.tab = tab;
    d.seq += 1;
    const seq = d.seq;

    el.classList.add("is-open");
    shiftFloatingWidgets(true);
    syncDrawerTitle();
    for (const btn of el.querySelectorAll("[data-tab]")) {
      const active = btn.dataset.tab === tab;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    }

    if (tab === "comments") renderCommentsTab(seq);
    else renderTransfersTab(seq);
  }

  function entriesTitle(entries) {
    return (entries || [])
      .map((e) => {
        const text = stripTransferMarkers(e.text);
        if (!text) return "";
        const meta = [e.author, e.date].filter(Boolean).join(" · ");
        const prefix = e.source && e.source !== "Комментарий" ? `[${e.source}] ` : "";
        return `${prefix}${meta ? `${meta}: ` : ""}${text}`;
      })
      .filter(Boolean)
      .join("\n");
  }

  function commentMessageHtml(entry) {
    const author = entry.author || entry.source || "CrmFix";
    return `<div class="msg cf-card"><div class="meta cf-card__meta"><span>${escapeHtml(author)}</span><span>${escapeHtml(entry.date || "")}</span></div><div class="txt">${escapeHtml(entry.text)}</div></div>`;
  }

  function commentsHtml(info) {
    const entries = Array.isArray(info.entries) && info.entries.length
      ? info.entries
      : info.text
        ? [{ source: "", text: info.text, author: "", date: "" }]
        : [];
    return entries
      .map((e) => ({ ...e, text: stripTransferMarkers(e.text) }))
      .filter((e) => e.text)
      .map(commentMessageHtml)
      .join("");
  }

  function renderCommentsTab(seq) {
    const el = drawerEl;
    const info = state.map[state.drawer.num] || {};
    const body = el.querySelector(".crmfix-drawer-body");
    body.innerHTML = commentsHtml(info) ||
      `<div class="empty cf-empty">Комментариев пока нет. Напишите первый — он появится в истории заказа.</div>`;
    body.scrollTop = body.scrollHeight;
    el.querySelector(".crmfix-drawer-foot").innerHTML = `
      <textarea class="crmfix-drawer-input cf-textarea" placeholder="Комментарий будет добавлен в историю заказа"></textarea>
      <div class="err"></div>
      <div class="actions">
        <button type="button" class="primary cf-btn cf-btn--primary" data-act="send-comment">Добавить</button>
      </div>
    `;
    el.querySelector(".crmfix-drawer-input").focus();
  }

  async function submitComment() {
    const el = drawerEl;
    const num = state.drawer.num;
    const seq = state.drawer.seq;
    const input = el.querySelector(".crmfix-drawer-input");
    const err = el.querySelector(".crmfix-drawer-foot .err");
    const btn = el.querySelector('[data-act="send-comment"]');
    if (!input || !btn) return;

    const text = input.value.trim();
    if (!text) {
      err.textContent = "Введите комментарий";
      input.focus();
      return;
    }
    let orderId;
    try {
      orderId = await resolveOrderId(num);
    } catch (e) {
      err.textContent = (e && e.message) || "Не найден ID заказа — обновите страницу";
      return;
    }
    btn.disabled = true;
    err.textContent = "";
    const res = await send({ type: "ORDER_ADD_COMMENT", orderId, text });
    btn.disabled = false;
    if (!res || !res.ok) {
      err.textContent = (res && res.error) || "Не удалось добавить комментарий";
      return;
    }

    // Добавляем запись локально и оставляем панель открытой: никакого мигания
    // и повторного открытия, textarea сразу готова к следующему сообщению.
    const entry = {
      source: "Комментарий",
      text,
      author: "Вы",
      date: new Date().toLocaleString("ru-RU", {
        day: "2-digit", month: "2-digit", year: "numeric",
        hour: "2-digit", minute: "2-digit"
      })
    };
    const current = state.map[num] || { id: orderId, entries: [], text: "", count: 0 };
    current.entries = [...(current.entries || []), entry];
    current.text = entriesTitle(current.entries);
    current.count = current.entries.length;
    state.map[num] = current;
    decorateAll();

    if (drawerCurrent(seq, "comments")) {
      const body = el.querySelector(".crmfix-drawer-body");
      const empty = body.querySelector(".empty");
      if (empty) empty.remove();
      body.insertAdjacentHTML("beforeend", commentMessageHtml(entry));
      body.scrollTop = body.scrollHeight;
      input.value = "";
      err.textContent = "";
      input.focus();
    }
    // Фоновая синхронизация подтянет автора/дату из истории заказа.
    refresh(true);
  }

  /** Вкладка «Перемещения»: история вертикальной лентой, форма — закреплённый композер. */
  function renderTransfersTab(seq) {
    const el = drawerEl;
    el.querySelector(".crmfix-drawer-body").innerHTML = `
      <h3 class="crmfix-transfer-title">История перемещений</h3>
      <div class="transfer-list"><div class="empty cf-empty">Загружаю историю перемещений…</div></div>
    `;
    el.querySelector(".crmfix-drawer-foot").innerHTML = `
      <label class="label" for="crmfixTransferSelect">Куда отправляем устройство</label>
      <select id="crmfixTransferSelect" class="cf-select">
        <option value="">— загрузка списка —</option>
      </select>
      <label class="label" for="crmfixTransferNote">Комментарий к перемещению (необязательно)</label>
      <textarea id="crmfixTransferNote" class="compact cf-textarea" placeholder="Например: передано с курьером, номер накладной"></textarea>
      <div class="err"></div>
      <div class="actions">
        <button type="button" class="primary cf-btn cf-btn--primary" data-act="save-transfer">Сохранить</button>
      </div>
    `;
    // Сначала ставим кастомные отметки, потом подгружаем аутсорсеров из CRM.
    const select = el.querySelector("#crmfixTransferSelect");
    select.innerHTML = `
      <option value="">— выберите —</option>
      ${TRANSFER_CUSTOM_OPTIONS.map((o) => `<option value="${o.id}">${escapeHtml(o.name)}</option>`).join("")}
    `;
    loadOutsourcers(seq);
    loadTransferHistory(state.drawer.num, seq);
    select.focus();
  }

  async function loadOutsourcers(seq) {
    const res = await send({ type: "CRM_OUTSOURCERS" });
    if (!drawerCurrent(seq, "transfers")) return;
    const select = drawerEl.querySelector("#crmfixTransferSelect");
    if (!select) return;
    if (!res || !res.ok || !Array.isArray(res.outsourcers)) {
      drawerEl.querySelector(".crmfix-drawer-foot .err").textContent =
        "Не удалось загрузить список аутсорсеров — доступны только отметки СЦ";
      return;
    }
    const customIds = new Set(TRANSFER_CUSTOM_OPTIONS.map((o) => o.id));
    const fragment = document.createDocumentFragment();
    for (const s of res.outsourcers) {
      if (!s || !s.id || customIds.has(s.id)) continue;
      const opt = document.createElement("option");
      opt.value = s.id;
      opt.textContent = s.name;
      fragment.appendChild(opt);
    }
    select.appendChild(fragment);
  }

  function transferRow(entry) {
    const isSent = entry.toId === TRANSFER_TO_SC_ID;
    const isArrived = entry.toId === TRANSFER_ARRIVED_TO_SC_ID;
    const custom = TRANSFER_CUSTOM_OPTIONS.find((o) => o.id === entry.toId);
    const mark = isSent ? "sent" : isArrived ? "arrived" : "";

    // Запись ленты: маркер на общей вертикальной линии + карточка с данными.
    const item = document.createElement("div");
    item.className = `crmfix-transfer-item${mark ? ` is-${mark}` : ""}`;
    const marker = document.createElement("span");
    marker.className = "crmfix-transfer-marker";
    marker.setAttribute("aria-hidden", "true");
    item.appendChild(marker);

    const row = document.createElement("div");
    row.className = `msg cf-card is-transfer${mark ? ` ${mark}` : ""}`;

    const meta = document.createElement("div");
    meta.className = "meta cf-card__meta";
    const who = document.createElement("span");
    who.textContent = custom ? custom.name : "Перемещение";
    const date = document.createElement("span");
    date.textContent = entry.at
      ? new Date(entry.at).toLocaleString("ru-RU", {
          day: "2-digit", month: "2-digit", year: "numeric",
          hour: "2-digit", minute: "2-digit"
        })
      : "—";
    meta.appendChild(who);
    meta.appendChild(date);
    row.appendChild(meta);

    const to = document.createElement("div");
    to.className = `to${mark ? ` ${mark}` : ""}`;
    const icon = isSent ? "↩" : isArrived ? "✓" : "→";
    const destination = entry.toName || (custom ? custom.name : entry.toId);
    to.textContent = `${icon} ${destination}`;
    row.appendChild(to);

    // Явная подпись «откуда → куда»: по одной строке на каждое перемещение.
    const routeLine = document.createElement("div");
    routeLine.className = `route-line${mark ? ` ${mark}` : ""}`;
    const from = document.createElement("span");
    from.className = "from";
    from.textContent = (isSent || isArrived) ? "Аутсорсер" : "СЦ";
    const arrow = document.createElement("span");
    arrow.className = "arrow";
    arrow.textContent = "→";
    const dest = document.createElement("span");
    dest.className = "to-name";
    dest.textContent = isSent ? "СЦ · в пути" : isArrived ? "СЦ" : destination;
    routeLine.append(from, arrow, dest);
    row.appendChild(routeLine);

    if (entry.note) {
      const note = document.createElement("div");
      note.className = "note";
      note.textContent = entry.note;
      row.appendChild(note);
    }
    item.appendChild(row);
    return item;
  }

  async function loadTransferHistory(num, seq) {
    const list = drawerEl.querySelector(".transfer-list");
    if (!list) return;
    let orderId;
    try {
      orderId = await resolveOrderId(num);
    } catch (e) {
      if (drawerCurrent(seq, "transfers")) {
        list.innerHTML = `<div class="empty cf-empty">${escapeHtml((e && e.message) || "Не найден ID заказа — обновите страницу")}</div>`;
      }
      return;
    }
    const res = await send({ type: "GET_TRANSFER_HISTORY", orderId });
    if (!drawerCurrent(seq, "transfers") || !list.isConnected) return;
    const history = (res && res.history) || [];
    list.innerHTML = "";
    // Вертикальная линия появляется только когда есть записи.
    list.classList.toggle("crmfix-transfer-timeline", history.length > 0);
    if (!history.length) {
      list.innerHTML = `<div class="empty cf-empty">Перемещений пока нет.</div>`;
      return;
    }
    // Новые записи сверху.
    for (const entry of history.slice().reverse()) {
      list.appendChild(transferRow(entry));
    }
  }

  async function submitTransfer() {
    const el = drawerEl;
    const num = state.drawer.num;
    const seq = state.drawer.seq;
    const select = el.querySelector("#crmfixTransferSelect");
    const note = el.querySelector("#crmfixTransferNote");
    const err = el.querySelector(".crmfix-drawer-foot .err");
    const btn = el.querySelector('[data-act="save-transfer"]');
    if (!select || !btn) return;

    const toId = select.value;
    if (!toId) {
      err.textContent = "Выберите аутсорсера, «Отправлен в СЦ» или «Прибыл в СЦ»";
      select.focus();
      return;
    }
    let orderId;
    try {
      orderId = await resolveOrderId(num);
    } catch (e) {
      err.textContent = (e && e.message) || "Не найден ID заказа — обновите страницу";
      return;
    }
    const custom = TRANSFER_CUSTOM_OPTIONS.find((o) => o.id === toId);
    const toName = custom ? custom.name : select.options[select.selectedIndex]?.textContent || "";
    err.textContent = "";
    btn.disabled = true;
    const res = await send({
      type: "ADD_TRANSFER", orderId, toId, toName, note: note.value.trim()
    });
    btn.disabled = false;
    if (!res || !res.ok) {
      err.textContent = (res && res.error) || "Не удалось сохранить перемещение";
      return;
    }

    // Badge и лента обновляются сразу, не дожидаясь полной пересборки карты
    // комментариев (orderlogs по каждому заказу — очень тяжёлая операция).
    if (res.entry) {
      const current = state.map[num] || { id: orderId, entries: [], text: "", count: 0 };
      current.transfer = res.entry;
      current.transferCount = (Number(current.transferCount) || 0) + 1;
      state.map[num] = current;
      decorateAll();
      if (drawerCurrent(seq, "transfers")) {
        const list = el.querySelector(".transfer-list");
        if (list) {
          const empty = list.querySelector(".empty");
          if (empty) empty.remove();
          list.classList.add("crmfix-transfer-timeline");
          list.prepend(transferRow(res.entry));
        }
      }
    }
    note.value = "";
    select.value = "";
    err.textContent = "";
    select.focus();
  }

  // ---------- запрос аутсорсера по статусу заказа ----------

  let outsourcerModalEl = null;
  let outsourcerPrompt = null;
  let outsourcerEscListener = null;
  // Пока идут await за статусом и списком, второй запрос не должен открыть
  // вторую модалку: иначе закрывается только последняя, а первая висит.
  let outsourcerOpening = false;
  let outsourcerGeneration = 0;

  function closeOutsourcerModal() {
    outsourcerGeneration += 1;
    outsourcerPrompt = null;
    if (outsourcerEscListener) {
      document.removeEventListener("keydown", outsourcerEscListener);
      outsourcerEscListener = null;
    }
    // Убираем все копии, включая оставшиеся от прошлых гонок.
    for (const el of document.querySelectorAll(".crmfix-outsourcer-modal")) el.remove();
    outsourcerModalEl = null;
  }

  function renderOutsourcerOptions(query = "") {
    if (!outsourcerModalEl) return;
    const list = outsourcerModalEl.querySelector(".crmfix-outsourcer-list");
    if (!list || !outsourcerPrompt) return;
    const q = String(query || "").trim().toLocaleLowerCase("ru-RU");
    const visible = outsourcerPrompt.outsourcers.filter((item) => !q || item.name.toLocaleLowerCase("ru-RU").includes(q));
    list.innerHTML = "";
    if (!visible.length) {
      const empty = document.createElement("div");
      empty.className = "empty cf-empty";
      empty.textContent = "Аутсорсеры не найдены";
      list.appendChild(empty);
      return;
    }
    for (const item of visible) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.dataset.act = "choose";
      btn.dataset.id = item.id;
      btn.dataset.name = item.name;
      btn.textContent = item.name;
      list.appendChild(btn);
    }
  }

  function onOutsourcerModalClick(e) {
    if (!outsourcerModalEl) return;
    if (e.target === outsourcerModalEl) {
      closeOutsourcerModal();
      return;
    }
    const action = e.target.closest("[data-act]");
    if (!action || !outsourcerModalEl.contains(action)) return;
    if (action.dataset.act === "close" || action.dataset.act === "cancel") {
      closeOutsourcerModal();
      return;
    }
    if (action.dataset.act !== "choose" || !outsourcerPrompt) return;
    const { orderId } = outsourcerPrompt;
    const toId = action.dataset.id;
    const toName = action.dataset.name;
    if (!orderId || !toId) return;
    action.disabled = true;
    // Закрываем сразу после выбора: даже при сетевой ошибке попап не должен
    // оставаться на экране и блокировать CRM. Об ошибке сообщим тостом.
    closeOutsourcerModal();
    void (async () => {
      try {
        const res = await send({
          type: "OUTSOURCER_TRANSFER_PICK",
          orderId,
          toId,
          toName
        });
        if (!res || !res.ok) {
          throw new Error((res && res.error) || "Не удалось сохранить перемещение");
        }
        refresh(true);
      } catch (error) {
        const detail = error && error.message ? error.message : "Не удалось сохранить перемещение";
        if (window.__cfToast && typeof window.__cfToast.show === "function") {
          window.__cfToast.show(`Аутсорсер не сохранён: ${detail}`, { type: "error" });
        } else {
          console.warn("[crmfix] выбор аутсорсера не сохранён:", detail);
        }
      }
    })();
  }

  async function openOutsourcerPrompt(orderId, orderNum) {
    const id = String(orderId || "");
    if (!id || outsourcerModalEl || outsourcerOpening) return;
    outsourcerOpening = true;
    const generation = outsourcerGeneration;
    try {
      // Заказ мог перейти в другой статус, пока шёл alarm: не мешаем пользователю.
      const status = await send({ type: "CF_ORDER_STATUS", orderId: id }, 8000);
      if (generation !== outsourcerGeneration || outsourcerModalEl) return;
      if (!status || !status.ok || String(status.statusId || "").toLowerCase() !== OUTSOURCER_STATUS_ID) {
        return;
      }

      const res = await send({ type: "CRM_OUTSOURCERS" });
      if (generation !== outsourcerGeneration || outsourcerModalEl) return;
      if (!res || !res.ok || !Array.isArray(res.outsourcers) || !res.outsourcers.length) return;

      const outsourcers = res.outsourcers
        .filter((item) => item && item.id && item.name)
        .map((item) => ({ id: String(item.id), name: String(item.name) }))
        .sort((a, b) => a.name.localeCompare(b.name, "ru"));
      if (!outsourcers.length) return;

      injectStyle();
      outsourcerPrompt = { orderId: id, outsourcers };

      // Перед вставкой убираем возможные остатки от прошлых гонок.
      for (const el of document.querySelectorAll(".crmfix-outsourcer-modal")) el.remove();
      outsourcerModalEl = document.createElement("div");
      outsourcerModalEl.className = "crmfix-outsourcer-modal";
      outsourcerModalEl.innerHTML = `
        <div class="crmfix-outsourcer-panel cf-panel" role="dialog" aria-modal="true" aria-label="Выбор аутсорсера">
          <div class="crmfix-outsourcer-head cf-panel__head">
            <div>
              <strong>Аутсорсер в работе</strong>
              <div class="sub">Заказ №${escapeHtml(String(orderNum || status.orderNum || ""))} — выберите аутсорсера</div>
            </div>
            <button type="button" class="cf-panel__close" data-act="close" aria-label="Закрыть">✕</button>
          </div>
          <div class="crmfix-outsourcer-body cf-body">
            <input type="search" placeholder="Поиск аутсорсера" aria-label="Поиск аутсорсера">
            <div class="crmfix-outsourcer-list"></div>
            <div class="err" role="status" aria-live="polite"></div>
          </div>
          <div class="crmfix-outsourcer-foot cf-footer">
            <button type="button" data-act="cancel">Отмена</button>
          </div>
        </div>
      `;
      document.documentElement.appendChild(outsourcerModalEl);
      outsourcerModalEl.addEventListener("click", onOutsourcerModalClick);
      const search = outsourcerModalEl.querySelector('input[type="search"]');
      search.addEventListener("input", () => renderOutsourcerOptions(search.value));
      outsourcerEscListener = (e) => {
        if (e.key === "Escape") closeOutsourcerModal();
      };
      document.addEventListener("keydown", outsourcerEscListener);
      renderOutsourcerOptions("");
      search.focus();
    } finally {
      outsourcerOpening = false;
    }
  }

  const escapeHtml = window.__cfUiDom.escapeHtml;

  function closeAgMenu() {
    const menu = document.querySelector(".ag-menu");
    if (menu) menu.remove();
    [...document.querySelectorAll(".ag-context-menu-open")].forEach((el) =>
      el.classList.remove("ag-context-menu-open")
    );
  }

  function makeMenuOption(text, onClick) {
    const item = document.createElement("div");
    item.className = "ag-menu-option crmfix-orders-menu-option";
    item.setAttribute("tabindex", "-1");
    item.setAttribute("role", "treeitem");
    item.setAttribute("aria-level", "1");
    item.innerHTML = `
      <span class="ag-menu-option-part ag-menu-option-icon"></span>
      <span class="ag-menu-option-part ag-menu-option-text crmfix-orders-menu-text">${escapeHtml(text)}</span>
      <span class="ag-menu-option-part ag-menu-option-shortcut"></span>
      <span class="ag-menu-option-part ag-menu-option-popup-pointer"></span>
    `;
    item.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    item.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const ctx = state.context;
      closeAgMenu();
      if (ctx && ctx.num) onClick(ctx.num);
    });
    return item;
  }

  function addMenuItem() {
    const menu = document.querySelector(".ag-menu");
    if (!menu || !state.context) return;
    if (menu.querySelector(".crmfix-orders-menu-option")) return;
    const options = [...menu.querySelectorAll(".ag-menu-option")];

    const transferItem = makeMenuOption("Перемещение", (num) => openDrawer(num, "transfers"));
    const commentItem = makeMenuOption("Добавить комментарий", (num) => openDrawer(num, "comments"));
    const todoItem = makeMenuOption("Задача в плане", (num) => {
      if (typeof window.__crmfixTodoOpen === "function") {
        window.__crmfixTodoOpen({ orderNum: num });
      }
    });

    const target = options.find((o) => /Удалить/i.test(o.innerText || "")) || options[options.length - 1];
    if (target) {
      target.insertAdjacentElement("beforebegin", transferItem);
      target.insertAdjacentElement("beforebegin", todoItem);
      target.insertAdjacentElement("beforebegin", commentItem);
    } else {
      const list = menu.querySelector(".ag-menu-list");
      if (list) {
        list.appendChild(transferItem);
        list.appendChild(todoItem);
        list.appendChild(commentItem);
      }
    }
  }

  document.addEventListener("contextmenu", (e) => {
    if (!isOrdersPage()) return;
    const row = rowOf(e.target);
    state.context = row ? { row, num: numOfRow(row) } : null;
    if (!state.context) return;
    let tries = 0;
    const timer = setInterval(() => {
      tries += 1;
      addMenuItem();
      if (document.querySelector(".crmfix-orders-menu-option") || tries > 15) clearInterval(timer);
    }, 30);
  }, true);

  // AG Grid перерисовывает строки при скролле и фильтрации — иконки нужно
  // навешивать заново. MutationObserver ловит появление строк, интервал —
  // страховка на случай, если сетка обновится без изменения DOM.
  gridObserver = new MutationObserver(() => decorateAll());
  function watchGrid() {
    // Наблюдаем всю сетку: колонка «Номер заказа» может быть закреплённой
    // и находиться в ag-pinned-left-cols-container, а не в центральном контейнере.
    const grid = document.querySelector(".ag-root") || document.querySelector(".ag-center-cols-container");
    if (grid) {
      gridEl = grid;
      gridObserver.observe(grid, { childList: true, subtree: true });
    }
  }
  watchGrid();

  // История заказа может открываться в боковой панели/модалке и перерисовываться
  // без участия сетки, поэтому слушаем весь document и дублируем проверку таймером.
  let historyObserver = null;
  let hideTimer = null;
  function watchHistory() {
    if (historyObserver || !document.body) return;
    historyObserver = new MutationObserver(() => {
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => hideTransferMarkers(document), 40);
    });
    historyObserver.observe(document.body, { childList: true, subtree: true });
  }
  watchHistory();

  setInterval(() => {
    if (!isOrdersPage()) return;
    watchGrid();
    decorateAll();
    hideTransferMarkers(document);
  }, 2000);

  // Публичный мост планера. Реальная реализация живёт в content/todo.js и
  // переопределит этот метод при загрузке; до этого достаточно события.
  window.__crmfixTodoOpen =
    typeof window.__crmfixTodoOpen === "function"
      ? window.__crmfixTodoOpen
      : (detail = {}) => {
          document.dispatchEvent(new CustomEvent("crmfix:todo-open", { detail: detail || {} }));
          return true;
        };

  refresh();
  loadTaskCounts();
  injectStyle();
  hideTransferMarkers(document);
  hideQuickPartReceiptButton();
  try {
    if (chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === "local" && changes.todoState) applyTaskCounts(changes.todoState.newValue);
      });
    }
  } catch (_) {
    /* слушатель хранилища необязателен */
  }
  // Сообщение автоматики статусов: модалка выбора аутсорсера.
  if (!window.__crmfixOrdersOutsourcerListener && chrome.runtime && chrome.runtime.onMessage) {
    window.__crmfixOrdersOutsourcerListener = true;
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg || msg.type !== "CF_OUTSOURCER_PROMPT") return;
      void openOutsourcerPrompt(msg.orderId, msg.orderNum);
      sendResponse({ ok: true, accepted: true });
      return true;
    });
  }

  window.addEventListener("focus", () => {
    refresh();
    loadTaskCounts();
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      refresh();
      loadTaskCounts();
    }
  });
})();
