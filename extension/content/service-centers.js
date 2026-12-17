// Справочник сервисных центров из выпадающего списка в шапке таблицы заказов.
// Только читает DOM: не меняет разметку, не открывает дропдауны и не трогает
// другие content-скрипты. Найденные пары {number, address} уходят в background
// сообщением SERVICE_CENTERS_CAPTURED. Если DOM не дал список — просим
// background сходить в OData (SERVICE_CENTERS_LIST) и разбираем сырые записи.
(() => {
  if (window.__crmfixServiceCentersMounted) return;
  window.__crmfixServiceCentersMounted = true;

  // Запас для content: background всё равно оставляет только 50 записей.
  const MAX_CENTERS = 200;
  const SCAN_INTERVAL_MS = 15 * 1000;
  const FALLBACK_INTERVAL_MS = 60 * 1000;

  // Признаки именно сервисного центра/филиала. Для «СЦ» требуем границы слова,
  // иначе совпадение нашлось бы внутри любого случайного «сц...».
  const KEYWORD_RE = /сервис|филиал|центр|подраздел|отделение|(?:^|[^А-Яа-яЁёA-Za-z])сц(?:$|[^А-Яа-яЁёA-Za-z])/i;

  const HEADER_SELECTOR = '.ag-header-cell, [role="columnheader"], .ag-header, .ag-header-viewport';
  const GRID_SELECTOR = '.ag-root-wrapper, .ag-root, .ag-grid, [role="grid"], table';
  const CANDIDATE_SELECTOR = [
    "select",
    '[role="combobox"]',
    '[role="listbox"]',
    ".ant-select",
    '[class*="select" i]',
    '[class*="dropdown" i]',
    "[aria-label]",
    "[title]"
  ].join(",");
  const OPTION_SELECTOR = '[role="option"], .ant-select-item-option, .ant-select-dropdown-menu-item, option';

  /** Приводим текст option/aria-label к одному виду, сохраняя адрес после «—». */
  function cleanText(value) {
    return String(value == null ? "" : value)
      .replace(/[\u00a0\u200b\u202f]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function stripLeading(text) {
    return cleanText(text)
      .replace(/^[\s\-–—,;:|()\[\]№#/]+/, "")
      .replace(/^(?:сервисный\s+центр|сервисный|сервис|филиал|центр|СЦ)\s*[:№#\-–—,;]?\s*/i, "")
      .replace(/^[\s\-–—,;:|()\[\]№#/]+/, "")
      .replace(/^[\(\[]/, "")
      .replace(/[\)\]]+$/, "")
      .trim();
  }

  function stripTrailing(text) {
    return cleanText(text)
      .replace(/[\s\-–—,;:|()\[\]]+$/, "")
      .replace(/(?:сервисный\s+центр|сервисный|сервис|филиал|центр|СЦ)\s*[:№#\-–—,;]?\s*$/i, "")
      .replace(/[\s\-–—,;:|]+$/, "")
      .trim();
  }

  function looksLikeAddress(text) {
    const s = cleanText(text);
    return s.length >= 4 && /[А-Яа-яЁёA-Za-z]/.test(s) && !/^\d+$/.test(s);
  }

  /**
   * Ищем номер СЦ (3–6 цифр). Если рядом с числом есть «СЦ/филиал/№»,
   * берём его — так не перепутаем код с номером дома в адресе.
   */
  function findNumber(rawText) {
    const text = cleanText(rawText);
    const re = /(?:^|\D)(\d{3,6})(?=\D|$)/g;
    const found = [];
    let match;
    while ((match = re.exec(text))) {
      found.push({ value: match[1], index: match.index + match[0].length - match[1].length });
    }
    if (!found.length) return null;
    const nearKeyword = /(?:сервисный\s+центр|сервисный|сервис|филиал|центр|СЦ|№|code|id)\s*[:№#\-–—,;]?\s*$/i;
    for (const hit of found) {
      if (nearKeyword.test(text.slice(0, hit.index).slice(-24))) return hit;
    }
    return found[0];
  }

  /** Достаём номер и адрес из одной строки option/поля OData. */
  function parseCenterText(rawText) {
    const text = cleanText(rawText);
    if (!text) return null;
    const hit = findNumber(text);
    if (!hit) return null;
    const before = text.slice(0, hit.index);
    const after = text.slice(hit.index + hit.value.length);
    // Адрес обычно идёт после тире/запятой/переноса, реже — до номера.
    const right = stripLeading(after);
    const left = stripTrailing(before);
    let address = "";
    if (looksLikeAddress(right)) address = right;
    else if (looksLikeAddress(left)) address = left;
    return { number: hit.value, address: address.slice(0, 180) };
  }

  function addUnique(list, pair) {
    if (!pair || !pair.number) return;
    const key = `${pair.number}|${pair.address.toLowerCase()}`;
    if (list.some((item) => `${item.number}|${item.address.toLowerCase()}` === key)) return;
    list.push(pair);
  }

  /** Наш ли элемент внутри шапки/таблицы заказов или вплотную к ней. */
  function isNearOrdersHeader(el) {
    let cur = el;
    for (let depth = 0; depth < 6 && cur; depth += 1, cur = cur.parentElement) {
      if (cur.matches && cur.matches(HEADER_SELECTOR)) return true;
    }
    const grid = el.closest ? el.closest(GRID_SELECTOR) : null;
    if (grid && grid.querySelector(HEADER_SELECTOR)) return true;

    // Дропдаун может стоять в тулбаре над таблицей — сверяем положение по экрану.
    try {
      const rect = el.getBoundingClientRect();
      if (!rect.width && !rect.height) return false;
      const headers = document.querySelectorAll(HEADER_SELECTOR);
      for (let i = 0; i < Math.min(headers.length, 40); i += 1) {
        const hr = headers[i].getBoundingClientRect();
        if (!hr.width && !hr.height) continue;
        const dy = Math.abs((rect.top + rect.bottom) / 2 - (hr.top + hr.bottom) / 2);
        const dx = Math.abs((rect.left + rect.right) / 2 - (hr.left + hr.right) / 2);
        if (dy <= 140 && dx <= 600) return true;
      }
    } catch (_) {
      /* элемент отключился от DOM во время сканирования */
    }
    return false;
  }

  function controlContext(control) {
    const parts = [];
    for (const attr of ["aria-label", "title", "placeholder"]) {
      const value = control.getAttribute && control.getAttribute(attr);
      if (value) parts.push(value);
    }
    const label = control.closest && control.closest("label");
    if (label) parts.push(label.textContent || "");
    if (control.parentElement) parts.push(cleanText(control.parentElement.textContent).slice(0, 120));
    return cleanText(parts.join(" "));
  }

  /** Тексты всех вариантов: нативный select, ant-select и портальные option. */
  function optionTexts(control) {
    const out = [];
    if (control.tagName === "SELECT") {
      for (const option of control.options) {
        const text = cleanText(`${option.textContent || ""} ${option.value || ""}`);
        if (text && text.length <= 240) out.push(text);
      }
    }
    const inner = control.querySelectorAll ? control.querySelectorAll(OPTION_SELECTOR) : [];
    for (const item of inner) {
      const text = cleanText(item.textContent || item.getAttribute("title") || item.getAttribute("aria-label"));
      if (text && text.length <= 240) out.push(text);
    }
    if (!out.length) {
      const direct = controlContext(control) || cleanText(control.textContent || "");
      if (direct && direct.length <= 240) out.push(direct);
    }
    return out;
  }

  /** Контекст option, вынесенной в портал: ant-select часто живёт вне контрола. */
  function portalContext(option) {
    const parts = [];
    let cur = option.parentElement;
    for (let depth = 0; depth < 5 && cur; depth += 1, cur = cur.parentElement) {
      if (cur.getAttribute) {
        for (const attr of ["aria-label", "title", "placeholder"]) {
          const value = cur.getAttribute(attr);
          if (value) parts.push(value);
        }
      }
      parts.push(cleanText(cur.textContent).slice(0, 120));
    }
    return cleanText(parts.join(" "));
  }

  /** Читаем один контрол, отсекая случайные фильтры/номера заказов. */
  function readCentersFromControl(control) {
    if (!control || !control.isConnected) return [];
    if (control.id === "crmfixTransferSelect" || (control.closest && control.closest("#crmfixTransferSelect"))) return [];
    const texts = optionTexts(control);
    if (!texts.length) return [];
    const ctx = controlContext(control);
    const byKeyword = KEYWORD_RE.test(ctx) || texts.some((text) => KEYWORD_RE.test(text));
    const byNumber = texts.some((text) => Boolean(findNumber(text)));
    // Либо явный признак СЦ + номер, либо расположение в шапке/таблице.
    if (!((byKeyword && byNumber) || (isNearOrdersHeader(control) && (byKeyword || byNumber)))) return [];

    const pairs = [];
    for (const text of texts) {
      const parsed = parseCenterText(text);
      if (!parsed) continue;
      // Голый номер без адреса и без признака СЦ — скорее фильтр таблицы.
      if (!parsed.address && !KEYWORD_RE.test(`${text} ${ctx}`)) continue;
      addUnique(pairs, parsed);
    }
    return pairs;
  }

  function parseRawCenter(row) {
    if (!row || typeof row !== "object") return null;
    const fields = [
      row.Name, row.name, row.FullName, row.Code, row.code,
      row.Address, row.address, row.AddressString, row.addressString,
      row.Description, row.description, row.Comment, row.comment
    ].filter((value) => value != null && cleanText(value)).map((value) => cleanText(value));
    if (!fields.length) return null;

    const joined = fields.join(" — ");
    const hit = findNumber(joined);
    if (!hit) return null;

    let address = "";
    for (const field of fields) {
      const parsed = parseCenterText(field);
      if (parsed && parsed.number === hit.value && parsed.address) {
        address = parsed.address;
        break;
      }
    }
    if (!address) {
      address = stripLeading(joined.slice(joined.indexOf(hit.value) + hit.value.length));
    }
    if (!looksLikeAddress(address)) address = "";
    return { number: hit.value, address: address.slice(0, 180) };
  }

  let lastSignature = "";
  let lastFallbackAt = 0;
  let scanBusy = false;
  let fallbackBusy = false;
  let scanTimer = null;

  function signatureOf(list) {
    return list.map((item) => `${item.number}|${item.address}`).join(";");
  }

  function sendCaptured(list) {
    const signature = signatureOf(list);
    if (!list.length || signature === lastSignature) return;
    lastSignature = signature;
    try {
      const request = chrome.runtime.sendMessage({
        type: "SERVICE_CENTERS_CAPTURED",
        centers: list
      });
      // Service worker мог перезапуститься — разрешаем повторной отправке сбросить подпись.
      if (request && typeof request.catch === "function") request.catch(() => { lastSignature = ""; });
    } catch (_) {
      lastSignature = "";
    }
  }

  /** OData-вариант, когда выпадашка ещё не отрисована или спрятана. */
  async function requestOdataFallback() {
    if (fallbackBusy) return;
    fallbackBusy = true;
    try {
      const message = { type: "SERVICE_CENTERS_LIST" };
      let res;
      try {
        res = await chrome.runtime.sendMessage(message);
      } catch (_) {
        await new Promise((resolve) => setTimeout(resolve, 350));
        res = await chrome.runtime.sendMessage(message);
      }
      if (!res || !res.ok || !Array.isArray(res.centers)) return;
      const list = [];
      for (const row of res.centers) {
        const parsed = parseRawCenter(row);
        if (parsed) addUnique(list, parsed);
      }
      sendCaptured(list.slice(0, MAX_CENTERS));
    } catch (_) {
      // Нет токена/сети — попробуем ещё раз со следующего интервала.
    } finally {
      fallbackBusy = false;
    }
  }

  function scan() {
    if (scanBusy) return;
    scanBusy = true;
    try {
      const found = [];

      // 1) Явные контролы: select/combobox/ant-select и подписанные элементы.
      const controls = document.querySelectorAll(CANDIDATE_SELECTOR);
      for (let i = 0; i < Math.min(controls.length, 200); i += 1) {
        for (const pair of readCentersFromControl(controls[i])) addUnique(found, pair);
      }

      // 2) Ant Design выносит дропдаун в body — читаем option-элементы напрямую.
      const options = document.querySelectorAll(OPTION_SELECTOR);
      for (let i = 0; i < Math.min(options.length, 300); i += 1) {
        const option = options[i];
        if (option.closest("select")) continue; // нативный select уже разобран выше
        const text = cleanText(option.textContent || option.getAttribute("title") || "");
        if (!text || text.length > 240) continue;
        // Сторонний список с адресами не берём: нужен признак СЦ или шапка заказов.
        if (!KEYWORD_RE.test(`${text} ${portalContext(option)}`) && !isNearOrdersHeader(option)) continue;
        const parsed = parseCenterText(text);
        if (parsed && (parsed.address || KEYWORD_RE.test(text))) addUnique(found, parsed);
      }

      // 3) Короткие подписи с номером рядом с шапкой (текстовые метки СЦ).
      const labels = document.querySelectorAll('button, label, span, [role="columnheader"], .ag-header-cell, [class*="option" i]');
      for (let i = 0; i < Math.min(labels.length, 200); i += 1) {
        const el = labels[i];
        const text = cleanText(el.textContent || "");
        if (!text || text.length > 200 || !KEYWORD_RE.test(text) || !findNumber(text)) continue;
        const parsed = parseCenterText(text);
        if (parsed) addUnique(found, parsed);
      }

      const list = found.slice(0, MAX_CENTERS);
      if (list.length) {
        sendCaptured(list);
      } else if (Date.now() - lastFallbackAt > FALLBACK_INTERVAL_MS) {
        lastFallbackAt = Date.now();
        requestOdataFallback();
      }
    } finally {
      scanBusy = false;
    }
  }

  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scan();
    }, 350);
  }

  // DOM страницы меняется после загрузки заказов: пересканируем с задержкой.
  const observer = new MutationObserver(scheduleScan);
  observer.observe(document.documentElement || document, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["class", "role", "aria-label", "title", "value"]
  });
  // Страховочный интервал на случай, когда мутации не произошли.
  setInterval(scan, SCAN_INTERVAL_MS);

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", scan, { once: true });
  } else {
    scan();
  }
})();
