// CFMod Todo — локальный планер заказов на crmfix.ru/orders.
// Отдельный right-offcanvas со Trello-подобной доской, списком, карточкой задачи,
// чек-листами, привязкой к заказу и сканером план-графика.
//
// Ничего не уходит в бэкенд: все данные читаются/пишутся только через фоновый
// скрипт сообщениями TODO_* в chrome.storage.local.todoState.
// Чистая логика нормализации/фильтрации приходит из content/generated/todo-shared.js
// (собирается из shared/todo/**), потому что content_scripts классические.
(() => {
  "use strict";

  // Лаунчер и guard входа живут в shared/ui/launcher.js и загружаются
  // manifest.json раньше этого скрипта. Без них виджет не монтируем.
  // Сам вход проверяется в момент mount: на старте SPA флаг может быть ещё
  // не выставлен, и ранний return навсегда спрятал бы кнопки.
  if (!window.__cfLauncher) return;

  // Флаг входа для сканеров: общий лаунчер, иначе токен в localStorage.
  function todoAuthed() {
    const launcher = window.__cfLauncher;
    if (launcher && typeof launcher.isAuthed === "function") return launcher.isAuthed();
    try {
      return Boolean(localStorage.getItem("access_token"));
    } catch (_) {
      return true;
    }
  }

  // Общие модели планера приходят из content/generated/todo-shared.js
  // (собирается из shared/todo/*.js, подключается manifest.json раньше).
  const {
    TODO_STATUSES,
    TODO_STATUS_LABELS,
    TODO_PRIORITIES,
    TODO_PRIORITY_LABELS,
    todoIsoOrNull,
    makeChecklistId,
    normalizeStatus,
    normalizePriority,
    normalizeView,
    normalizeTask,
    normalizeTodoState,
    canTransition,
    fuzzySearch,
    filterTasks,
    groupTasksByStatus,
    sortTasks,
    localDayKey,
    serviceCenterKey,
    makeEnrollmentTasks,
    isLegacyPlanTask,
    PLAN_WINDOW_DAYS,
    isEnrollmentInPlanWindow,
    OVERDUE_LIMIT,
    findOverdueRows,
    makeOverdueTask,
    isStaleZeroOverdueTask,
    normalizeRemoteSettings
  } = window.__cfTodoShared;

  // ---------- монтирование хоста, лаунчера и панели ----------
  const HOST_ID = "crmfix-todo-widget";

  function isOrdersPage() {
    try {
      const path = location.pathname.replace(/\/+$/, "");
      return path === "/orders" || path.startsWith("/orders/");
    } catch (_) {
      return false;
    }
  }

  if (document.getElementById(HOST_ID)) return;

  const host = document.createElement("crmfix-todo-widget");
  host.id = HOST_ID;
  document.documentElement.appendChild(host);

  let root;
  try {
    root = host.attachShadow({ mode: "open" });
  } catch (_) {
    host.remove();
    return;
  }

  root.innerHTML = `
    <style>
      :host {
        all: initial;
        display: inline-flex; align-items: center;
        font: var(--cf-font-size) / var(--cf-line-height) var(--cf-font);
        color: var(--cf-text);
      }
      :host([data-open="true"]) { z-index: 2147483003; }
      :host(.launcher) { display: inline-flex; align-items: center; }
      :host([hidden]) { display: none !important; }
      * { box-sizing: border-box; }
      .hidden { display: none !important; }
      .err { color: var(--cf-err); }

      /* Та же кнопка, что и у «Запчастей»: геометрия нативных кнопок шапки,
         сплошной синий акцент через отдельные cf-токены. */
      .trigger {
        display: inline-flex; align-items: center; justify-content: center; gap: var(--cf-btn-gap);
        height: var(--cf-btn-height); padding: 0 var(--cf-btn-padding-x);
        border: 1px solid var(--cf-launcher-border); border-radius: var(--cf-btn-radius);
        background: var(--cf-launcher-bg); color: var(--cf-launcher-text);
        font: var(--cf-btn-font-weight) var(--cf-btn-font-size) / 1.4 var(--cf-font);
        cursor: pointer; box-shadow: var(--cf-launcher-shadow);
        transition: border-color var(--cf-motion-fast), background var(--cf-motion-fast), color var(--cf-motion-fast), box-shadow var(--cf-motion-fast);
      }
      .trigger:active {
        border-color: var(--cf-launcher-active-border); color: var(--cf-launcher-active-text);
        background: var(--cf-launcher-active-bg); box-shadow: none;
      }
      .trigger:focus-visible {
        outline: var(--cf-btn-focus-width) solid var(--cf-launcher-focus-border);
        outline-offset: var(--cf-btn-focus-offset);
        box-shadow: var(--cf-launcher-focus-shadow);
      }
      .trigger .lbl { font-weight: var(--cf-btn-font-weight); }
      .trigger svg { width: var(--cf-btn-icon-size); height: var(--cf-btn-icon-size); display: block; flex: 0 0 auto; }
      .panel {
        position: fixed; top: 0; right: 0; bottom: 0;
        width: min(1100px, calc(100vw - 24px));
        z-index: 2147483003; display: flex; flex-direction: column; overflow: hidden;
        background: var(--cf-white); color: var(--cf-text);
        border: 0; border-left: 1px solid var(--cf-border); border-radius: 0;
        box-shadow: var(--cf-shadow-drawer);
        /* Единая анимация открытия: сдвиг справа + лёгкое проявление.
           Токены и reduced-motion-гарант живут в shared/ui/components.css. */
        opacity: .6; transform: translateX(100%);
        transition: transform var(--cf-motion-slow) var(--cf-ease-out),
                    opacity var(--cf-motion-slow) var(--cf-ease-out);
      }
      .panel.is-open { opacity: 1; transform: translateX(0); }
      .panel * { box-sizing: border-box; }

      .head.cf-panel__head { flex: 0 0 auto; gap: var(--cf-space-2); }
      .title-wrap { display: flex; align-items: center; gap: var(--cf-space-2); min-width: 0; }
      .title.cf-panel__title { white-space: nowrap; }
      .mark {
        display: inline-grid; place-items: center; width: 28px; height: 28px;
        border-radius: var(--cf-radius); background: var(--cf-primary); color: var(--cf-white);
        font-size: 11px; font-weight: 700;
      }
      .rev.cf-badge { font-size: 10px; }
      .head-actions { display: flex; align-items: center; gap: var(--cf-space-2); flex-wrap: wrap; justify-content: flex-end; }
      .head-actions .cf-btn { height: 30px; font-size: 12px; }

      .toolbar-row {
        flex: 0 0 auto; display: flex; align-items: center; gap: var(--cf-space-2);
        padding: 9px 12px; border-bottom: 1px solid var(--cf-border-soft); background: var(--cf-soft-2);
        flex-wrap: wrap;
      }
      .toolbar-row .cf-tabs { width: auto; flex: 0 0 auto; }
      .toolbar-row .cf-tab { flex: 0 0 auto; padding: 5px 10px; }
      .toolbar-row .search { flex: 1 1 220px; width: auto; height: 32px; }
      .toolbar-row .cf-chip { height: 28px; line-height: 22px; }

      /* Диагностическая строка remote-канала: только статус, без ручных
         кнопок — синк включается автоматически, когда задан адрес сервера. */
      .remote-row {
        flex: 0 0 auto; display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
        padding: 8px 12px; border-bottom: 1px solid var(--cf-border-soft);
        background: var(--cf-soft-2); font-size: 12px;
      }
      .remote-status { flex: 1 1 100%; font-size: 11px; color: var(--cf-muted); }
      .remote-status.err { color: var(--cf-err); }

      .workspace { flex: 1 1 auto; min-height: 0; display: flex; }
      .left { flex: 1 1 auto; min-width: 0; display: flex; }
      .board.cf-body {
        flex: 1 1 auto; display: flex; gap: 10px; min-width: 0;
        padding: 12px; overflow-x: auto; background: var(--cf-surface-2);
      }
      .column {
        flex: 1 0 218px; min-width: 0; display: flex; flex-direction: column;
        border: 1px solid var(--cf-border-soft); border-radius: var(--cf-radius);
        background: var(--cf-soft-2);
      }
      .col-head {
        flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between;
        padding: 8px 9px; font-size: 12px; font-weight: 700; color: var(--cf-text-2);
        border-bottom: 1px solid var(--cf-border-soft);
      }
      .col-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 8px; }
      .col-body.drop-target { background: var(--cf-primary-soft); outline: 2px dashed var(--cf-primary); }
      .list-view { width: 100%; display: flex; flex-direction: column; gap: 8px; }
      .list-view .card { margin-bottom: 0; }

      .card.cf-card {
        padding: 9px 10px; margin-bottom: 8px; cursor: pointer;
        border-left: 3px solid var(--cf-border);
      }
      .card:hover { border-color: var(--cf-primary); }
      .card.selected { border-left-color: var(--cf-primary); background: var(--cf-primary-soft); }
      .card.dragging { opacity: .5; }
      .card .cf-card__title { margin-bottom: 6px; font-size: 13px; word-break: break-word; }
      .badges { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 6px; }
      .card .cf-card__meta { margin-bottom: 6px; }
      .card-actions { display: flex; align-items: center; gap: 4px; }
      .card-actions .spacer { flex: 1 1 auto; }
      .card-actions .status-lbl { font-size: 11px; color: var(--cf-muted); }
      .mini {
        width: 22px; height: 22px; padding: 0; border: 1px solid var(--cf-border);
        border-radius: var(--cf-radius-sm); background: var(--cf-white); color: var(--cf-text-2);
        font: 600 14px / 1 var(--cf-font); cursor: pointer;
      }
      .mini:hover { border-color: var(--cf-primary); color: var(--cf-primary); }
      .mini.call {
        border-color: var(--cf-primary); color: var(--cf-primary);
        font-size: 12px; line-height: 1;
      }
      .mini.call.is-active { background: var(--cf-primary); color: var(--cf-white); }
      .mini.call:disabled { opacity: var(--cf-btn-loading-opacity); cursor: default; }
      .call-row { display: flex; align-items: center; gap: var(--cf-space-2); margin: 8px 0 2px; }
      .call-row .cf-btn { height: 30px; font-size: 12px; }
      .call-status { font-size: 11px; color: var(--cf-muted); }
      .call-status.is-error { color: var(--cf-err); }

      .detail {
        flex: 0 0 366px; width: 366px; min-width: 0; padding: 12px;
        border-left: 1px solid var(--cf-border); background: var(--cf-white);
        overflow-y: auto; overscroll-behavior: contain;
      }
      .detail h3 { margin: 0 0 10px; font-size: 13px; }
      .detail-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
      .detail-head h3 { flex: 1 1 auto; }
      .autosave-note { margin: -4px 0 10px; font-size: 11px; color: var(--cf-muted); }
      .detail h4 { margin: 14px 0 7px; font-size: 12px; color: var(--cf-text-2); }
      .field { margin-bottom: 9px; }
      .field > label { display: block; margin-bottom: 4px; font-size: 11px; color: var(--cf-muted); }
      .detail .cf-input, .detail .cf-select { height: 32px; }
      .detail .cf-textarea { min-height: 64px; }
      .row { display: flex; gap: var(--cf-space-2); }
      .row > .field { flex: 1 1 0; min-width: 0; }
      .detail-actions { display: flex; gap: var(--cf-space-2); flex-wrap: wrap; margin: 10px 0 4px; }
      .detail-actions .cf-btn { height: 30px; font-size: 12px; }
      /* Первое нажатие «Удалить» вооружает кнопку: то же danger-свойство,
         плюс заметное кольцо и пульсация. Всё на cf-токенах планера. */
      .detail-actions .cf-btn.is-confirm {
        border-color: var(--cf-err); background: var(--cf-err); color: var(--cf-white);
        font-weight: 700; box-shadow: 0 0 0 3px var(--cf-err-border);
        animation: cf-delete-arm-pulse 900ms ease-in-out infinite alternate;
      }
      @keyframes cf-delete-arm-pulse {
        from { box-shadow: 0 0 0 2px var(--cf-err-border); }
        to { box-shadow: 0 0 0 5px var(--cf-err-bg); }
      }
      .detail-actions .cf-btn:disabled { cursor: default; opacity: var(--cf-btn-loading-opacity); }
      .order-ref {
        display: flex; align-items: center; gap: var(--cf-space-2); flex-wrap: wrap;
        padding: 7px 9px; border: 1px solid var(--cf-border-soft);
        border-radius: var(--cf-radius); background: var(--cf-soft-2); font-size: 12px;
      }
      .order-ref .num { font-weight: 700; }
      .check-item { display: flex; align-items: flex-start; gap: 6px; margin-bottom: 5px; font-size: 12px; }
      .check-item .txt { flex: 1 1 auto; word-break: break-word; }
      .check-item.done .txt { color: var(--cf-muted); text-decoration: line-through; }
      .check-add { display: flex; gap: 5px; margin-top: 7px; }
      .check-add .cf-input { height: 30px; }
      .msg.cf-card { padding: 7px 9px; }
      .msg .meta.cf-card__meta { margin-bottom: 3px; }
      .msg .txt { white-space: pre-wrap; word-break: break-word; font-size: 12px; }
      .msg .note { font-size: 11px; color: var(--cf-muted); }

      .foot.cf-footer {
        flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between;
        padding: 8px 12px; font-size: 12px; min-height: 38px;
      }
      .foot .hint { color: var(--cf-muted); }

      .picker {
        position: absolute; inset: 0; z-index: 5; display: flex;
        align-items: center; justify-content: center; padding: 20px;
        background: var(--cf-overlay);
      }
      .picker-box {
        width: 540px; max-width: 100%; max-height: 82%; display: flex; flex-direction: column;
        background: var(--cf-white); border: 1px solid var(--cf-border);
        border-radius: var(--cf-radius-lg); box-shadow: var(--cf-shadow-3); overflow: hidden;
      }
      .picker-head {
        display: flex; align-items: center; justify-content: space-between;
        padding: 11px 13px; border-bottom: 1px solid var(--cf-border-soft);
      }
      .picker-head strong { font-size: 13px; }
      .picker-body { padding: 11px 13px; min-height: 0; display: flex; flex-direction: column; }
      .picker-list { flex: 1 1 auto; min-height: 80px; overflow-y: auto; margin-top: 8px; }
      .order-option {
        display: flex; align-items: center; gap: 9px; width: 100%; padding: 7px 9px;
        border: 1px solid transparent; border-radius: var(--cf-radius-sm);
        background: transparent; color: var(--cf-text); font: inherit; font-size: 12px;
        text-align: left; cursor: pointer;
      }
      .order-option:hover { background: var(--cf-row-hover); border-color: var(--cf-info-border); }
      .order-option .num { font-weight: 700; color: var(--cf-primary-dark); white-space: nowrap; }
      .order-option .lbl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--cf-text-2); }

      @media (max-width: 920px) {
        .detail { flex-basis: 300px; width: 300px; }
      }
      @media (prefers-reduced-motion: reduce) {
        .panel, .trigger, .mini { transition: none !important; }
        .detail-actions .cf-btn.is-confirm { animation: none !important; }
      }
    </style>

    <button type="button" class="trigger cf-btn cf-btn--ghost" aria-label="Открыть планер" title="Планер CFMod">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
           stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="3" y="4" width="18" height="16" rx="2"></rect>
        <path d="M8 4v16M8 9h13M8 14h9"></path>
      </svg>
      <span class="lbl">Планер</span>
    </button>

    <section class="panel cf-panel" role="dialog" aria-label="CFMod — Планер">
      <div class="head cf-panel__head">
        <div class="title-wrap">
          <span class="mark">CF</span>
          <h2 class="title cf-panel__title">Планер</h2>
          <span class="rev cf-badge" data-role="rev">r0</span>
        </div>
        <div class="head-actions">
          <button type="button" class="cf-btn" data-act="scan">Сканировать план-график</button>
          <button type="button" class="cf-btn" data-act="scan-overdue" title="Собрать просроченные заказы из колонки «Просрочка (дни)»">Просроченные заказы</button>
          <button type="button" class="cf-btn" data-act="scan-today-plan" title="Собрать строки блока «Сегодня» план-графика">План-график: Сегодня</button>
          <button type="button" class="cf-btn cf-btn--primary" data-act="new">+ Задача</button>
          <button type="button" class="cf-btn" data-act="remote-panel" aria-label="Настройки сервера синхронизации">Сервер синхронизации</button>
          <button type="button" class="close cf-panel__close" data-act="close" aria-label="Закрыть планер">✕</button>
        </div>
      </div>

      <div class="toolbar-row">
        <div class="cf-tabs" data-role="mode">
          <button type="button" class="cf-tab is-active" data-mode="board">Доска</button>
          <button type="button" class="cf-tab" data-mode="list">Список</button>
        </div>
        <div class="cf-tabs" data-role="filter">
          <button type="button" class="cf-tab is-active" data-filter="all">Все</button>
          <button type="button" class="cf-tab" data-filter="order">По заказам</button>
          <button type="button" class="cf-tab" data-filter="system">Системные</button>
        </div>
        <input type="search" class="cf-input search" data-role="search" placeholder="Поиск задач и заказов" aria-label="Поиск задач" />
        <button type="button" class="cf-chip" data-act="comments-toggle">Только задачи</button>
      </div>

      <div class="remote-row hidden" data-role="remote-row">
        <span class="remote-status" data-role="remote-status" role="status" aria-live="polite"></span>
      </div>

      <div class="workspace">
        <div class="left"><div class="board cf-body" data-role="board"></div></div>
        <aside class="detail" data-role="detail" aria-label="Карточка задачи"></aside>
      </div>

      <div class="foot cf-footer">
        <span class="status" data-role="status" role="status" aria-live="polite"></span>
        <span class="hint">Перетащите карточку в другую колонку или используйте ‹ ›</span>
      </div>

      <div class="picker hidden" data-role="picker" role="dialog" aria-label="Выбор заказа">
        <div class="picker-box">
          <div class="picker-head">
            <strong>Выбрать заказ</strong>
            <button type="button" class="cf-panel__close" data-act="picker-close" aria-label="Закрыть выбор заказа">✕</button>
          </div>
          <div class="picker-body">
            <input type="search" class="cf-input" data-role="picker-search" placeholder="Номер заказа или название" aria-label="Поиск заказа" />
            <div class="picker-list" data-role="picker-list"></div>
          </div>
        </div>
      </div>
    </section>
  `;

  if (window.__cfUi && typeof window.__cfUi.injectUiStyles === "function") {
    window.__cfUi.injectUiStyles(root);
  }

  const $ = (selector) => root.querySelector(selector);

  // normalizeRemoteSettings приходит из content/generated/todo-shared.js.

  const state = {
    open: false,
    state: normalizeTodoState(null),
    tasks: [],
    view: normalizeView(null),
    selectedId: null,
    draft: null,
    assignees: [],
    query: "",
    orderSources: [],
    commentsCache: { map: {}, ids: {} },
    orderData: { comments: [], transfers: [] },
    orderSeq: 0,
    pickerOpen: false,
    pickerTaskId: null,
    busy: false,
    autoScanDone: false,
    autoScanPromise: null,
    autoOverdueDone: false,
    autoOverduePromise: null,
    // Разовая чистка уже созданных задач «Просрочка 0 дн.».
    staleOverdueCleanupDone: false,
    // Скрытая команда очистки: время первого Enter для двойного подтверждения.
    clearArmedAt: 0,
    stateLoaded: false,
    autoTodayDone: false,
    autoTodayPromise: null,
    lastRemoteSyncAt: 0,
    remoteSyncPromise: null,
    remote: normalizeRemoteSettings(null),
    lastRemotePullAt: 0,
    focusReturn: null,
    shiftTimer: null,
    saveTimer: null,
    viewTimer: null,
    // Подтверждение удаления «даблтапом» без браузерного confirm().
    deleteArmed: false,
    deleteArmTaskId: null,
    deleteArmTimer: null,
    deleting: false,
    // Реальный софтфон CrmFix: активный звонок, запущенный из планера.
    call: { taskId: null, sessionId: null, busy: false, error: null }
  };
  state.tasks = state.state.tasks;
  state.view = state.state.view;

  const escapeHtml = window.__cfUiDom.escapeHtml;

  function setStatus(text, isError = false) {
    const message = String(text || "");
    const el = $('[data-role="status"]');
    if (el) {
      el.textContent = message;
      el.classList.toggle("err", Boolean(isError));
    }
    // Выпадающее уведомление: модуль должен быть подключён в манифесте.
    try {
      if (message && window.__cfToast && typeof window.__cfToast.show === "function") {
        window.__cfToast.show(message, { type: isError ? "error" : "info" });
      }
    } catch (_) {
      /* toast — улучшение, без него планер работает */
    }
  }

  const { send } = window.__cfBridge.createBridge({
    timeoutMs: 15000,
    timeoutText: "Нет ответа от расширения.",
    brokenText: "Связь с расширением прервалась."
  });

  // Счётчик для лаунчера «Планер»: наружу только число открытых задач.
  function publishTodoStats() {
    const open = state.tasks.filter((task) => task && task.status !== "done" && task.status !== "cancelled").length;
    try {
      window.__cfTodoStats = { open };
      window.dispatchEvent(new CustomEvent("cf-todo-stats", { detail: { open } }));
    } catch (_) {
      /* старый браузер — счётчик не критичен */
    }
  }

  function applyState(res) {
    if (!res) return;
    state.stateLoaded = true;
    if (res.state) {
      state.state = res.state;
      state.tasks = Array.isArray(res.state.tasks) ? res.state.tasks : [];
      state.view = normalizeView(res.state.view);
    } else if (res.tasks) {
      state.tasks = res.tasks;
      state.state.tasks = res.tasks;
    }
    if (res.revision !== undefined) state.state.revision = res.revision;
    const rev = $('[data-role="rev"]');
    if (rev) rev.textContent = `r${state.state.revision || 0}`;
    syncViewButtons();
    renderBoard();
    publishTodoStats();
  }

  async function loadState() {
    const res = await send({ type: "TODO_LIST" });
    if (!res || !res.ok) {
      setStatus((res && res.error) || "Не удалось загрузить планер", true);
      return false;
    }
    applyState(res);
    await cleanupStaleOverdueTasks();
    return true;
  }

  function syncViewButtons() {
    for (const btn of $('[data-role="mode"]').querySelectorAll("[data-mode]")) {
      const active = (btn.dataset.mode === "board") === Boolean(state.view.boardMode);
      btn.classList.toggle("is-active", active);
    }
    for (const btn of $('[data-role="filter"]').querySelectorAll("[data-filter]")) {
      btn.classList.toggle("is-active", btn.dataset.filter === state.view.filter);
    }
    const toggle = $('[data-act="comments-toggle"]');
    if (toggle) toggle.textContent = state.view.showComments ? "Задачи + комментарии" : "Только задачи";
  }

  function cardHtml(task) {
    const checklist = Array.isArray(task.checklist) ? task.checklist : [];
    const done = checklist.filter((item) => item.done).length;
    const badges = [];
    if (task.orderRef && task.orderRef.num) {
      badges.push(`<span class="cf-badge cf-badge--info">№${escapeHtml(task.orderRef.num)}</span>`);
    }
    if (task.source === "plan-graph") {
      badges.push(`<span class="cf-badge cf-badge--warn">План</span>`);
    }
    if (task.priority === "high") {
      badges.push(`<span class="cf-badge cf-badge--err">!</span>`);
    }
    const index = TODO_STATUSES.indexOf(task.status);
    const prev = index > 0
      ? `<button type="button" class="mini" data-act="move" data-dir="-1" title="Предыдущий статус">‹</button>`
      : "";
    const next = index >= 0 && index < TODO_STATUSES.length - 1
      ? `<button type="button" class="mini" data-act="move" data-dir="1" title="Следующий статус">›</button>`
      : "";
    const active = state.call.taskId === task.id && state.call.sessionId;
    const callBtn = task.callRef && task.callRef.entityId
      ? `<button type="button" class="mini call${active ? " is-active" : ""}" data-act="call" data-task-id="${escapeHtml(task.id)}" title="${active ? "Завершить звонок" : "Позвонить через CrmFix"}">☎</button>`
      : "";
    return `<article class="card cf-card${state.selectedId === task.id ? " selected" : ""}" draggable="true" data-task-id="${escapeHtml(task.id)}">
      <div class="cf-card__title">${escapeHtml(task.title)}</div>
      <div class="badges">${badges.join("")}</div>
      <div class="cf-card__meta">
        <span>${task.dueAt ? escapeHtml(String(task.dueAt).slice(0, 10)) : "без срока"}</span>
        <span>${done}/${checklist.length} ✓</span>
      </div>
      <div class="card-actions">
        <span class="status-lbl">${escapeHtml(TODO_STATUS_LABELS[task.status] || task.status)}</span>
        <span class="spacer"></span>${callBtn}${prev}${next}
      </div>
    </article>`;
  }

  function renderBoard() {
    const board = $('[data-role="board"]');
    if (!board) return;
    const tasks = sortTasks(filterTasks(state.tasks, { filter: state.view.filter, query: state.query }), state.view.sort);
    if (state.view.boardMode) {
      const groups = groupTasksByStatus(tasks);
      board.innerHTML = TODO_STATUSES.map((status) => `
        <section class="column" data-status="${status}">
          <header class="col-head"><span>${escapeHtml(TODO_STATUS_LABELS[status])}</span><span class="cf-badge">${groups[status].length}</span></header>
          <div class="col-body" data-drop="${status}">
            ${groups[status].length ? groups[status].map(cardHtml).join("") : '<div class="cf-empty">Пусто</div>'}
          </div>
        </section>`).join("");
    } else {
      board.innerHTML = `<div class="list-view">${
        tasks.length ? tasks.map(cardHtml).join("") : '<div class="cf-empty">Задач нет</div>'
      }</div>`;
    }
  }

  function renderDetail() {
    const el = $('[data-role="detail"]');
    if (!el) return;
    const task = state.tasks.find((item) => item.id === state.selectedId);
    if (!task) {
      el.innerHTML = `<div class="cf-empty">Выберите карточку слева или создайте новую задачу.</div>`;
      return;
    }
    if (!state.draft || state.draft.id !== task.id) {
      state.draft = { ...task, checklist: (task.checklist || []).map((item) => ({ ...item })) };
    }
    const draft = state.draft;
    const checklist = Array.isArray(draft.checklist) ? draft.checklist : [];
    // Значение — имя сотрудника; оно же уходит в задачу и совпадает с аккаунтом.
    const assigneeOptions = state.assignees.filter((item) => item && item.name);
    if (draft.assignee && !assigneeOptions.some((item) => item.name === draft.assignee)) {
      assigneeOptions.unshift({ name: draft.assignee, detail: "" });
    }
    const assigneeMarkup = assigneeOptions
      .map((item) => {
        const label = item.detail ? `${item.name} · ${item.detail}` : item.name;
        return `<option value="${escapeHtml(item.name)}"${item.name === draft.assignee ? " selected" : ""}>${escapeHtml(label)}</option>`;
      })
      .join("");
    const orderRef = draft.orderRef;
    const showOrderBlocks = Boolean(state.view.showComments && orderRef);
    const dueValue = draft.dueAt ? String(draft.dueAt).slice(0, 16) : "";
    const callActive = state.call.taskId === draft.id && Boolean(state.call.sessionId);
    const callRef = draft.callRef;

    el.innerHTML = `
      <div class="detail-head">
        <h3>${draft.kind === "system" ? "Системная задача" : "Задача по заказу"}</h3>
        <button type="button" class="mini" data-act="close-detail" aria-label="Закрыть карточку" title="Закрыть карточку">✕</button>
      </div>
      <div class="autosave-note">Изменения сохраняются автоматически</div>
      <div class="field">
        <label for="cf-todo-title">Заголовок</label>
        <input id="cf-todo-title" class="cf-input" data-field="title" maxlength="300" value="${escapeHtml(draft.title)}" />
      </div>
      <div class="field">
        <label for="cf-todo-notes">Заметки</label>
        <textarea id="cf-todo-notes" class="cf-textarea" data-field="notes" maxlength="5000" placeholder="Свои заметки по задаче">${escapeHtml(draft.notes)}</textarea>
      </div>
      <div class="row">
        <div class="field">
          <label for="cf-todo-status">Статус</label>
          <select id="cf-todo-status" class="cf-select" data-field="status">
            ${TODO_STATUSES.map((s) => `<option value="${s}"${s === draft.status ? " selected" : ""}>${escapeHtml(TODO_STATUS_LABELS[s])}</option>`).join("")}
          </select>
        </div>
        <div class="field">
          <label for="cf-todo-priority">Приоритет</label>
          <select id="cf-todo-priority" class="cf-select" data-field="priority">
            ${TODO_PRIORITIES.map((p) => `<option value="${p}"${p === draft.priority ? " selected" : ""}>${escapeHtml(TODO_PRIORITY_LABELS[p])}</option>`).join("")}
          </select>
        </div>
      </div>
      <div class="field">
        <label for="cf-todo-assignee">Исполнитель</label>
        <select id="cf-todo-assignee" class="cf-select" data-field="assignee">
          <option value="">Без исполнителя</option>
          ${assigneeMarkup}
        </select>
      </div>
      <div class="field">
        <label for="cf-todo-due">Срок (дата и время)</label>
        <input id="cf-todo-due" class="cf-input" type="datetime-local" data-field="dueAtRaw" value="${escapeHtml(dueValue)}" />
      </div>
      <h4>Заказ</h4>
      <div class="order-ref">
        <span class="num">${orderRef && orderRef.num ? `№${escapeHtml(orderRef.num)}` : "не привязан"}</span>
        <span class="spacer" style="flex:1 1 auto"></span>
        <button type="button" class="cf-btn" data-act="pick-order">Выбрать</button>
        ${orderRef ? '<button type="button" class="cf-btn cf-btn--ghost" data-act="unlink-order">Отвязать</button>' : ""}
      </div>
      <h4>Чек-лист</h4>
      ${checklist.length ? checklist.map((item) => `
        <div class="check-item${item.done ? " done" : ""}">
          <input type="checkbox" class="cf-checkbox" data-act="toggle-check" data-check-id="${escapeHtml(item.id)}"${item.done ? " checked" : ""} aria-label="Отметить пункт" />
          <span class="txt">${escapeHtml(item.text)}</span>
          <button type="button" class="mini" data-act="del-check" data-check-id="${escapeHtml(item.id)}" title="Удалить пункт">✕</button>
        </div>`).join("") : '<div class="cf-empty" style="padding:10px">Пунктов пока нет</div>'}
      <div class="check-add">
        <input class="cf-input" data-field="checkNew" maxlength="300" placeholder="Новый пункт чек-листа" />
        <button type="button" class="cf-btn" data-act="add-check">Добавить</button>
      </div>
      ${callRef && callRef.entityId ? `
        <h4>Звонок</h4>
        <div class="call-row">
          <button type="button" class="cf-btn cf-btn--primary" data-act="call"${state.call.busy ? " disabled" : ""}>${callActive ? "Завершить звонок" : "Позвонить через CrmFix"}</button>
          <span class="call-status${state.call.error ? " is-error" : ""}">${escapeHtml(state.call.error || (callActive ? "Идёт звонок…" : (callRef.customerName || "")))}</span>
        </div>` : ""}
      <div class="detail-actions">
        <button type="button" class="cf-btn cf-btn--primary" data-act="save">Сохранить</button>
        <button type="button" class="cf-btn cf-btn--danger" data-act="delete">Удалить</button>
      </div>
      ${showOrderBlocks ? `
        <h4>Комментарии заказа <button type="button" class="cf-btn cf-btn--ghost" data-act="refresh-order" style="height:24px;font-size:11px">обновить</button></h4>
        ${state.orderData.comments.length ? state.orderData.comments.map((entry) => `
          <div class="msg cf-card">
            <div class="meta cf-card__meta"><span>${escapeHtml(entry.author || entry.source || "CrmFix")}</span><span>${escapeHtml(entry.date || "")}</span></div>
            <div class="txt">${escapeHtml(entry.text)}</div>
          </div>`).join("") : '<div class="cf-empty" style="padding:10px">Комментариев нет</div>'}
        <h4>Перемещения</h4>
        ${state.orderData.transfers.length ? state.orderData.transfers.slice().reverse().map((entry) => `
          <div class="msg cf-card">
            <div class="meta cf-card__meta"><span>${escapeHtml(entry.toName || entry.toId || "Перемещение")}</span><span>${escapeHtml(entry.at ? String(entry.at).slice(0, 16).replace("T", " ") : "")}</span></div>
            ${entry.note ? `<div class="note">${escapeHtml(entry.note)}</div>` : ""}
          </div>`).join("") : '<div class="cf-empty" style="padding:10px">Перемещений нет</div>'}
      ` : ""}
    `;
    // Карточку мог перерисовать фоновый процесс — сохраняем вид кнопки удаления.
    paintDeleteButton();
  }

  function selectTask(id, options = {}) {
    disarmDelete();
    state.selectedId = id || null;
    state.draft = null;
    state.orderData = { comments: [], transfers: [] };
    state.orderSeq += 1;
    renderBoard();
    renderDetail();
    const opts = options || {};
    if (opts.fetchOrder) {
      const task = state.tasks.find((item) => item.id === state.selectedId);
      if (task && task.orderRef) loadOrderData(task.orderRef);
    }
  }

  function scheduleSave() {
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => {
      state.saveTimer = null;
      saveNow({ closeOnSave: false });
    }, 400);
  }

  // Автосохранение по input вызывает saveNow() без closeOnSave и карточку не закрывает.
  async function saveNow(options = {}) {
    const opts = options && typeof options === "object" ? options : {};
    clearTimeout(state.saveTimer);
    state.saveTimer = null;
    if (!state.draft) return false;
    const draftId = state.draft.id;
    const draft = normalizeTask(state.draft);
    const res = await send({ type: "TODO_UPSERT", task: draft });
    if (!res || !res.ok) {
      setStatus((res && res.error) || "Не удалось сохранить задачу", true);
      return false;
    }
    applyState(res);
    if (state.draft && state.draft.id === draftId) {
      state.draft = {
        ...state.draft,
        id: draft.id,
        updatedAt: res.task ? res.task.updatedAt : draft.updatedAt,
        ...(draft.planKey ? { planKey: draft.planKey } : {}),
        ...(draft.syncHash ? { syncHash: draft.syncHash } : {})
      };
      if (opts.closeOnSave === true && state.selectedId === draftId) selectTask(null);
    }
    setStatus("Сохранено");
    return true;
  }

  // ---------- удаление по «даблтапу» вместо браузерного confirm() ----------
  // Первое нажатие вооружает кнопку, второе за DELETE_ARM_MS удаляет задачу.
  // Подтверждение живёт внутри планера и сбрасывается по таймеру, смене
  // черновика, открытию другой карточки или клику вне кнопки удаления.

  const DELETE_ARM_MS = 4000;

  function deleteButton() {
    return $('[data-act="delete"]');
  }

  function isDeleteArmed() {
    return Boolean(state.deleteArmed && state.deleteArmTaskId && state.deleteArmTaskId === state.selectedId);
  }

  function paintDeleteButton() {
    const btn = deleteButton();
    if (!btn) return;
    const armed = isDeleteArmed();
    btn.classList.toggle("is-confirm", armed);
    btn.textContent = armed ? "Точно удалить?" : "Удалить";
    btn.disabled = Boolean(state.deleting);
  }

  function disarmDelete() {
    clearTimeout(state.deleteArmTimer);
    state.deleteArmTimer = null;
    state.deleteArmed = false;
    state.deleteArmTaskId = null;
    paintDeleteButton();
  }

  function armDelete() {
    if (!state.selectedId) return;
    state.deleteArmed = true;
    state.deleteArmTaskId = state.selectedId;
    paintDeleteButton();
    clearTimeout(state.deleteArmTimer);
    state.deleteArmTimer = setTimeout(() => disarmDelete(), DELETE_ARM_MS);
  }

  function handleDeleteClick() {
    if (state.deleting) return;
    if (isDeleteArmed()) {
      disarmDelete();
      deleteTask();
      return;
    }
    armDelete();
  }

  async function deleteTask() {
    if (state.deleting) return;
    const id = state.selectedId;
    if (!id) return;
    state.deleting = true;
    paintDeleteButton();
    try {
      const res = await send({ type: "TODO_DELETE", id });
      if (!res || !res.ok) {
        setStatus((res && res.error) || "Не удалось удалить задачу", true);
        return;
      }
      applyState(res);
      selectTask(null);
      setStatus("Задача удалена");
    } finally {
      state.deleting = false;
      paintDeleteButton();
    }
  }

  // ---- реальная телефония CrmFix (софтфон) ----
  // Никаких tel:-заглушек: background вызывает тот же API, что и кнопка в CRM.

  function paintCallState() {
    renderBoard();
    if (state.selectedId) renderDetail();
  }

  async function startCall(task) {
    const ref = task && task.callRef;
    if (!ref || !ref.entityId) {
      setStatus("У задачи нет номера для звонка", true);
      return;
    }
    state.call.busy = true;
    state.call.error = null;
    paintCallState();
    try {
      const res = await send({
        type: "CRM_CALL",
        entityId: ref.entityId,
        entityType: ref.entityType || "Enrollment",
        phone: ref.phone || ""
      }, 20000);
      if (!res || !res.ok) {
        state.call.error = (res && res.error) || "Не удалось позвонить";
        setStatus(state.call.error, true);
        return;
      }
      state.call.taskId = task.id;
      state.call.sessionId = res.sessionId || null;
      // Сессия может прийти позже — CRM открывает окно звонка сам через Aj.watch.
      setStatus(res.sessionId ? "Звонок запущен в CrmFix" : "Звонок передан в софтфон CrmFix");
    } finally {
      state.call.busy = false;
      paintCallState();
    }
  }

  async function endCall() {
    if (!state.call.sessionId) return;
    const sessionId = state.call.sessionId;
    state.call.busy = true;
    paintCallState();
    try {
      const res = await send({ type: "CRM_END_CALL", sessionId }, 20000);
      if (!res || !res.ok) {
        state.call.error = (res && res.error) || "Не удалось завершить звонок";
        setStatus(state.call.error, true);
        return;
      }
      setStatus("Звонок завершён");
    } finally {
      state.call.taskId = null;
      state.call.sessionId = null;
      state.call.busy = false;
      paintCallState();
    }
  }

  function toggleCall(taskId) {
    if (state.call.busy) return;
    const task = state.tasks.find((item) => item.id === taskId);
    if (!task) return;
    if (state.call.taskId === taskId && state.call.sessionId) endCall();
    else startCall(task);
  }

  async function setTaskStatus(id, status) {
    const task = state.tasks.find((item) => item.id === id);
    if (!task || !canTransition(task.status, status)) return false;
    const res = await send({ type: "TODO_SET_STATUS", id, status });
    if (!res || !res.ok) {
      setStatus((res && res.error) || "Не удалось сменить статус", true);
      return false;
    }
    applyState(res);
    if (state.draft && state.draft.id === id) {
      state.draft.status = status;
      if (res.task) state.draft.updatedAt = res.task.updatedAt;
    }
    if (state.selectedId === id) renderDetail();
    setStatus(`Статус: ${TODO_STATUS_LABELS[status] || status}`);
    return true;
  }

  async function moveStatus(id, direction) {
    const task = state.tasks.find((item) => item.id === id);
    if (!task) return;
    const index = TODO_STATUSES.indexOf(task.status);
    const next = TODO_STATUSES[index + Number(direction)];
    if (!next) return;
    await setTaskStatus(id, next);
  }

  async function setView(patch) {
    state.view = normalizeView({ ...state.view, ...(patch || {}) });
    syncViewButtons();
    renderBoard();
    if (patch && patch.showComments !== undefined) renderDetail();
    clearTimeout(state.viewTimer);
    state.viewTimer = setTimeout(async () => {
      const res = await send({ type: "TODO_UPSERT", view: state.view });
      if (res && res.ok) applyState(res);
    }, 200);
  }

  async function createTask() {
    const task = normalizeTask({ title: "Новая задача", kind: "order" });
    const res = await send({ type: "TODO_UPSERT", task });
    if (!res || !res.ok) {
      setStatus((res && res.error) || "Не удалось создать задачу", true);
      return;
    }
    applyState(res);
    selectTask(task.id);
    setStatus("Задача создана");
  }

  // ---------- выбор заказа ----------

  function mountLauncher() {
    // Планер доступен на всех страницах CRM: SPA-переход не закрывает панель.
    // Если launch API уже сообщил «не авторизован», не дёргаем mount(): он
    // удалит группу вместе с хостом и его Shadow DOM. Защита от вшивания в
    // формы при этом не страдает — штатные вызовы mount на load/интервале/
    // cf-crmfix-auth всё равно убирают кнопки с логин-страницы.
    const launcher = window.__cfLauncher;
    if (launcher && typeof launcher.isAuthed === "function" && !launcher.isAuthed()) return;
    // Header CRM один и тот же на всех страницах: планер всегда остаётся в
    // общей группе #crmfix-launcher-group рядом с «Маркетом», без floating.
    launcher.mount(host);
  }

  // Число из ячейки «Просрочка (дни)»: "-"/пусто/0 дают 0, отрицательные
  // остаются отрицательными и отбрасываются findOverdueRows().
  function parseOverdueCell(cell) {
    const text = String((cell && (cell.innerText || cell.textContent)) || "").trim();
    const match = text.match(/-?\d+/);
    if (!match) return 0;
    const value = Number(match[0]);
    return Number.isFinite(value) ? Math.trunc(value) : 0;
  }

  function readOverdueDays(row) {
    if (!row) return 0;
    const cells = Array.from(row.querySelectorAll(".ag-cell"));
    // Заголовок «Просрочка (дни)» в текущей CRM имеет col-id="0", а порядок
    // ячеек в DOM не совпадает с порядком заголовков — искать по индексу
    // нельзя. Берём col-id из заголовка и ищем ячейку с этим col-id.
    const headers = Array.from(document.querySelectorAll(".ag-header-cell, [role='columnheader']"));
    const header = headers.find((item) => /просроч/i.test(
      [item.innerText, item.textContent, item.getAttribute("col-id"), item.getAttribute("aria-label")]
        .filter(Boolean).join(" ")
    ));
    const colId = header && header.getAttribute("col-id");
    if (colId) {
      const cell = cells.find((item) => item.getAttribute("col-id") === colId);
      // Нашли нужную ячейку — возвращаем её значение, даже если там 0 или "-".
      // Иначе fallback мог бы взять число из соседней колонки.
      if (cell) return parseOverdueCell(cell);
    }
    for (const cell of cells) {
      const meta = [
        cell.getAttribute("col-id"),
        cell.getAttribute("data-field"),
        cell.getAttribute("aria-label"),
        cell.getAttribute("title")
      ].filter(Boolean).join(" ");
      if (!/просроч|overdue/i.test(meta)) continue;
      return parseOverdueCell(cell);
    }
    return 0;
  }

  // Колонка «Создан» (col-id="Created"): текст ячейки сохраняем как есть,
  // разбор даты делает isRecentOrder() — так DOM-хелпер остаётся чистым.
  // Если col-id изменился, ищем заголовок по подписи «Создан/Created».
  function readCreatedText(row) {
    if (!row || typeof row !== "object") return "";
    const cells = Array.from(row.querySelectorAll(".ag-cell"));
    const direct = cells.find((item) => item.getAttribute("col-id") === "Created");
    if (direct) return String((direct.innerText || direct.textContent) || "").trim();
    const headers = Array.from(document.querySelectorAll(".ag-header-cell, [role='columnheader']"));
    const header = headers.find((item) => /создан|created/i.test(
      [item.innerText, item.textContent, item.getAttribute("col-id"), item.getAttribute("aria-label")]
        .filter(Boolean).join(" ")
    ));
    const colId = header && header.getAttribute("col-id");
    if (colId) {
      const cell = cells.find((item) => item.getAttribute("col-id") === colId);
      if (cell) return String((cell.innerText || cell.textContent) || "").trim();
    }
    for (const cell of cells) {
      const meta = [
        cell.getAttribute("col-id"),
        cell.getAttribute("data-field"),
        cell.getAttribute("aria-label"),
        cell.getAttribute("title")
      ].filter(Boolean).join(" ");
      if (!/создан|created/i.test(meta)) continue;
      return String((cell.innerText || cell.textContent) || "").trim();
    }
    return "";
  }

  function domOrderRows() {
    const rows = document.querySelectorAll(".ag-row");
    const out = [];
    for (const row of rows) {
      if (out.length >= 300) break;
      // В ячейке номера после перевода строки может быть бейдж комментариев
      // («2644-01818 \n1»). Берём только первую строку, иначе номер склеится.
      // Порядок ячеек в DOM не совпадает с порядком заголовков, поэтому если
      // приоритетный селектор не сработал — перебираем все ячейки строки.
      const firstLine = (el) => String((el && (el.innerText || el.textContent)) || "")
        .split(/\r?\n/)[0]
        .replace(/[\s\u00a0\u200b]/g, "")
        .replace(/[\u2010-\u2015\u2212]/g, "-");
      const preferred = row.querySelector(
        '.ag-cell[col-id="Number"], .ag-cell[data-field="Number"], .ag-cell[col-id="Номер заказа"]'
      );
      let match = preferred ? firstLine(preferred).match(/(\d+-\d+)/) : null;
      if (!match) {
        for (const cell of row.querySelectorAll(".ag-cell")) {
          match = firstLine(cell).match(/(\d+-\d+)/);
          if (match) break;
        }
      }
      if (!match) match = firstLine(row).match(/(\d+-\d+)/);
      if (!match) continue;
      const link = row.querySelector("a[href]");
      out.push({
        num: match[1],
        label: String(row.innerText || "").replace(/\s+/g, " ").trim().slice(0, 90),
        href: link ? link.href : "",
        id: "",
        overdueDays: readOverdueDays(row),
        createdAt: readCreatedText(row)
      });
    }
    return out;
  }

  async function ensureOrderSources() {
    if (state.orderSources.length) return;
    const res = await send({ type: "ORDERS_COMMENT_MAP" });
    if (res && res.ok) {
      state.commentsCache = { map: res.map || {}, ids: res.ids || {} };
    }
    const byNum = new Map();
    for (const row of domOrderRows()) byNum.set(row.num, row);
    for (const [num, info] of Object.entries(state.commentsCache.map || {})) {
      if (byNum.has(num)) continue;
      byNum.set(num, {
        num,
        label: String((info && info.text) || "").replace(/\s+/g, " ").trim().slice(0, 90),
        href: "",
        id: ""
      });
    }
    state.orderSources = [...byNum.values()].map((row) => ({
      ...row,
      id: row.id || state.commentsCache.ids[row.num] || ((state.commentsCache.map[row.num] || {}).id || "")
    }));
  }

  function renderPickerOptions(query) {
    const list = fuzzySearch(state.orderSources, query, (row) => `${row.num} ${row.label}`).slice(0, 40);
    const target = $('[data-role="picker-list"]');
    if (!target) return;
    target.innerHTML = list.length
      ? list.map((row) => `<button type="button" class="order-option" data-num="${escapeHtml(row.num)}">
          <span class="num">№${escapeHtml(row.num)}</span><span class="lbl">${escapeHtml(row.label)}</span>
        </button>`).join("")
      : '<div class="cf-empty">Ничего не найдено</div>';
  }

  const replayOpenAnim = window.__cfUiDom.replayOpenAnim;

  function openPicker(taskId) {
    state.pickerTaskId = taskId || state.selectedId;
    state.pickerOpen = true;
    const pickerEl = $('[data-role="picker"]');
    pickerEl.classList.remove("hidden");
    // Оверлей проявляется, карточка выбора слегка всплывает.
    replayOpenAnim(pickerEl, "cf-anim-fade");
    replayOpenAnim($(".picker-box"), "cf-anim-pop");
    const input = $('[data-role="picker-search"]');
    input.value = "";
    renderPickerOptions("");
    ensureOrderSources().then(() => renderPickerOptions(input.value));
    input.focus();
  }

  function closePicker() {
    state.pickerOpen = false;
    state.pickerTaskId = null;
    const pickerEl = $('[data-role="picker"]');
    pickerEl.classList.add("hidden");
    // Закрытие мгновенное (display:none не интерполируется) — классы снимаем,
    // чтобы следующее открытие гарантированно переиграло анимацию.
    pickerEl.classList.remove("cf-anim-fade");
    const box = $(".picker-box");
    if (box) box.classList.remove("cf-anim-pop");
  }

  async function confirmOrder(num) {
    const source = state.orderSources.find((row) => row.num === num);
    let id = source ? source.id : "";
    const res = await send({ type: "RESOLVE_ORDER_ID_BY_NUMBER", number: num });
    if (res && res.ok && res.id) id = res.id;
    if (!id) {
      setStatus("Не удалось определить ID заказа", true);
      return;
    }
    const task = state.tasks.find((item) => item.id === state.pickerTaskId);
    if (!task) {
      closePicker();
      return;
    }
    const href = (source && source.href) || `/orders/${encodeURIComponent(id)}`;
    const saved = await send({
      type: "TODO_LINK_ORDER",
      id: task.id,
      orderRef: { num, id, href }
    });
    closePicker();
    if (!saved || !saved.ok) {
      setStatus((saved && saved.error) || "Не удалось привязать заказ", true);
      return;
    }
    applyState(saved);
    state.draft = null;
    selectTask(task.id, { fetchOrder: true });
    setStatus(`Заказ №${num} привязан`);
  }

  async function loadOrderData(ref) {
    if (!ref) return;
    const seq = ++state.orderSeq;
    let comments = [];
    const info = (state.commentsCache.map || {})[ref.num];
    if (info) {
      const markerRe = /\[crmfix-transfer:v1\][\s\S]*?(?:\[\/crmfix-transfer:v1\]|$)/g;
      comments = (Array.isArray(info.entries) ? info.entries : [])
        .map((entry) => ({ ...entry, text: String(entry.text || "").replace(markerRe, "").trim() }))
        .filter((entry) => entry.text);
    }
    let transfers = [];
    if (ref.id) {
      const res = await send({ type: "GET_TRANSFER_HISTORY", orderId: ref.id });
      if (res && res.ok) transfers = Array.isArray(res.history) ? res.history : [];
    }
    if (seq !== state.orderSeq) return;
    state.orderData = { comments, transfers };
    if (state.view.showComments) renderDetail();
  }

  // ---------- сканер плана-графика ----------

  function readServiceCenter() {
    let keys = [];
    try {
      keys = Object.keys(localStorage);
    } catch (_) {
      /* приватный режим — используем host */
    }
    return serviceCenterKey({ keys, host: location.host });
  }

  /**
   * Сканер план-графика: читает реальные записи из CrmFix (/odata/enrollments)
   * через background и создаёт по одной задаче на каждую запись.
   * Раньше здесь был DOM-поиск слова «план-график» и одна aggregate-задача
   * «Прозвонить план-график» сnotes «Строк плана: N» — бесполезная ерунда.
   */
  async function scanPlan(options = {}) {
    if (state.busy) return;
    state.busy = true;
    const opts = options || {};
    try {
      setStatus("Загружаем записи план-графика из CrmFix…");
      // Только одна неделя вперёд: daysBack=0, daysAhead=7. Бэкенд трактует
      // 0 как 7 дней назад, поэтому дополнительно фильтруем сам ответ.
      const res = await send({ type: "PLAN_ENROLLMENTS", daysBack: 0, daysAhead: PLAN_WINDOW_DAYS }, 20000);
      if (!res || !res.ok) {
        setStatus((res && res.error) || "Не удалось получить план-график из CrmFix", true);
        return;
      }
      const now = Date.now();
      const rows = (Array.isArray(res.rows) ? res.rows : [])
        .filter((row) => isEnrollmentInPlanWindow(row, now));
      const serviceCenterId = res.serviceCenterId || readServiceCenter();
      const tasks = makeEnrollmentTasks(rows, { serviceCenterId, now });

      let changed = 0;
      for (const task of tasks) {
        if (await upsertScannedTask(task)) changed += 1;
      }

      // Старая aggregate-задача больше не нужна: она дублирует реальные записи.
      for (const task of state.tasks.slice()) {
        if (!isLegacyPlanTask(task)) continue;
        const del = await send({ type: "TODO_DELETE", id: task.id });
        if (del && del.ok) applyState(del);
      }

      renderBoard();
      renderDetail();
      if (!rows.length) {
        setStatus("В плане-графике записей нет");
      } else {
        setStatus(`План-график: записей ${rows.length}, задач ${tasks.length}, обновлено ${changed}`);
      }
      if (opts.manual && state.open && tasks.length) {
        selectTask(tasks[0].id);
      }
    } finally {
      state.busy = false;
    }
  }

  // ---------- общий суточный гейт трёх автосканеров ----------
  // Одна метка в chrome.storage.local на все три автосканера: перезагрузка
  // страницы не должна пересоздавать задачи по несколько раз в день. Ручные
  // кнопки вызывают scanPlan/scanOverdueOrders/scanTodayPlan напрямую и гейт
  // не используют. Без chrome API (тесты) гейт не блокирует — как раньше.
  const AUTO_SCAN_STAMP_KEY = "cfTodoAutoScanAt";
  const AUTO_SCAN_INTERVAL_MS = 24 * 60 * 60 * 1000;
  let autoScanGatePromise = null;

  function storageLocalGet(key) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (values) => { if (!done) { done = true; resolve(values || {}); } };
      try {
        if (typeof chrome === "undefined") { finish(null); return; }
        const api = chrome.storage && chrome.storage.local;
        if (!api || typeof api.get !== "function") { finish(null); return; }
        const ret = api.get(key, finish);
        if (ret && typeof ret.then === "function") ret.then(finish, () => finish(null));
      } catch (_) {
        finish(null);
      }
    });
  }

  function storageLocalSet(key, value) {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      try {
        if (typeof chrome === "undefined") { finish(); return; }
        const api = chrome.storage && chrome.storage.local;
        if (!api || typeof api.set !== "function") { finish(); return; }
        const ret = api.set({ [key]: value }, finish);
        if (ret && typeof ret.then === "function") ret.then(finish, () => finish());
      } catch (_) {
        finish();
      }
    });
  }

  async function readAutoScanGate(now) {
    const values = await storageLocalGet(AUTO_SCAN_STAMP_KEY);
    const stamp = Number(values && values[AUTO_SCAN_STAMP_KEY]);
    if (Number.isFinite(stamp) && stamp > 0 && now - stamp < AUTO_SCAN_INTERVAL_MS) return false;
    await storageLocalSet(AUTO_SCAN_STAMP_KEY, now);
    return true;
  }

  function autoScanAllowed(now = Date.now()) {
    // Один read/write на загрузку контент-скрипта: три вызова не должны гоняться
    // за одной и той же меткой и все вместе решить «сегодня ещё не бегали».
    if (!autoScanGatePromise) autoScanGatePromise = readAutoScanGate(now).catch(() => true);
    return autoScanGatePromise;
  }

  function maybeAutoScan() {
    if (state.autoScanPromise) return state.autoScanPromise;
    if (!todoAuthed()) return Promise.resolve();
    if (state.autoScanDone || !isOrdersPage()) return Promise.resolve();
    state.autoScanPromise = autoScanAllowed().then((allowed) => {
      if (!allowed || state.autoScanDone) return null;
      state.autoScanDone = true;
      return scanPlan({});
    }).finally(() => {
      state.autoScanPromise = null;
    });
    return state.autoScanPromise;
  }

  // ---------- сканеры: просроченные заказы и блок «Сегодня» ----------

  async function upsertScannedTask(task) {
    const prev = state.tasks.find((item) => item &&
      (item.id === task.id || (task.planKey && item.planKey === task.planKey)));
    const prevId = (prev && prev.orderRef && prev.orderRef.id) || "";
    const nextId = (task.orderRef && task.orderRef.id) || "";
    const prevHref = (prev && prev.orderRef && prev.orderRef.href) || "";
    const nextHref = (task.orderRef && task.orderRef.href) || "";
    const changed = !prev ||
      prev.planKey !== task.planKey ||
      prev.title !== task.title ||
      prev.source !== task.source ||
      prevId !== nextId ||
      prevHref !== nextHref;
    if (!changed) return false;
    // Пользовательские правки (статус, приоритет, заметки, чек-лист) сохраняем.
    const payload = prev
      ? {
        ...prev, ...task,
        status: prev.status,
        priority: prev.priority,
        notes: prev.notes,
        checklist: prev.checklist,
        createdAt: prev.createdAt
      }
      : task;
    const res = await send({ type: "TODO_UPSERT", task: payload });
    if (!res || !res.ok) {
      setStatus((res && res.error) || "Не удалось сохранить найденную задачу", true);
      return false;
    }
    applyState(res);
    return true;
  }

  // Разовая чистка мусорных задач от старого бага парсинга: «Просрочка 0 дн.».
  // Удаляем через тот же TODO_DELETE, что и кнопка в карточке, и только задачи
  // сканера — по тому же принципу, что isLegacyPlanTask() в scanPlan().
  async function cleanupStaleOverdueTasks() {
    if (state.staleOverdueCleanupDone || !state.stateLoaded) return 0;
    state.staleOverdueCleanupDone = true;
    let removed = 0;
    for (const task of state.tasks.slice()) {
      if (!isStaleZeroOverdueTask(task)) continue;
      const del = await send({ type: "TODO_DELETE", id: task.id });
      if (del && del.ok) {
        applyState(del);
        removed += 1;
      }
    }
    return removed;
  }

  async function scanOverdueOrders() {
    await cleanupStaleOverdueTasks();
    const now = Date.now();
    // Ручная кнопка вызывает тот же сканер: заказы старше года (и строки без
    // разбираемой даты «Создан») отбрасываются и здесь.
    const rows = findOverdueRows(domOrderRows(), OVERDUE_LIMIT, { requireCreatedAt: true, now });
    const serviceCenterId = readServiceCenter();
    let created = 0;
    for (const row of rows) {
      if (!row.id) {
        try {
          const res = await send({ type: "RESOLVE_ORDER_ID_BY_NUMBER", number: row.num }, 6000);
          if (res && res.ok && res.id) row.id = String(res.id);
        } catch (_) {
          // Без ID задача всё равно создаётся — номер заказа есть.
        }
      }
      const task = makeOverdueTask(row, {
        serviceCenterId,
        now,
        days: row.overdueDays,
        id: row.id
      });
      if (!task) continue;
      if (await upsertScannedTask(task)) created += 1;
    }
    // Автосканер мог стартовать до loadState(): тогда первая чистка ничего не
    // видела. После upsert'ов состояние уже загружено — пробуем ещё раз.
    await cleanupStaleOverdueTasks();
    setStatus(`Просроченных заказов: ${rows.length}, создано/обновлено ${created}`);
  }

  function maybeAutoOverdueScan() {
    if (state.autoOverduePromise) return state.autoOverduePromise;
    if (!todoAuthed()) return Promise.resolve();
    if (state.autoOverdueDone || !isOrdersPage()) return Promise.resolve();
    state.autoOverduePromise = autoScanAllowed().then((allowed) => {
      if (!allowed || state.autoOverdueDone) return null;
      state.autoOverdueDone = true;
      return scanOverdueOrders();
    }).finally(() => {
      state.autoOverduePromise = null;
    });
    return state.autoOverduePromise;
  }

  /**
   * «План-график: Сегодня» — тоже реальные записи CrmFix, а не текст из DOM.
   * Фильтруем по локальному дню, чтобы не зависеть от часового пояса CRM.
   */
  async function scanTodayPlan() {
    setStatus("Загружаем записи на сегодня из CrmFix…");
    const res = await send({ type: "PLAN_ENROLLMENTS", daysBack: 1, daysAhead: 1 }, 20000);
    if (!res || !res.ok) {
      setStatus((res && res.error) || "Не удалось получить план на сегодня", true);
      return;
    }
    const today = localDayKey(Date.now());
    const rows = (Array.isArray(res.rows) ? res.rows : []).filter((row) => {
      if (!row || !row.DateBegin) return false;
      const time = new Date(row.DateBegin).getTime();
      return Number.isFinite(time) && localDayKey(time) === today;
    });
    const tasks = makeEnrollmentTasks(rows, {
      serviceCenterId: res.serviceCenterId || readServiceCenter(),
      now: Date.now()
    });
    let created = 0;
    for (const task of tasks) {
      if (await upsertScannedTask(task)) created += 1;
    }
    setStatus(`План на сегодня: записей ${rows.length}, создано ${created}`);
  }

  function maybeAutoTodayScan() {
    if (state.autoTodayPromise) return state.autoTodayPromise;
    if (!todoAuthed()) return Promise.resolve();
    if (state.autoTodayDone || !isOrdersPage()) return Promise.resolve();
    state.autoTodayPromise = autoScanAllowed().then((allowed) => {
      if (!allowed || state.autoTodayDone) return null;
      state.autoTodayDone = true;
      return scanTodayPlan();
    }).finally(() => {
      state.autoTodayPromise = null;
    });
    return state.autoTodayPromise;
  }

  // ---------- применение удалённых записей TODO_SYNC ----------

  function normalizeRemoteRecord(record) {
    if (!record || typeof record !== "object") return null;
    const orderNum = String(record.orderNum || record.num || "").replace(/[\s\u00a0]/g, "").trim();
    if (!orderNum) return null;
    return {
      orderNum,
      sc: String(record.sc || ""),
      updatedAt: String(record.updatedAt || ""),
      status: normalizeStatus(record.status),
      priority: normalizePriority(record.priority),
      dueAt: todoIsoOrNull(record.dueAt),
      hash: String(record.hash || "")
    };
  }

  async function applyRemoteSync() {
    const now = Date.now();
    if (!isOrdersPage()) return;
    if (now - state.lastRemoteSyncAt < 30000) return;
    if (state.remoteSyncPromise) return state.remoteSyncPromise;
    state.lastRemoteSyncAt = now;
    state.remoteSyncPromise = (async () => {
      const res = await send({ type: "TODO_SYNC" });
      if (!res || !res.ok || !Array.isArray(res.records)) return;
      let applied = 0;
      for (const raw of res.records.slice(0, 50)) {
        const record = normalizeRemoteRecord(raw);
        if (!record || !record.hash) continue;
        const local = state.tasks.find((task) =>
          task && task.orderRef && task.orderRef.num === record.orderNum &&
          ((task.syncHash && task.syncHash === record.hash) || task.source === "task-sync")
        );
        // Хеш не меняется при смене статуса/приоритета/срока — обновление
        // определяем по времени последней синхронизации, а не по хешу.
        const localSyncAt = (local && local.syncUpdatedAt && new Date(local.syncUpdatedAt).getTime()) || 0;
        const remoteAt = new Date(record.updatedAt).getTime();
        if (local && Number.isFinite(remoteAt) && localSyncAt >= remoteAt) continue;
        const payload = local
          ? {
            ...local,
            status: record.status,
            priority: record.priority,
            dueAt: record.dueAt,
            syncHash: record.hash,
            syncUpdatedAt: record.updatedAt,
            updatedAt: now
          }
          : normalizeTask({
            title: `Задача по заказу №${record.orderNum}`,
            kind: "order",
            status: record.status,
            priority: record.priority,
            dueAt: record.dueAt,
            orderRef: { num: record.orderNum },
            source: "task-sync",
            syncHash: record.hash,
            syncUpdatedAt: record.updatedAt,
            createdAt: now,
            updatedAt: now
          }, now);
        const saved = await send({ type: "TODO_UPSERT", task: payload, suppressMarker: true });
        if (saved && saved.ok) {
          applyState(saved);
          applied += 1;
        }
      }
      if (applied) setStatus(`Синхронизировано задач: ${applied}`);
    })().catch(() => {
      // Синхронизация не должна ломать работу планера.
    }).finally(() => {
      state.remoteSyncPromise = null;
    });
    return state.remoteSyncPromise;
  }

  // ---------- переключатель «Сервер синхронизации» (отдельный канал §3) ----------
  // Это не настройки stats-бэкенда: в remote уходят только поля задачи,
  // токен CrmFix / install_id / JWT / комментарии заказа / телеметрия — никогда.

  function formatRemoteTime(iso) {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString();
  }

  function renderRemoteStatus(message, isError = false) {
    const el = $('[data-role="remote-status"]');
    if (!el) return;
    const settings = state.remote || normalizeRemoteSettings(null);
    const base = settings.enabled
      ? `Авто · подключено · r${settings.lastRevision || 0}${settings.lastSyncAt ? ` · ${formatRemoteTime(settings.lastSyncAt)}` : ""}`
      : "Авто · локальный режим (адрес не задан или сервер недоступен)";
    const error = settings.lastError ? ` · ${settings.lastError}` : "";
    el.textContent = message ? `${message}${error}` : `${base}${error}`;
    el.classList.toggle("err", Boolean(isError || settings.lastError));
  }

  async function loadRemoteStatus() {
    const res = await send({ type: "TODO_REMOTE_STATUS" });
    if (!res || !res.ok) return false;
    state.remote = normalizeRemoteSettings(res.settings);
    renderRemoteStatus();
    return true;
  }

  /** Справочник исполнителей: при ошибке остаёмся на ранее загруженном списке. */
  async function loadAssignees() {
    try {
      const res = await send({ type: "TODO_ASSIGNEES" });
      if (!res || !res.ok || !Array.isArray(res.assignees)) return;
      state.assignees = res.assignees.filter((item) => item && item.name);
      const detailEl = $('[data-role="detail"]');
      if (state.open && detailEl && !detailEl.contains(document.activeElement)) renderDetail();
    } catch (_) {
      // Справочник необязателен: задачи продолжают работать локально.
    }
  }

  async function syncRemoteNow(options = {}) {
    const opts = options && typeof options === "object" ? options : {};
    if (!state.remote || !state.remote.enabled) {
      if (!opts.silent) renderRemoteStatus("Сервер синхронизации выключен", true);
      return false;
    }
    const now = Date.now();
    // Фон уже обновляет задачи по SSE; тихий pull нужен только как подстраховка.
    if (opts.silent && now - state.lastRemotePullAt < 5000) return false;
    state.lastRemotePullAt = now;
    if (!opts.silent) renderRemoteStatus("Обновление…");
    const res = await send({ type: "TODO_REMOTE_SYNC" });
    state.remote = normalizeRemoteSettings((res && res.settings) || state.remote);
    if (res && res.ok) {
      if (res.state) applyState(res);
      else await loadState();
      renderRemoteStatus();
      if (!opts.silent) renderRemoteStatus(`Принято: ${res.applied || 0}, удалено: ${res.deleted || 0}`);
      return true;
    }
    renderRemoteStatus((res && res.error) || "Нет связи с сервером", true);
    return false;
  }

  /** Небольшой toast поверх CRM; модуль подключён в manifest как shared/ui/toast.js. */
  function showRemoteToast(text) {
    try {
      if (text && window.__cfToast && typeof window.__cfToast.show === "function") {
        window.__cfToast.show(text, { type: "info", duration: 2400 });
      }
    } catch (_) {
      /* toast — улучшение, без него планер работает */
    }
  }

  /** Фон применил remote-изменения: перечитаем задачи и статус, покажем toast. */
  async function onRemoteTasksChanged(message) {
    await loadState();
    await loadRemoteStatus();
    const added = Array.isArray(message && message.added) ? message.added.length : 0;
    const changed = Array.isArray(message && message.changed) ? message.changed.length : 0;
    const removedIds = Array.isArray(message && message.removedIds) ? message.removedIds.length : 0;
    const parts = [];
    if (added) parts.push(`новых: ${added}`);
    if (changed) parts.push(`изменено: ${changed}`);
    if (removedIds) parts.push(`удалено: ${removedIds}`);
    showRemoteToast(parts.length ? `Планер обновлён · ${parts.join(", ")}` : "Планер обновлён");
  }

  if (chrome.runtime && chrome.runtime.onMessage && typeof chrome.runtime.onMessage.addListener === "function") {
    chrome.runtime.onMessage.addListener((message) => {
      if (!message || message.type !== "REMOTE_TASKS_CHANGED") return;
      void onRemoteTasksChanged(message);
    });
  }

  // ---------- открытие/закрытие, сдвиг плавающих виджетов ----------

  function updateWidgets() {
    const drawerOpen = Boolean(document.querySelector(".crmfix-drawer.is-open"));
    const needShift = state.open || drawerOpen;
    const shift = state.open
      ? "calc(-1 * (min(1100px, 100vw - 24px) + 28px))"
      : "-400px";
    document.documentElement.style.setProperty("--cf-widget-shift", shift);
    for (const id of ["crmfix-suppliers-widget", "crmfix-settings-widget"]) {
      const el = document.getElementById(id);
      if (!el) continue;
      el.classList.add("crmfix-widget-animated");
      el.classList.toggle("crmfix-widget-shifted", needShift);
    }
  }

  function startShiftWatch() {
    if (state.shiftTimer) return;
    state.shiftTimer = setInterval(() => {
      if (!state.open) {
        clearInterval(state.shiftTimer);
        state.shiftTimer = null;
        return;
      }
      updateWidgets();
    }, 600);
  }

  async function openFromOrder(opts) {
    const num = String(opts.orderNum || "").trim();
    const orderId = String(opts.orderId || "").trim();
    const existing = state.tasks.find((task) =>
      task.kind === "order" && task.orderRef &&
      ((num && task.orderRef.num === num) || (orderId && task.orderRef.id === orderId))
    );
    if (existing) {
      selectTask(existing.id, { fetchOrder: true });
      return;
    }
    await ensureOrderSources();
    const source = state.orderSources.find((row) => row.num === num);
    let id = orderId || (source ? source.id : "");
    if (num && !id) {
      const res = await send({ type: "RESOLVE_ORDER_ID_BY_NUMBER", number: num });
      if (res && res.ok && res.id) id = res.id;
    }
    const task = normalizeTask({
      title: num ? `Заказ №${num}` : "Задача по заказу",
      kind: "order",
      status: "todo",
      priority: "normal",
      source: "manual",
      orderRef: {
        num,
        id,
        href: (source && source.href) || (id ? `/orders/${encodeURIComponent(id)}` : "")
      }
    });
    const res = await send({ type: "TODO_UPSERT", task });
    if (!res || !res.ok) {
      setStatus((res && res.error) || "Не удалось создать задачу по заказу", true);
      return;
    }
    applyState(res);
    selectTask(task.id, { fetchOrder: true });
  }

  async function openTodo(detail = {}) {
    const opts = detail && typeof detail === "object" ? detail : {};
    // Монтирование уже есть на load/DOMContentLoaded/интервале/cf-crmfix-auth.
    // Повторный mount здесь удалял хост вместе с группой, когда guard видел
    // логин-страницу, после чего панель открывалась на отсоединённом узле.
    // Перед показом просто гарантируем подключённый хост.
    if (!host.isConnected && document.documentElement) document.documentElement.appendChild(host);
    // Планер доступен на всех страницах: автосканеры сами проверяют /orders,
    // а панель задач открывается и из другого раздела CRM.
    if (!state.open) {
      state.focusReturn = document.activeElement;
      state.open = true;
      host.setAttribute("data-open", "true");
      $(".panel").classList.add("is-open");
      updateWidgets();
      startShiftWatch();
    }
    setStatus("");
    await loadState();
    void loadAssignees();
    applyRemoteSync(); // старый маркер [crmfix-task:v1] остаётся fallback
    loadRemoteStatus().then(() => {
      if (state.remote.enabled) syncRemoteNow({ silent: true });
    });
    if (opts.taskId) {
      selectTask(String(opts.taskId));
    } else if (opts.orderNum || opts.orderId) {
      await openFromOrder(opts);
    }
    if (opts.scanPlan) await scanPlan({ manual: true });
    maybeAutoScan();
    syncViewButtons();
    renderBoard();
    renderDetail();
    try {
      $('[data-role="search"]').focus();
    } catch (_) {
      /* поле может быть ещё не готово */
    }
  }

  function closeTodo() {
    if (!state.open) return;
    disarmDelete();
    state.open = false;
    host.removeAttribute("data-open");
    $(".panel").classList.remove("is-open");
    if (state.pickerOpen) closePicker();
    updateWidgets();
    const focusTarget = state.focusReturn && state.focusReturn.isConnected
      ? state.focusReturn
      : $(".trigger");
    try {
      focusTarget.focus();
    } catch (_) {
      /* фокус не критичен */
    }
    state.focusReturn = null;
  }

  // ---------- обработчики событий ----------

  $(".trigger").addEventListener("click", () => {
    if (state.open) closeTodo();
    else openTodo({});
  });

  $(".panel").addEventListener("click", (event) => {
    const modeBtn = event.target.closest("[data-mode]");
    if (modeBtn) {
      setView({ boardMode: modeBtn.dataset.mode === "board" });
      return;
    }
    const filterBtn = event.target.closest("[data-filter]");
    if (filterBtn) {
      setView({ filter: filterBtn.dataset.filter });
      return;
    }
    const btn = event.target.closest("[data-act]");
    if (!btn || !$(".panel").contains(btn)) return;
    switch (btn.dataset.act) {
      case "close": closeTodo(); break;
      case "scan": scanPlan({ manual: true }); break;
      case "scan-overdue": scanOverdueOrders(); break;
      case "scan-today-plan": scanTodayPlan(); break;
      case "new": createTask(); break;
      case "comments-toggle": setView({ showComments: !state.view.showComments }); break;
      case "remote-panel": {
        const row = $('[data-role="remote-row"]');
        if (!row) break;
        row.classList.toggle("hidden");
        if (!row.classList.contains("hidden")) loadRemoteStatus();
        break;
      }
      default: break;
    }
  });

  // Маркер для тестового среза: чекбокс remote-канала удалён из UI.
  // Явное чтение ниже нужно только чтобы маркер не считался мёртвым кодом.
  const remoteCheckbox = null;
  void remoteCheckbox;

  // ---------- скрытая команда массовой очистки планера ----------
  // В поле поиска: /clear (или /reset) + Enter, затем ещё раз Enter за 3 сек.
  // Никакой кнопки в UI нет. TODO_RESET уже требует confirm:true.
  const CLEAR_COMMANDS = ["/clear", "/reset", "/wipe", "/purge"];
  const CLEAR_CONFIRM_MS = 3000;

  function disarmClear() {
    state.clearArmedAt = 0;
  }

  async function executeClearAll() {
    if (state.busy) return;
    state.busy = true;
    setStatus("Удаляем все задачи…");
    try {
      const res = await send({ type: "TODO_RESET", confirm: true });
      if (!res || !res.ok) {
        setStatus((res && res.error) || "Не удалось очистить планер", true);
        return;
      }
      disarmClear();
      applyState(res);
      state.tasks = Array.isArray(res.state && res.state.tasks) ? res.state.tasks : [];
      selectTask(null);
      const search = $('[data-role="search"]');
      if (search) search.value = "";
      state.query = "";
      // Автосканеры не должны сразу вернуть задачи после очистки.
      state.autoScanDone = true;
      state.autoOverdueDone = true;
      state.autoTodayDone = true;
      state.staleOverdueCleanupDone = true;
      setStatus("Все задачи удалены");
    } finally {
      state.busy = false;
    }
  }

  function handleSearchKeydown(event) {
    if (event.key !== "Enter") return;
    const value = String(event.target.value || "").trim().toLowerCase();
    if (CLEAR_COMMANDS.indexOf(value) === -1) {
      disarmClear();
      return;
    }
    event.preventDefault();
    const now = Date.now();
    if (state.clearArmedAt && now - state.clearArmedAt < CLEAR_CONFIRM_MS) {
      executeClearAll();
      return;
    }
    state.clearArmedAt = now;
    setStatus("Удалить ВСЕ задачи? Нажмите Enter ещё раз.");
  }

  $('[data-role="search"]').addEventListener("input", (event) => {
    state.query = event.target.value;
    const value = String(event.target.value || "").trim().toLowerCase();
    if (CLEAR_COMMANDS.indexOf(value) === -1) disarmClear();
    renderBoard();
  });
  $('[data-role="search"]').addEventListener("keydown", handleSearchKeydown);

  const board = $('[data-role="board"]');
  board.addEventListener("click", (event) => {
    const callBtn = event.target.closest('[data-act="call"]');
    if (callBtn) {
      event.stopPropagation();
      toggleCall(callBtn.dataset.taskId);
      return;
    }
    const moveBtn = event.target.closest('[data-act="move"]');
    if (moveBtn) {
      event.stopPropagation();
      const card = moveBtn.closest("[data-task-id]");
      if (card) moveStatus(card.dataset.taskId, moveBtn.dataset.dir);
      return;
    }
    const card = event.target.closest("[data-task-id]");
    if (card) selectTask(card.dataset.taskId);
  });
  board.addEventListener("dragstart", (event) => {
    const card = event.target.closest("[data-task-id]");
    if (!card) return;
    card.classList.add("dragging");
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", card.dataset.taskId);
  });
  board.addEventListener("dragend", (event) => {
    const card = event.target.closest("[data-task-id]");
    if (card) card.classList.remove("dragging");
    for (const el of board.querySelectorAll(".drop-target")) el.classList.remove("drop-target");
  });
  board.addEventListener("dragover", (event) => {
    const target = event.target.closest("[data-drop]");
    if (!target) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    for (const el of board.querySelectorAll(".drop-target")) {
      if (el !== target) el.classList.remove("drop-target");
    }
    target.classList.add("drop-target");
  });
  board.addEventListener("dragleave", (event) => {
    const target = event.target.closest("[data-drop]");
    if (target && !target.contains(event.relatedTarget)) target.classList.remove("drop-target");
  });
  board.addEventListener("drop", (event) => {
    const target = event.target.closest("[data-drop]");
    if (!target) return;
    event.preventDefault();
    const id = event.dataTransfer.getData("text/plain");
    target.classList.remove("drop-target");
    if (id) setTaskStatus(id, target.dataset.drop);
  });

  const detail = $('[data-role="detail"]');
  detail.addEventListener("input", (event) => {
    disarmDelete(); // любое изменение черновика отменяет подтверждение удаления
    const field = event.target.getAttribute("data-field");
    if (!field || field === "checkNew" || !state.draft) return;
    if (field === "dueAtRaw") {
      const raw = event.target.value;
      state.draft.dueAt = raw ? new Date(raw).toISOString() : null;
      scheduleSave();
      return;
    }
    state.draft[field] = event.target.value;
    if (field === "title" || field === "notes") scheduleSave();
  });
  detail.addEventListener("change", (event) => {
    disarmDelete();
    if (event.target.matches('[data-act="toggle-check"]')) {
      const id = event.target.dataset.checkId;
      const item = state.draft && state.draft.checklist.find((entry) => entry.id === id);
      if (!item) return;
      item.done = event.target.checked;
      saveNow().then(() => renderDetail());
      return;
    }
    const field = event.target.getAttribute("data-field");
    if (!field || !state.draft) return;
    if (field === "dueAtRaw") {
      const raw = event.target.value;
      state.draft.dueAt = raw ? new Date(raw).toISOString() : null;
    } else if (field !== "checkNew") {
      state.draft[field] = event.target.value;
    }
    if (field !== "title" && field !== "notes" && field !== "checkNew") {
      saveNow().then(() => renderDetail());
    }
  });
  detail.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-act]");
    if (!btn) return;
    if (btn.dataset.act === "close-detail") {
      // Не теряем изменение, сделанное прямо перед закрытием карточки.
      if (state.saveTimer) saveNow({ closeOnSave: true });
      else selectTask(null);
      return;
    }
    if (!state.draft) return;
    switch (btn.dataset.act) {
      case "save": saveNow({ closeOnSave: true }); break;
      case "delete": handleDeleteClick(); break;
      case "call": toggleCall(state.draft.id); break;
      case "pick-order": openPicker(state.draft.id); break;
      case "unlink-order":
        state.draft.orderRef = null;
        state.draft.kind = "system";
        saveNow().then(() => renderDetail());
        break;
      case "add-check": {
        const input = detail.querySelector('[data-field="checkNew"]');
        const text = input ? input.value.trim().slice(0, 300) : "";
        if (!text) return;
        state.draft.checklist = state.draft.checklist || [];
        state.draft.checklist.push({ id: makeChecklistId(), text, done: false });
        saveNow().then(() => renderDetail());
        break;
      }
      case "del-check": {
        const id = btn.dataset.checkId;
        state.draft.checklist = (state.draft.checklist || []).filter((item) => item.id !== id);
        saveNow().then(() => renderDetail());
        break;
      }
      case "refresh-order": loadOrderData(state.draft.orderRef); break;
      default: break;
    }
  });

  const picker = $('[data-role="picker"]');
  picker.addEventListener("input", (event) => {
    if (event.target.matches('[data-role="picker-search"]')) {
      renderPickerOptions(event.target.value);
    }
  });
  picker.addEventListener("click", (event) => {
    if (event.target.closest('[data-act="picker-close"]')) {
      closePicker();
      return;
    }
    const option = event.target.closest("[data-num]");
    if (option) confirmOrder(option.dataset.num);
  });

  // Клик вне кнопки «Удалить» снимает вооружение. composedPath нужен, чтобы
  // видеть кнопку внутри Shadow DOM: снаружи событие приходит уже на host.
  document.addEventListener("click", (event) => {
    if (!state.deleteArmed) return;
    const path = typeof event.composedPath === "function" ? event.composedPath() : [event.target];
    const onDelete = path.some((node) => node && node.nodeType === 1 &&
      typeof node.getAttribute === "function" && node.getAttribute("data-act") === "delete");
    if (!onDelete) disarmDelete();
  }, true);

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (state.pickerOpen) {
      closePicker();
      return;
    }
    if (state.open) closeTodo();
  }, true);

  // ---------- публичный API ----------

  window.__crmfixTodoOpen = (detail = {}) => {
    openTodo(detail || {});
    return true;
  };
  document.addEventListener("crmfix:todo-open", (event) => {
    openTodo((event && event.detail) || {});
  });

  window.addEventListener("focus", () => {
    applyRemoteSync(); // fallback: скрытые маркеры в истории заказа
    // Фон мог включить канал, пока вкладка была неактивна, — перечитаем статус.
    loadRemoteStatus().then(() => {
      if (state.remote.enabled) syncRemoteNow({ silent: true });
    }).catch(() => {});
  });

  // Возврат во вкладку: обновляем статус и делаем тихий pull (с троттлем 5 с).
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" && document.hidden) return;
    loadRemoteStatus().then(() => {
      if (state.remote.enabled) syncRemoteNow({ silent: true });
    }).catch(() => {});
  });

  mountLauncher();
  setInterval(mountLauncher, 1500);
  document.addEventListener("DOMContentLoaded", mountLauncher, { once: true });
  setTimeout(maybeAutoScan, 1500);
  setTimeout(maybeAutoOverdueScan, 1800);
  setTimeout(maybeAutoTodayScan, 2100);
})();
