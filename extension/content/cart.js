// Страница «Заказы» CrmFix: поиск запчастей по всем поставщикам, корзина и инъекция цен.
(() => {
  // Лаунчер и guard входа живут в shared/ui/launcher.js и загружаются
  // manifest.json раньше этого скрипта. Без них виджет не монтируем.
  // Сам вход проверяется в момент mount: на старте SPA флаг может быть ещё
  // не выставлен, и ранний return навсегда спрятал бы кнопки.
  if (!window.__cfLauncher) return;
  // --- Режимы отображения результатов поиска --------------------------------
  // Чистые хелперы объявлены ДО guard'а монтирования: их можно вызвать в Node
  // без DOM (достаточно window с __crmfixCartMounted = true). Никакого DOM,
  // chrome API и сообщений — только нормализация значения и имя класса.
  const VIEW_MODES = ["list", "compact", "cards", "gallery"];
  const DEFAULT_VIEW_MODE = "list";
  function normalizeViewMode(value) {
    return VIEW_MODES.indexOf(value) !== -1 ? value : DEFAULT_VIEW_MODE;
  }
  function viewModeClass(mode) {
    return "view-" + normalizeViewMode(mode);
  }
  window.__cfCartViewModes = {
    VIEW_MODES: VIEW_MODES.slice(),
    DEFAULT_VIEW_MODE,
    normalizeViewMode,
    viewModeClass
  };

  // --- Безопасная ссылка на карточку товара поставщика ----------------------
  // Чистый хелпер объявлен ДО guard'а монтирования: тесты вызывают его в vm без
  // DOM. Разрешены только http/https; относительный адрес приводится к абсолютному
  // только через origin самого предложения. Без запросов — лишь разбор строки.
  function safeOfferUrl(value, origin) {
    const raw = typeof value === "string" ? value.trim() : "";
    if (!raw) return "";
    // Голый текст без схемы или признака пути — не адрес, даже при наличии origin.
    if (!/^https?:/i.test(raw) && !/^\/|^\.\.?\/|^[?#]/.test(raw)) return "";
    let base = null;
    try {
      const rawBase = typeof origin === "string" ? origin.trim() : "";
      if (rawBase) {
        const candidate = new URL(rawBase);
        if (candidate.protocol === "http:" || candidate.protocol === "https:") base = candidate;
      }
    } catch (_) {
      // Невалидный origin не должен ломать абсолютную ссылку.
    }
    try {
      const url = base ? new URL(raw, base) : new URL(raw);
      if (url.protocol !== "http:" && url.protocol !== "https:") return "";
      return url.href;
    } catch (_) {
      return "";
    }
  }
  window.__cfCartLinks = { safeOfferUrl };

  // Выбранный вид каталога запоминаем между перезагрузками страницы. Ключ
  // хранится в localStorage самой CRM (не в chrome.storage). В приватном режиме
  // или при запрете хранилища просто возвращаемся к виду по умолчанию.
  const VIEW_MODE_STORAGE_KEY = "cfmod-parts-view";
  function readStoredViewMode() {
    try {
      if (typeof localStorage === "undefined") return "";
      return localStorage.getItem(VIEW_MODE_STORAGE_KEY) || "";
    } catch (_) {
      return "";
    }
  }

  if (window.__crmfixCartMounted) return;
  window.__crmfixCartMounted = true;

  const state = {
    open: false,
    query: "",
    searching: false,
    parser: "",                // "" = все поставщики, иначе parser выбранного поставщика
    category: "",              // "" = все категории; фильтр по производной категории детали
    minPrice: "",
    maxPrice: "",
    onlyAvailable: false,
    sort: "",                  // "" | price-asc | price-desc | name
    // Свёрнутость секций сайдбара (true = свёрнута). По умолчанию только
    // «Категории»; значение для каждой секции отдаёт sectionState().
    sideSections: {},
    // Вид результатов поиска: list | compact | cards | gallery.
    // Сохраняется в localStorage страницы и восстанавливается после перезагрузки.
    viewMode: "list",
    warehouseFilter: null,     // { parser, id, name } | null
    offers: [],
    suppliers: [],             // { parser, label, origin, error }
    warehouses: [],            // { parser, label, origin, warehouses[], selectedId, currentId }
    warehousesLoading: false,
    warehouseBusy: new Set(),
    warehouseMessage: new Map(), // key → { text, ok } — результат смены склада
    searchMessage: "",
    searchError: "",
    cartParts: null,           // { parser, label, origin, items[], error }[]
    cartLoading: false,
    cartRefreshing: false,
    cartError: "",
    cartBadge: 0,
    cartOpen: false,           // выпадающий список корзины в шапке
    cartUpdatedAt: 0,
    cartPollTimer: null,
    // Добавленные предложения: индекс offer → количество в корзине поставщика.
    // Кнопка остаётся «В корзине», пока позиция есть в state (не по таймеру).
    addedOffers: new Map(),
    // Выбранное количество в строках поиска: индекс offer → число.
    offerQty: new Map(),
    adding: new Set(),
    // Optimistic-обновление количества: key → { oldQty, gen, timer }.
    qtyPending: new Map(),
    qtyTimers: new Map(),
    qtyGen: new Map(),
    focusReturn: null,
    bodyOverflow: "",
    priceModalObserver: null,
    modalSearchQuery: "",
    armed: null,
    armTimer: null,
    orderResult: null,
    lightbox: null,            // { src, title } — раскрытое фото поставщика
    leaveOrdersTimer: null,    // совместимость со старым состоянием
    // Коммерческое предложение: модель, выбранные услуги Apple или строки
    // Android-калькулятора и посчитанный пакет.
    kp: null
  };

  function $root() {
    let host = document.getElementById("crmfix-cart-widget");
    if (!host) {
      host = document.createElement("span");
      host.id = "crmfix-cart-widget";
      document.documentElement.appendChild(host);
    }
    return host.attachShadow({ mode: "open" });
  }

  const root = $root();

  root.innerHTML = `
    <style>
      :host {
        all: initial;
        display: none;
        font: var(--cf-font-size) / var(--cf-line-height) var(--cf-font);
        color: var(--cf-text);
      }
      :host(.launcher) { display: inline-flex; align-items: center; }
      /* Открытое окно вынесено в document.body: снимаем привязку к header. */
      :host([data-cart-open]) {
        display: block !important; position: fixed; inset: 0;
        width: 100vw; height: 100vh; z-index: 2147483647;
      }
      :host([hidden]) { display: none !important; }
      * { box-sizing: border-box; }
      .wrap { font: 15px / 1.55 var(--cf-font); color: var(--cf-black); }
      .hidden { display: none !important; }

      @keyframes crmfix-spin { to { transform: rotate(360deg); } }
      .spinner {
        display: inline-block; width: 13px; height: 13px; margin-right: 6px;
        border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%;
        animation: crmfix-spin .7s linear infinite; vertical-align: -2px; flex: 0 0 auto;
      }

      /* Лаунчер: геометрия нативных кнопок шапки (32px, 6px, 14px/400),
         сплошной синий акцент через отдельные cf-токены. */
      .trigger {
        position: relative;
        display: inline-flex; align-items: center; justify-content: center; gap: var(--cf-btn-gap);
        height: var(--cf-btn-height); padding: 0 var(--cf-btn-padding-x); white-space: nowrap;
        border: 1px solid var(--cf-launcher-border); border-radius: var(--cf-btn-radius); cursor: pointer;
        background: var(--cf-launcher-bg); color: var(--cf-launcher-text);
        font: var(--cf-btn-font-weight) var(--cf-btn-font-size) / 1.4 var(--cf-font);
        box-shadow: var(--cf-launcher-shadow);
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
      .trigger[data-state="loading"] { opacity: var(--cf-btn-loading-opacity); cursor: progress; }
      .trigger svg { width: var(--cf-btn-icon-size); height: var(--cf-btn-icon-size); display: block; flex: 0 0 auto; }
      .lbl { font-weight: var(--cf-btn-font-weight); }
      /* Счётчик как .ant-badge: компактная пилюля над правым краем кнопки. */
      .trigger .badge.cf-badge {
        position: absolute; top: var(--cf-launcher-badge-offset-y); right: var(--cf-launcher-badge-offset-x);
        min-width: var(--cf-launcher-badge-size); height: var(--cf-launcher-badge-size);
        padding: 0 var(--cf-launcher-badge-padding-x);
        border-radius: var(--cf-launcher-badge-radius);
        background: var(--cf-launcher-badge-bg); color: var(--cf-launcher-badge-text);
        font-size: var(--cf-launcher-badge-font-size);
        line-height: var(--cf-launcher-badge-size);
        box-shadow: 0 0 0 var(--cf-launcher-badge-ring-width) var(--cf-launcher-badge-ring);
      }
      .trigger[data-count="0"] .badge.cf-badge { display: none; }

      /* Полноэкранное окно «Запчасти» вместо маленького поповера. */
      .pop {
        position: fixed; inset: 0; width: 100vw; height: 100vh; max-width: none; max-height: none;
        z-index: 2147483001; display: flex; flex-direction: column; overflow: hidden;
        background: var(--cf-surface); border: 0; border-radius: 0;
      }
      /* Сбрасываем UA-стили [popover] (fit-content / margin:auto), чтобы top layer
         не сузил полноэкранную модалку. */
      .pop:popover-open { inset: 0; margin: 0; width: 100vw; height: 100vh; max-width: none; max-height: none; }
      /* UA-стили [popover] задают width/height: fit-content и margin:auto. Для
         фото это даёт окно по размеру картинки, прижатое к левому краю. Сбрасываем
         размеры и поля явно — центрирование выполняет grid на самом оверлее. */
      .photo-overlay[popover], .photo-overlay:popover-open {
        inset: 0; margin: 0; width: 100vw; height: 100vh;
        max-width: none; max-height: none;
      }
      .parts-layout { display: flex; flex-direction: row; flex-wrap: nowrap; flex: 1 1 auto; min-height: 0; }
      .parts-sidebar {
        width: 272px; flex: 0 0 272px; min-width: 0; padding: 16px; overflow-y: auto;
        background: var(--cf-white); border-right: 1px solid var(--cf-border-panel);
      }
      .parts-main { flex: 1 1 auto; width: 0; min-width: 0; display: flex; flex-direction: column; }
      .parts-view { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
      .parts-main .panel { flex: 0 0 auto; }
      .parts-main .body { flex: 1 1 auto; min-height: 0; overflow-y: auto; }
      .side-title {
        margin: 4px 0 9px; font-size: 12px; font-weight: 700; letter-spacing: .04em;
        text-transform: uppercase; color: var(--cf-muted-3);
      }
      .side-title:not(:first-child) { margin-top: 20px; }

      /* Компактные разворачиваемые секции сайдбара. По умолчанию свёрнуты
         только «Категории» — состояние приходит из sectionState(). Содержимое
         секций остаётся в DOM, поэтому выбранные фильтры не теряются. */
      .side-section { padding: 6px 0; border-top: 1px solid var(--cf-border-panel); }
      .side-section:first-of-type { border-top: 0; }
      .side-section-head.cf-btn {
        display: flex; align-items: center; justify-content: space-between;
        gap: var(--cf-space-2); width: 100%; min-height: 30px;
        padding: 4px 6px; margin: 0; border: 0; border-radius: var(--cf-radius-sm);
        background: transparent; color: var(--cf-text-3);
        font: inherit; font-size: 12px; font-weight: 700; letter-spacing: .04em;
        text-transform: uppercase; text-align: left;
      }
      .side-section-head .side-arrow {
        flex: 0 0 auto; color: var(--cf-arrow); font-size: 10px;
        transition: transform var(--cf-motion-fast);
      }
      .side-section.collapsed .side-arrow { transform: rotate(-90deg); }
      .side-section-body { padding: 2px 0 4px; }
      .side-section.collapsed .side-section-body { display: none; }
      .side-section .side-item { min-height: 30px; padding: 5px 8px; margin-bottom: 2px; }

      .side-item {
        display: flex; align-items: center; justify-content: space-between; gap: var(--cf-space-2);
        width: 100%; min-height: 36px; padding: 7px 10px; margin-bottom: 4px;
        border: 1px solid transparent; border-radius: var(--cf-radius); background: transparent;
        color: var(--cf-text-3); font: inherit; font-size: 13px; text-align: left; cursor: pointer;
      }
      .side-item:hover { background: var(--cf-row-hover); }
      .side-item.active { border-color: var(--cf-info-border); background: var(--cf-info-bg); color: var(--cf-primary-dark); font-weight: 600; }
      .side-item .cnt { color: var(--cf-muted-3); font-size: 12px; }
      .side-empty { color: var(--cf-arrow); font-size: 12px; padding: 4px 2px; }
      .filter-box {
        padding: 10px; border: 1px solid var(--cf-border-soft); border-radius: var(--cf-radius-lg); background: var(--cf-surface-2);
      }
      .filter-label { display: block; margin-bottom: 5px; color: var(--cf-label); font-size: 12px; }
      /* Две кнопки фильтра в одном контейнере: одинаковая геометрия и фиксированная
         колонка счётчика, чтобы «Только в наличии» не сдвигала текст. */
      .filter-actions { display: flex; flex-direction: column; gap: var(--cf-space-2); margin-top: var(--cf-space-2); }
      .filter-actions .side-item.cf-btn {
        display: flex; align-items: center; gap: var(--cf-space-2);
        min-height: var(--cf-btn-height); padding: var(--cf-space-1) 10px; margin: 0;
      }
      .filter-actions .side-item .cnt {
        flex: 0 0 28px; min-width: 28px; margin-left: auto; text-align: right;
      }
      .price-row { display: flex; align-items: center; gap: 6px; }
      .price-row span { color: var(--cf-arrow); font-size: 12px; }
      .price-input, .side-control, .side-warehouse-select {
        width: 100%; min-width: 0; height: 32px; padding: 0 8px; border: 1px solid var(--cf-input-border);
        border-radius: var(--cf-radius-sm); background: var(--cf-white); color: var(--cf-black); font: inherit; font-size: 12px;
        outline: none;
      }
      .price-input:focus, .side-control:focus, .side-warehouse-select:focus {
        border-color: var(--cf-primary); box-shadow: var(--cf-shadow-focus);
      }
      .side-control { margin-top: 7px; }
      .quick-price { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 7px; }
      .quick-chip {
        padding: 3px 8px; border: 1px solid var(--cf-input-border); border-radius: 12px; background: var(--cf-white);
        color: var(--cf-text-2); font: inherit; font-size: 11px; cursor: pointer;
      }
      .quick-chip:hover, .quick-chip.active { border-color: var(--cf-info-border); background: var(--cf-info-bg); color: var(--cf-primary-dark); }
      .side-warehouse-row { padding: 7px 0; border-bottom: 1px dashed var(--cf-border-panel); }
      .side-warehouse-row:last-child { border-bottom: 0; }
      .side-warehouse-name { justify-content: flex-start; padding: 0 0 4px; min-height: 0; }
      .side-warehouse-status { padding-top: 4px; font-size: 11px; color: var(--cf-muted); }
      .side-warehouse-status.err { color: var(--cf-err); }
      .qty-stepper { display: inline-flex; align-items: center; gap: 3px; }
      .qty-stepper button {
        width: 26px; height: 26px; padding: 0; border: 1px solid var(--cf-input-border); border-radius: var(--cf-radius-sm);
        background: var(--cf-white); color: var(--cf-text-3); font: inherit; font-size: 15px; line-height: 1; cursor: pointer;
      }
      .qty-stepper button:hover:not(:disabled) { border-color: var(--cf-primary); color: var(--cf-primary); }
      .qty-stepper button:disabled { opacity: .45; cursor: default; }
      .qty-stepper input {
        width: 44px; height: 26px; padding: 0 4px; text-align: center;
        border: 1px solid var(--cf-input-border); border-radius: var(--cf-radius-sm); font: inherit; font-size: 13px;
      }
      .qty-stepper input:focus { outline: none; border-color: var(--cf-primary); }
      .qty-pending { color: var(--cf-primary-dark); font-size: 11px; }
      /* Выбор количества прямо в результатах поиска. */
      .offer-qty { min-width: 0; display: flex; flex-direction: column; align-items: flex-end; gap: 3px; }
      .offer-qty-row { display: flex; align-items: center; justify-content: flex-end; gap: 4px; }
      .stock-note { max-width: 100%; overflow: hidden; text-overflow: ellipsis; font-size: 11px; color: var(--cf-muted-2); white-space: nowrap; }
      .stock-note.none { color: var(--cf-err); }
      .view-section-title {
        margin: 4px 0 12px; font-size: 15px; font-weight: 700; color: var(--cf-text);
        display: flex; align-items: center; gap: var(--cf-space-2);
      }
      .view-section-title::after { content: ""; flex: 1 1 auto; height: 1px; background: var(--cf-border-panel); }
      /* Средний экран: 4 колонки. Статус и цена — в одной колонке,
         счётчик и действие — в другой, чтобы они не перекрывались.
         Селектор .part-row.cf-card охватывает и поиск, и корзину
         (.part-row.cart.cf-card — его подмножество). */
      @media (max-width: 1180px) {
        .part-row.cf-card {
          grid-template-columns: 44px minmax(0, 1fr)
            clamp(88px, 9vw, 116px) clamp(112px, 12vw, 152px);
          gap: 6px 10px;
        }
        .part-row.cf-card > .photo-thumb { grid-column: 1; grid-row: 1 / span 2; }
        .part-row.cf-card > .part-info { grid-column: 2; grid-row: 1 / span 2; }
        .row-status { grid-column: 3; grid-row: 1; }
        .row-price { grid-column: 3; grid-row: 2; }
        .offer-qty { grid-column: 4; grid-row: 1; align-items: flex-end; }
        .row-action { grid-column: 4; grid-row: 2; justify-content: flex-end; }
      }
      @media (max-width: 900px) {
        .parts-layout { flex-direction: column; }
        .parts-sidebar {
          width: auto; flex: 0 0 auto; max-height: 200px; padding: 12px 14px;
          border-right: 0; border-bottom: 1px solid var(--cf-border-panel);
        }
        /* В вертикальной раскладке cross-axis — горизонталь: width: 0 не растягивается. */
        .parts-main { width: 100%; flex: 1 1 auto; }
        .side-title:not(:first-child) { margin-top: 12px; }
        .side-item { min-height: 32px; }
      }
      .head.cf-panel__head {
        position: relative; flex: 0 0 auto;
        padding: 14px 16px; border-bottom: 1px solid var(--cf-border-soft);
        background: linear-gradient(180deg, var(--cf-soft), var(--cf-white));
      }
      .head-title { font-weight: 700; font-size: 18px; letter-spacing: -.2px; }
      .head-sub { color: var(--cf-muted); font-size: 13px; font-weight: 400; margin-top: 2px; }
      .head-actions { display: flex; align-items: center; gap: 6px; }
      .icon-btn.cf-btn {
        width: 26px; height: 26px; display: grid; place-items: center; padding: 0;
        border: 1px solid var(--cf-border-icon); border-radius: var(--cf-radius-sm); background: var(--cf-white);
        color: var(--cf-muted-2); font-size: 14px;
      }
      .icon-btn:hover { border-color: var(--cf-primary); color: var(--cf-primary); }
      .icon-btn:disabled { opacity: .5; cursor: progress; }

      /* Корзина — отдельный выпадающий список в шапке. */
      .cart-toggle {
        display: inline-flex; align-items: center; gap: 7px; height: 32px; padding: 0 11px;
        border: 1px solid var(--cf-input-border); border-radius: var(--cf-radius); background: var(--cf-white); color: var(--cf-text-3);
        font: inherit; font-size: 13px; font-weight: 600; cursor: pointer;
      }
      .cart-toggle:hover, .cart-toggle[data-open="true"] {
        border-color: var(--cf-primary); color: var(--cf-primary-dark); background: var(--cf-primary-soft);
      }
      .cart-toggle .cart-count {
        min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px; background: var(--cf-primary);
        color: var(--cf-white); font-size: 11px; font-weight: 700; display: inline-grid; place-items: center;
      }
      .cart-toggle .caret { color: var(--cf-muted-3); font-size: 10px; transition: transform var(--cf-motion-fast); }
      .cart-toggle[data-open="true"] .caret { transform: rotate(180deg); }
      .cart-dropdown {
        position: absolute; top: calc(100% - 1px); right: 16px; z-index: 2;
        width: min(760px, calc(100vw - 24px)); max-height: min(72vh, 720px);
        display: flex; flex-direction: column; overflow: hidden;
        background: var(--cf-white); border: 1px solid var(--cf-scrollbar); border-radius: var(--cf-radius-xl);
        box-shadow: var(--cf-shadow-4);
      }
      .cart-dropdown-head {
        display: flex; align-items: center; justify-content: space-between; gap: 10px; flex: 0 0 auto;
        padding: 11px 14px; border-bottom: 1px solid var(--cf-border-soft); background: var(--cf-surface-2);
      }
      .cart-dropdown-title { font-weight: 700; font-size: 14px; color: var(--cf-text); }
      .cart-dropdown-meta { color: var(--cf-muted); font-size: 12px; margin-top: 2px; }
      .cart-dropdown-body { padding: 12px 14px 14px; overflow-y: auto; overscroll-behavior: contain; }
      .live-dot {
        display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: var(--cf-live);
        margin-right: 5px; vertical-align: 1px;
      }
      .live-dot.busy { background: var(--cf-live-busy); }

      .panel { padding: 14px 16px 0; border-bottom: 1px solid var(--cf-border-soft); flex: 0 0 auto; }
      .search-row { display: flex; gap: var(--cf-space-2); }
      .search-input {
        height: 38px; padding: 0 12px; border: 1px solid var(--cf-input-border); border-radius: var(--cf-radius);
        background: var(--cf-white); color: var(--cf-black); font: inherit; font-size: 14px; outline: none;
        transition: border-color var(--cf-motion-fast), box-shadow var(--cf-motion-fast);
      }
      .search-input { flex: 1 1 auto; min-width: 0; }
      .search-input:focus {
        border-color: var(--cf-primary); box-shadow: var(--cf-shadow-focus);
      }
      .btn-search.cf-btn {
        flex: 0 0 auto; height: 38px; padding: 0 18px; border-radius: var(--cf-radius);
        display: inline-flex; align-items: center; justify-content: center; font-size: 14px;
      }
      .btn-search:disabled { opacity: .7; cursor: progress; }
      .search-status { min-height: 20px; padding: 7px 2px 9px; font-size: 13px; color: var(--cf-muted); }
      .search-status.err { color: var(--cf-err); }
      .search-status.ok { color: var(--cf-ok); }

      .body { padding: 14px 16px 16px; flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
      .empty.cf-empty { color: var(--cf-muted); padding: 18px 4px; text-align: center; font-size: 14px; }
      .error { color: var(--cf-err); padding: 14px 4px; font-size: 14px; }
      .hint { color: var(--cf-muted); font-size: 13px; padding: 0 2px 12px; }
      .list-head {
        display: flex; align-items: center; justify-content: space-between; gap: 10px;
        margin: 2px 0 10px; font-size: 13px; color: var(--cf-label);
      }
      .list-head strong { color: var(--cf-text); }

      .supplier-summary { display: flex; flex-wrap: wrap; gap: 7px; padding: 0 2px 13px; }
      .chip.cf-chip { padding: 4px 10px; border: 0; border-radius: 12px; background: var(--cf-surface-4); color: var(--cf-text-2); font-size: 12px; }
      .chip.bad { background: var(--cf-err-bg); color: var(--cf-err); }
      .chip.good { background: var(--cf-ok-bg); color: var(--cf-ok); }
      .supplier-error { color: var(--cf-err); font-size: 13px; padding: 6px 2px; }

      /* Плоский список деталей: поиск и корзина используют одну сетку,
         чтобы счётчик, остаток, цена и действие стояли в одних и тех же колонках.
         Фиксированные ширины заменены clamp(): колонки сжимаются на узком
         окне и не растут без меры на широком. */
      .part-row.cf-card {
        display: grid;
        grid-template-columns: 44px minmax(0, 1fr)
          clamp(88px, 7vw, 104px) clamp(80px, 6vw, 96px)
          clamp(112px, 9vw, 128px) clamp(80px, 7vw, 100px);
        gap: 8px 10px; align-items: center; padding: 8px 12px; margin: 0 0 var(--cf-space-2);
        border: 1px solid var(--cf-border); border-radius: var(--cf-radius-lg); background: var(--cf-white);
      }
      .photo-thumb {
        width: 44px; height: 44px; padding: 0; border: 1px solid var(--cf-border-panel); border-radius: var(--cf-radius);
        background: var(--cf-surface-3); overflow: hidden; cursor: default; display: grid; place-items: center;
        color: var(--cf-border-strong); font-size: 18px; line-height: 1;
      }
      .photo-thumb[data-has-photo="true"] { cursor: zoom-in; }
      .photo-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
      .part-info { min-width: 0; }
      .part-name {
        min-width: 0; font-weight: 600; color: var(--cf-text); overflow: hidden;
        text-overflow: ellipsis; white-space: nowrap;
      }
      .part-meta { min-width: 0; overflow-wrap: anywhere; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-top: 3px; font-size: 12px; color: var(--cf-muted-2); }
      .part-supplier {
        padding: 1px 7px; border-radius: var(--cf-radius-sm); background: var(--cf-info-bg);
        color: var(--cf-primary-dark); font-weight: 600;
      }
      .warehouse-badge.cf-badge {
        height: auto; min-width: 0; padding: 1px 7px; border-radius: var(--cf-radius-sm);
        background: var(--cf-surface-4); color: var(--cf-text-2); font-size: 11px; box-shadow: none;
      }
      .row-status { min-width: 0; overflow-wrap: anywhere; font-size: 12px; color: var(--cf-muted); text-align: right; }
      .row-status.ok { color: var(--cf-ok); }
      .row-status.bad { color: var(--cf-err); }
      .row-price { min-width: 0; font-weight: 700; color: var(--cf-primary-dark); text-align: right; white-space: nowrap; }
      .row-action { min-width: 0; display: flex; justify-content: flex-end; align-items: center; gap: 4px; }
      .btn-add.cf-btn {
        height: 32px; padding: 0 11px; border-radius: 7px; border-color: var(--cf-primary);
        background: var(--cf-white); color: var(--cf-primary); font-size: 13px; white-space: nowrap;
        display: inline-flex; align-items: center; justify-content: center;
      }
      .btn-add:hover { background: var(--cf-primary-soft); }
      .btn-add.done { border-color: var(--cf-live); color: var(--cf-ok); background: var(--cf-ok-bg); }
      .btn-add:disabled { opacity: .6; cursor: progress; }

      /* Ссылка на карточку товара в магазине поставщика. Одна и та же кнопка
         живёт в part-meta всех четырёх видов сетки, поэтому сетку не трогаем. */
      .btn-store.cf-btn {
        height: 22px; min-height: 22px; padding: 0 7px;
        border: 1px solid var(--cf-border-strong); border-radius: var(--cf-radius-sm);
        background: var(--cf-surface-2); color: var(--cf-primary-dark);
        font-size: 11px; line-height: 1; white-space: nowrap; text-decoration: none;
        display: inline-flex; align-items: center; gap: 4px;
        vertical-align: middle;
      }
      .btn-store.cf-btn:hover { border-color: var(--cf-primary); background: var(--cf-primary-soft); }
      .btn-store:focus-visible {
        outline: var(--cf-btn-focus-width) solid var(--cf-btn-focus-border);
        outline-offset: 1px;
      }
      .btn-store svg { width: 12px; height: 12px; display: block; flex: 0 0 auto; }
      .item-remove {
        height: auto; background: none; border: 0; color: var(--cf-icon-muted); cursor: pointer; padding: 0;
        font: inherit; font-size: 13px; line-height: 1;
      }
      .item-remove:hover { background: none; color: var(--cf-err); }

      .checkout-bar {
        margin-top: 12px; padding: 12px 14px; border: 1px solid var(--cf-border);
        border-radius: var(--cf-radius-lg); background: var(--cf-white);
      }
      .checkout-title { font-size: 13px; color: var(--cf-text-2); margin-bottom: var(--cf-space-2); }
      .checkout-buttons { display: flex; flex-wrap: wrap; gap: var(--cf-space-2); }
      .btn-checkout.cf-btn {
        min-width: 138px; height: 38px; padding: 0 16px; border-radius: var(--cf-radius);
        display: inline-flex; align-items: center; justify-content: center; font-size: 14px;
      }
      .btn-checkout:active { transform: scale(.98); }
      .btn-checkout.confirm.cf-btn--danger { background: var(--cf-warn); border-color: var(--cf-warn); }
      .btn-checkout:disabled { opacity: .45; cursor: not-allowed; }
      .totals {
        margin-top: 11px; padding: 12px 14px; border-radius: var(--cf-radius-lg);
        background: var(--cf-surface-3); font-size: 13px; color: var(--cf-text-4);
      }
      .totals-row { display: flex; justify-content: space-between; padding: 3px 0; }
      .totals-row.grand { font-size: 15px; font-weight: 700; color: var(--cf-black); border-top: 1px solid var(--cf-scrollbar); margin-top: 5px; padding-top: var(--cf-space-2); }
      .order-result.cf-badge {
        height: auto; min-width: 0; margin-top: 10px; padding: 10px 12px; border-radius: var(--cf-radius);
        background: var(--cf-ok-bg); border: 1px solid var(--cf-ok-border); color: var(--cf-ok);
        font-size: 13px; font-weight: 400; box-shadow: none; display: block; white-space: normal;
      }
      .order-result.err.cf-badge--err { background: var(--cf-err-bg); border-color: var(--cf-err-border); color: var(--cf-err); }
      .foot-note { color: var(--cf-muted-2); font-size: 12px; padding: 10px 2px 0; text-align: center; }

      /* Раскрытое фото поставщика. */
      .photo-overlay {
        position: fixed; inset: 0; margin: 0; width: 100vw; height: 100vh;
        max-width: none; max-height: none;
        z-index: 2147483005; padding: 24px;
        background: var(--cf-overlay); display: grid; place-items: center; cursor: zoom-out;
      }
      .photo-dialog { position: relative; max-width: min(92vw, 1100px); max-height: 92vh; display: flex; flex-direction: column; align-items: center; gap: var(--cf-space-2); }
      .photo-large { max-width: 100%; max-height: 80vh; object-fit: contain; border-radius: var(--cf-radius-lg); background: var(--cf-white); cursor: default; }
      .photo-caption { color: var(--cf-white); font-size: 13px; text-align: center; }
      .photo-close.cf-btn {
        position: absolute; top: -12px; right: -12px; width: 32px; height: 32px;
        border: 1px solid var(--cf-white); border-radius: 50%; background: var(--cf-white); color: var(--cf-black);
        font-size: 16px;
      }
      .photo-close:hover { background: var(--cf-info-bg); color: var(--cf-primary-dark); }

      @media (max-width: 760px) {
        .head, .panel, .body { padding-left: 12px; padding-right: 12px; }
        .cart-dropdown { left: 12px; right: 12px; width: auto; max-height: 76vh; }
        .head-sub { display: none; }
        .part-row.cf-card {
          grid-template-columns: 44px minmax(0, 1fr); gap: 6px 8px; padding: 9px;
        }
        .part-row.cf-card > .photo-thumb { grid-column: 1; grid-row: 1; }
        .part-row.cf-card > .part-info { grid-column: 2; grid-row: 1; }
        .row-status { grid-column: 2; grid-row: 2; text-align: left; }
        .row-price { grid-column: 2; grid-row: 3; text-align: left; }
        .offer-qty { grid-column: 2; grid-row: 4; align-items: flex-start; }
        .offer-qty-row { justify-content: flex-start; }
        .row-action { grid-column: 1 / -1; grid-row: 5; justify-content: flex-start; }
        .photo-close { top: 0; right: 0; }
      }

      /* --- Виды сетки запчастей --------------------------------------------
         Все варианты привязаны к data-view на .search-view, поэтому камень,
         корзина и остальные панели не затрагиваются. Список (list) намеренно
         не имеет своих правил — его вёрстка остаётся прежней. */
      .results-toolbar {
        display: flex; align-items: center; justify-content: space-between;
        gap: var(--cf-space-3); min-width: 0; margin: 4px 0 12px;
      }
      .results-toolbar .view-section-title { margin: 0; min-width: 0; }
      .view-switch.cf-tabs { flex: 0 0 auto; gap: 2px; padding: 2px; }
      .view-switch .cf-tab {
        flex: 0 0 auto; min-width: 32px; display: inline-flex; align-items: center;
        justify-content: center; gap: 5px; padding: 5px 7px; line-height: 1;
      }
      .view-switch svg { width: 14px; height: 14px; display: block; flex: 0 0 auto; }
      .view-switch-label { white-space: nowrap; }
      .view-switch .cf-tab:focus-visible { outline: var(--cf-btn-focus-width) solid var(--cf-btn-focus-border); outline-offset: 1px; }

      /* Внутренний каталог «Запчасти» живёт в #crmfix-parts-view без таб-бара:
         второй вкладки больше нет, видимое имя панели — «Маркет». */

      /* Компакт: те же шесть колонок, но 28px миниатюра и плотные отступы. */
      .search-view[data-view="compact"] .part-row.cf-card {
        grid-template-columns: 28px minmax(0, 1fr)
          clamp(76px, 6vw, 92px) clamp(72px, 5vw, 88px)
          clamp(96px, 7vw, 112px) clamp(72px, 6vw, 88px);
        gap: 4px 7px; padding: 4px 8px; margin-bottom: 4px;
        border-radius: var(--cf-radius);
      }
      .search-view[data-view="compact"] .part-row.cf-card > * { min-width: 0; }
      .search-view[data-view="compact"] .photo-thumb { width: 28px; height: 28px; font-size: 13px; }
      .search-view[data-view="compact"] .part-name { font-size: 12px; }
      .search-view[data-view="compact"] .part-meta { gap: 4px; margin-top: 1px; font-size: 11px; }
      .search-view[data-view="compact"] .row-status,
      .search-view[data-view="compact"] .row-price { font-size: 11px; }
      .search-view[data-view="compact"] .row-price { overflow: hidden; text-overflow: ellipsis; }
      .search-view[data-view="compact"] .stock-note { font-size: 10px; }
      .search-view[data-view="compact"] .btn-add.cf-btn { height: 26px; padding: 0 8px; font-size: 12px; }
      .search-view[data-view="compact"] .qty-stepper button { width: 22px; height: 22px; font-size: 13px; }
      .search-view[data-view="compact"] .qty-stepper input { width: 36px; height: 22px; font-size: 12px; }
      @media (max-width: 1180px) {
        .search-view[data-view="compact"] .part-row.cf-card {
          grid-template-columns: 28px minmax(0, 1fr) clamp(84px, 9vw, 108px) clamp(104px, 11vw, 136px);
          gap: 4px 7px;
        }
        .search-view[data-view="compact"] .part-row.cf-card > .photo-thumb { grid-column: 1; grid-row: 1 / span 2; }
        .search-view[data-view="compact"] .part-row.cf-card > .part-info { grid-column: 2; grid-row: 1 / span 2; }
        .search-view[data-view="compact"] .row-status { grid-column: 3; grid-row: 1; }
        .search-view[data-view="compact"] .row-price { grid-column: 3; grid-row: 2; }
        .search-view[data-view="compact"] .offer-qty { grid-column: 4; grid-row: 1; align-items: flex-end; }
        .search-view[data-view="compact"] .row-action { grid-column: 4; grid-row: 2; justify-content: flex-end; }
      }
      @media (max-width: 760px) {
        .search-view[data-view="compact"] .part-row.cf-card {
          grid-template-columns: 28px minmax(0, 1fr); gap: 3px 6px; padding: 5px;
        }
        .search-view[data-view="compact"] .part-row.cf-card > .photo-thumb { grid-column: 1; grid-row: 1; }
        .search-view[data-view="compact"] .part-row.cf-card > .part-info { grid-column: 2; grid-row: 1; }
        .search-view[data-view="compact"] .row-status { grid-column: 2; grid-row: 2; text-align: left; }
        .search-view[data-view="compact"] .row-price { grid-column: 2; grid-row: 3; text-align: left; }
        .search-view[data-view="compact"] .offer-qty { grid-column: 2; grid-row: 4; align-items: flex-start; }
        .search-view[data-view="compact"] .offer-qty-row { justify-content: flex-start; }
        .search-view[data-view="compact"] .row-action { grid-column: 1 / -1; grid-row: 5; justify-content: flex-start; }
      }

      /* Карточки: фото сверху, статус бейджем, цена/поставщик и подвал с qty. */
      .search-view[data-view="cards"] .parts-list {
        display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
        gap: var(--cf-space-2); align-items: stretch;
      }
      .search-view[data-view="cards"] .part-card.cf-card {
        display: flex; flex-direction: column; min-width: 0; max-width: 100%;
        gap: 6px; margin: 0; padding: var(--cf-space-2);
      }
      .search-view[data-view="cards"] .card-photo,
      .search-view[data-view="gallery"] .gallery-photo {
        position: relative; width: 100%; min-width: 0; overflow: hidden;
        border-radius: var(--cf-radius); background: var(--cf-surface-3);
      }
      .search-view[data-view="cards"] .card-photo { height: 120px; }
      .search-view[data-view="cards"] .card-photo .photo-thumb,
      .search-view[data-view="gallery"] .gallery-photo .photo-thumb {
        width: 100%; height: 100%; border: 0; border-radius: 0; background: transparent;
      }
      .search-view[data-view="cards"] .part-name,
      .search-view[data-view="gallery"] .part-name {
        display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2;
        white-space: normal; overflow: hidden; font-size: 13px;
      }
      .search-view[data-view="cards"] .part-info,
      .search-view[data-view="gallery"] .gallery-body { min-width: 0; }
      .search-view[data-view="cards"] .card-meta,
      .search-view[data-view="gallery"] .gallery-meta {
        display: flex; align-items: center; justify-content: space-between;
        gap: 6px; min-width: 0;
      }
      .search-view[data-view="cards"] .card-footer,
      .search-view[data-view="gallery"] .gallery-footer {
        display: flex; align-items: center; justify-content: space-between;
        gap: 6px; min-width: 0; margin-top: auto;
      }
      .search-view[data-view="cards"] .row-status.cf-badge,
      .search-view[data-view="gallery"] .row-status.cf-badge {
        height: auto; min-width: 0; padding: 1px 7px; border-radius: var(--cf-radius-sm);
        font-size: 11px; font-weight: 600; box-shadow: none; white-space: nowrap;
        background: var(--cf-surface-4); color: var(--cf-text-2);
      }
      .search-view[data-view="cards"] .row-status.cf-badge.ok,
      .search-view[data-view="gallery"] .row-status.cf-badge.ok { background: var(--cf-ok-bg); color: var(--cf-ok); }
      .search-view[data-view="cards"] .row-status.cf-badge.bad,
      .search-view[data-view="gallery"] .row-status.cf-badge.bad { background: var(--cf-err-bg); color: var(--cf-err); }
      .search-view[data-view="cards"] .row-price,
      .search-view[data-view="gallery"] .row-price { font-size: 13px; }

      /* Галерея: крупное фото, компактный мето-оверлей и быстрая кнопка. */
      .search-view[data-view="gallery"] .parts-list {
        display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
        gap: var(--cf-space-2); align-items: stretch;
      }
      .search-view[data-view="gallery"] .part-gallery.cf-card {
        display: flex; flex-direction: column; min-width: 0; max-width: 100%;
        margin: 0; padding: 0; overflow: hidden; border-radius: var(--cf-radius-lg);
      }
      .search-view[data-view="gallery"] .gallery-photo { height: 156px; border-radius: 0; }
      .search-view[data-view="gallery"] .gallery-overlay {
        position: absolute; left: 0; right: 0; bottom: 0;
        display: flex; align-items: center; justify-content: space-between; gap: 6px;
        padding: 5px 7px; background: var(--cf-overlay); color: var(--cf-white);
        pointer-events: none;
      }
      .search-view[data-view="gallery"] .gallery-overlay .row-status.cf-badge { border: 0; }
      .search-view[data-view="gallery"] .gallery-overlay .row-price { color: var(--cf-white); }
      .search-view[data-view="gallery"] .gallery-body {
        display: flex; flex-direction: column; gap: 5px; padding: 8px;
      }
      .search-view[data-view="gallery"] .gallery-footer .btn-add.cf-btn {
        height: 28px; padding: 0 10px; font-size: 12px;
      }

      @media (max-width: 600px) {
        .results-toolbar { flex-wrap: wrap; gap: 6px; }
        .view-switch-label { display: none; }
        .view-switch .cf-tab { min-width: 34px; padding: 6px; }
        .search-view[data-view="cards"] .parts-list,
        .search-view[data-view="gallery"] .parts-list { grid-template-columns: 1fr; }
      }
      /* Коммерческое предложение: двухпанельный режим, источники слева, sticky-итог справа. */
      .kp-view { flex: 1 1 auto; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr) 360px; gap: 0; padding: 0; overflow: hidden; }
      .kp-view.hidden { display: none; }
      .kp-pane { min-height: 0; overflow-y: auto; padding: 14px 16px; }
      .kp-pane-sources { border-right: 1px solid var(--cf-border-soft); }
      .kp-pane-summary { background: var(--cf-soft); display: flex; flex-direction: column; }
      .kp-summary-top { position: sticky; top: 0; background: var(--cf-soft); padding-bottom: 8px; border-bottom: 1px solid var(--cf-border-soft); margin-bottom: 8px; }
      .kp-summary-top .kp-summary { margin-top: 0; }
      .kp-summary-top .kp-flags-panel { margin: 8px 0 0; }
      .kp-lines-compact { gap: 5px; }
      /* компактные списки */
      .kp-list { gap: 4px; margin: 4px 0 8px; }
      .kp-item { padding: 4px 7px; }
      .kp-line { padding: 6px; }
      .kp-section { margin: 8px 0; }
      .kp-section-title { margin: 6px 0 4px; }
      .kp-service-item { padding: 6px 8px; margin: 4px 0; }
      .kp-service-item { border: 1px solid var(--cf-border); border-radius: var(--cf-radius); padding: 8px 10px; margin: 6px 0; background: var(--cf-white); }
      .kp-service-item > summary { cursor: pointer; }
      .kp-service-summary { display: flex; justify-content: space-between; align-items: center; gap: 8px; font-weight: 600; font-size: 12.5px; }
      .kp-service-name { min-width: 0; overflow-wrap: anywhere; }
      .kp-item .kp-price { font-weight: 700; white-space: nowrap; }
      .kp-line-details { grid-column: 1 / -1; }
      .kp-line-details > summary { cursor: pointer; color: var(--cf-primary); font-size: 11px; padding: 3px 0; }
      .kp-part-list { display: flex; flex-direction: column; gap: 4px; padding: 6px 0 2px; }
      .kp-part-detail { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; font-size: 11.5px; padding: 5px 8px; border: 1px solid var(--cf-border-soft); border-radius: 6px; background: var(--cf-soft); }
      .kp-part-name { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
      .kp-part-price { font-weight: 700; white-space: nowrap; }
      .kp-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
      .kp-title { margin: 0 0 4px; font-size: 15px; font-weight: 700; }
      .kp-sub { margin: 0 0 12px; color: var(--cf-muted); font-size: 12px; }
      .kp-steps { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 12px; font-size: 11px; color: var(--cf-muted); }
      .kp-steps .kp-step { padding: 2px 8px; border-radius: 999px; border: 1px solid var(--cf-border); background: var(--cf-white); }
      .kp-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
      .kp-row .cf-input { flex: 1 1 220px; min-width: 160px; }
      .kp-model { margin: 8px 0 12px; font-weight: 600; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
      .kp-platform { margin-left: 6px; color: var(--cf-muted); font-weight: 400; font-size: 12px; }
      .kp-model-chip { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px; border: 1px solid var(--cf-primary); background: var(--cf-primary-soft); font-weight: 600; }
      .kp-error { color: var(--cf-err); font-size: 12px; margin: 0 0 10px; }
      .kp-section { margin: 12px 0; }
      .kp-section-title { font-size: 12.5px; font-weight: 700; margin: 10px 0 6px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .kp-count { color: var(--cf-muted); font-weight: 400; font-size: 11px; white-space: nowrap; }
      .kp-source-toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 8px 0; }
      .kp-source-toolbar .kp-filter { flex: 1 1 160px; min-width: 120px; }
      .kp-toolbar-actions { display: inline-flex; gap: 6px; align-items: center; }
      .kp-list { display: flex; flex-direction: column; gap: 6px; margin: 8px 0 12px; }
      .kp-item { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; padding: 7px 9px; border: 1px solid var(--cf-border); border-radius: var(--cf-radius); background: var(--cf-white); }
      .kp-item .name { flex: 1 1 auto; min-width: 0; font-size: 12.5px; }
      .kp-item .price { font-weight: 700; white-space: nowrap; }
      .kp-item .cap { color: var(--cf-muted); font-size: 11px; white-space: nowrap; }
      .kp-item.kp-item-check { cursor: pointer; }
      .kp-item.is-selected { border-color: var(--cf-primary); background: var(--cf-primary-soft); }
      .kp-meta { display: block; color: var(--cf-muted); font-size: 11px; white-space: normal; }
      .kp-meta.kp-hint { font-style: italic; }
      .kp-lines { display: flex; flex-direction: column; gap: 8px; margin: 8px 0 12px; }
      .kp-line { display: grid; grid-template-columns: minmax(0, 1fr) auto auto auto; gap: 6px; align-items: center; padding: 8px; border: 1px solid var(--cf-border); border-radius: var(--cf-radius); background: var(--cf-white); }
      .kp-line .name { min-width: 0; overflow-wrap: anywhere; }
      .kp-line .cap { color: var(--cf-muted); font-size: 11px; white-space: nowrap; }
      .kp-line .sum { font-weight: 700; white-space: nowrap; }
      .kp-line .kp-acts { display: flex; gap: 4px; align-items: center; flex-wrap: wrap; }
      .kp-service-parts { border-left: 2px solid var(--cf-primary-soft); padding-left: 10px; margin: 6px 0; }
      .kp-flags { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 10px; font-size: 12px; margin-top: 4px; }
      .kp-flags-panel { flex-direction: column; align-items: flex-start; gap: 8px; margin: 10px 0; padding: 10px 12px; border: 1px solid var(--cf-border); border-radius: var(--cf-radius); background: var(--cf-white); }
      .kp-flags-panel .kp-section-title { margin: 0 0 2px; }
      .kp-flags label { display: inline-flex; gap: 5px; align-items: center; }
      .kp-summary { margin-top: 12px; padding: 10px 12px; border: 1px solid var(--cf-border); border-radius: var(--cf-radius); background: var(--cf-white); font-size: 12.5px; }
      .kp-summary .total { font-size: 18px; font-weight: 800; }
      .kp-summary .warn { color: var(--cf-err); font-weight: 600; }
      .kp-summary .ok { color: var(--cf-ok); font-weight: 600; }
      .kp-summary .kp-breakdown { display: flex; justify-content: space-between; gap: 8px; padding: 2px 0; }
      .kp-summary .kp-breakdown .muted { color: var(--cf-muted); }
      .kp-summary .kp-divider { border-top: 1px solid var(--cf-border-soft); margin: 6px 0; }
      .kp-empty { padding: 14px; text-align: center; color: var(--cf-muted); font-size: 12.5px; border: 1px dashed var(--cf-border); border-radius: var(--cf-radius); background: var(--cf-white); }
      .kp-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
      .kp-actions .kp-spacer { flex: 1 1 auto; }
      .kp-badge { display: inline-block; min-width: 16px; padding: 0 5px; margin-left: 4px; border-radius: 999px; background: var(--cf-primary); color: var(--cf-white); font-size: 10px; line-height: 16px; text-align: center; }
      .kp-badge[hidden] { display: none; }
      @media (max-width: 600px) {
        .kp-view { grid-template-columns: 1fr; overflow-y: auto; }
        .kp-pane { overflow: visible; }
        .kp-pane-sources { border-right: 0; border-bottom: 1px solid var(--cf-border-soft); }
        .kp-pane-summary { position: sticky; bottom: 0; order: 2; border-top: 1px solid var(--cf-border-soft); }
      }
      /* адаптивный список услуг/позиций КП */
      @media (max-width: 480px) {
        .kp-line { grid-template-columns: minmax(0, 1fr); }
        .kp-line .cap, .kp-line .sum { white-space: normal; }
        .kp-line .kp-acts { justify-content: flex-end; }
        .kp-view { padding: 0; }
      }
      @media (prefers-reduced-motion: reduce) {
        .trigger, .cart-toggle, .cart-toggle .caret, .qty-stepper button, .btn-checkout { transition: none !important; }
        .spinner { animation-duration: 0s; }
      }
    </style>

    <div class="wrap">
      <button class="trigger cf-btn cf-btn--ghost" data-act="toggle" data-state="idle" data-open="false" data-count="0"
              aria-haspopup="dialog" aria-expanded="false" aria-controls="crmfix-parts-view"
              title="Маркет: поиск у всех поставщиков">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
             stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M3 7.5 12 3l9 4.5v9L12 21l-9-4.5v-9Z"></path>
          <path d="M3 7.5 12 12l9-4.5M12 12v9"></path>
        </svg>
        <span class="lbl">Маркет</span><span class="badge cf-badge">0</span>
      </button>
      <div class="pop hidden" popover="manual" role="dialog" aria-modal="true" aria-label="Маркет">
        <div class="head cf-panel__head">
          <div>
            <div class="head-title">Маркет</div>
            <div class="head-sub">Поиск, фильтры и склады всех поставщиков</div>
          </div>
          <div class="head-actions">
            <button class="cart-toggle cf-btn cf-btn--ghost" type="button" data-act="cart-toggle" aria-expanded="false"
                    aria-controls="crmfix-cart-dropdown" title="Открыть корзину">
              <span>Корзина</span><span class="cart-count">0</span><span class="caret">▾</span>
            </button>
            <button class="cf-btn cf-btn--ghost kp-toggle" type="button" data-act="kp-toggle" title="Коммерческое предложение" aria-expanded="false" aria-controls="crmfix-kp-view">КП<span class="kp-badge" data-role="kp-badge" hidden>0</span></button>
            <button class="icon-btn cf-btn cf-btn--ghost" data-act="refresh" title="Обновить результаты и корзину">↻</button>
            <button class="icon-btn cf-btn cf-btn--ghost" data-act="close" title="Закрыть">✕</button>
          </div>
          <div class="cart-dropdown hidden" id="crmfix-cart-dropdown" role="region" aria-label="Корзина">
            <div class="cart-dropdown-head">
              <div>
                <div class="cart-dropdown-title">Корзина</div>
                <div class="cart-dropdown-meta"><span class="live-dot"></span><span class="cart-updated">живое обновление</span></div>
              </div>
              <button class="icon-btn cf-btn cf-btn--ghost" type="button" data-act="cart-close" title="Свернуть корзину">✕</button>
            </div>
            <div class="cart-dropdown-body"><div class="cart-view"></div></div>
          </div>
        </div>
        <div class="parts-layout">
          <aside class="parts-sidebar">
            <div class="side-title">Фильтры</div>
            <div class="filter-box">
              <label class="filter-label" for="crmfix-min-price">Цена, ₽ (от — до)</label>
              <div class="price-row">
                <input id="crmfix-min-price" class="price-input cf-input min-price" type="number" min="0" step="1" placeholder="от 0" />
                <span>—</span>
                <input class="price-input cf-input max-price" type="number" min="0" step="1" placeholder="до ∞" aria-label="Максимальная цена" />
              </div>
              <div class="quick-price">
                <button class="quick-chip cf-chip" type="button" data-act="price-max" data-max="500">до 500 ₽</button>
                <button class="quick-chip cf-chip" type="button" data-act="price-max" data-max="1000">до 1000 ₽</button>
                <button class="quick-chip cf-chip" type="button" data-act="price-max" data-max="3000">до 3000 ₽</button>
                <button class="quick-chip cf-chip" type="button" data-act="price-clear">любая цена</button>
              </div>
              <select class="side-control cf-select sort-select" aria-label="Сортировка">
                <option value="">Сортировка: как есть</option>
                <option value="price-asc">Сначала дешёвые</option>
                <option value="price-desc">Сначала дорогие</option>
                <option value="name">По названию</option>
              </select>
              <select class="side-control cf-select warehouse-filter" aria-label="Фильтр по складу">
                <option value="">Все склады</option>
              </select>
              <div class="filter-actions">
                <button class="side-item cf-btn cf-btn--ghost available-filter" type="button" data-act="available">
                  <span>Только в наличии</span><span class="cnt">нет</span>
                </button>
                <button class="side-item cf-btn cf-btn--ghost" type="button" data-act="reset-filters">
                  <span>Сбросить фильтры</span><span class="cnt" aria-hidden="true"></span>
                </button>
              </div>
            </div>
            <section class="side-section" data-section="categories">
              <button class="side-section-head cf-btn cf-btn--ghost" type="button" data-act="side-section" data-section="categories"
                      aria-expanded="false" aria-controls="crmfix-side-categories">
                <span>Категории</span><span class="side-arrow" aria-hidden="true">▾</span>
              </button>
              <div class="side-section-body" id="crmfix-side-categories">
                <div class="category-list"><div class="side-empty">После поиска появятся категории деталей</div></div>
              </div>
            </section>
            <section class="side-section" data-section="suppliers">
              <button class="side-section-head cf-btn cf-btn--ghost" type="button" data-act="side-section" data-section="suppliers"
                      aria-expanded="true" aria-controls="crmfix-side-suppliers">
                <span>Поставщики</span><span class="side-arrow" aria-hidden="true">▾</span>
              </button>
              <div class="side-section-body" id="crmfix-side-suppliers">
                <div class="side-suppliers"><div class="side-empty">Нет данных</div></div>
              </div>
            </section>
            <section class="side-section" data-section="warehouses">
              <button class="side-section-head cf-btn cf-btn--ghost" type="button" data-act="side-section" data-section="warehouses"
                      aria-expanded="true" aria-controls="crmfix-side-warehouses">
                <span>Склады</span><span class="side-arrow" aria-hidden="true">▾</span>
              </button>
              <div class="side-section-body" id="crmfix-side-warehouses">
                <div class="side-warehouses"><div class="side-empty">Склады появятся после загрузки</div></div>
              </div>
            </section>
            <div class="side-title">Настройки</div>
            <button class="side-item cf-btn cf-btn--ghost" type="button" data-act="open-settings"><span>Настройки плагина</span><span class="cnt">↗</span></button>
          </aside>
          <div class="parts-main">
            <!-- Внутренний каталог «Запчасти»: видимое имя панели — «Маркет»,
                 отдельный таб-бар удалён (второй вкладки больше нет). -->
            <div class="parts-view" id="crmfix-parts-view" role="region" aria-label="Запчасти">
            <div class="panel">
              <div class="search-row">
                <input class="search-input cf-input" type="search" aria-label="Название или артикул запчасти"
                       placeholder="Название или артикул запчасти" />
                <button class="btn-search cf-btn cf-btn--primary" data-act="search">Найти</button>
              </div>
              <div class="search-status" role="status" aria-live="polite"></div>
            </div>
            <div class="body">
              <div class="results-toolbar">
                <div class="view-section-title">Результаты поиска</div>
                <div class="view-switch cf-tabs" role="group" aria-label="Вид отображения запчастей">
                  <button class="cf-tab is-active" type="button" data-act="view-mode" data-view-mode="list"
                          aria-pressed="true" title="Список" aria-label="Список">
                    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"
                         stroke-linecap="round" aria-hidden="true">
                      <path d="M2 4h12M2 8h12M2 12h12"></path>
                    </svg><span class="view-switch-label">Список</span>
                  </button>
                  <button class="cf-tab" type="button" data-act="view-mode" data-view-mode="compact"
                          aria-pressed="false" title="Компакт" aria-label="Компакт">
                    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"
                         stroke-linecap="round" aria-hidden="true">
                      <path d="M2 3h12M2 6h12M2 9h12M2 12h12M2 15h12"></path>
                    </svg><span class="view-switch-label">Компакт</span>
                  </button>
                  <button class="cf-tab" type="button" data-act="view-mode" data-view-mode="cards"
                          aria-pressed="false" title="Карточки" aria-label="Карточки">
                    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"
                         stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <rect x="2" y="2" width="5" height="12" rx="1"></rect>
                      <rect x="9" y="2" width="5" height="12" rx="1"></rect>
                    </svg><span class="view-switch-label">Карточки</span>
                  </button>
                  <button class="cf-tab" type="button" data-act="view-mode" data-view-mode="gallery"
                          aria-pressed="false" title="Галерея" aria-label="Галерея">
                    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"
                         stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <rect x="2" y="2" width="5" height="5" rx="1"></rect>
                      <rect x="9" y="2" width="5" height="5" rx="1"></rect>
                      <rect x="2" y="9" width="5" height="5" rx="1"></rect>
                      <rect x="9" y="9" width="5" height="5" rx="1"></rect>
                    </svg><span class="view-switch-label">Галерея</span>
                  </button>
                </div>
              </div>
              <div class="search-view" data-view="list"></div>
            </div>
            </div>
            <div class="kp-view hidden" id="crmfix-kp-view" data-role="kp" role="region" aria-label="Коммерческое предложение"></div>
          </div>
        </div>
      </div>

      <div class="photo-overlay hidden" popover="manual" role="dialog" aria-label="Фото запчасти">
        <div class="photo-dialog">
          <button class="photo-close cf-btn cf-btn--ghost" type="button" data-act="photo-close" aria-label="Закрыть фото">✕</button>
          <img class="photo-large" alt="Фото запчасти" />
          <div class="photo-caption"></div>
        </div>
      </div>
    </div>
  `;

  // Единые токены/компоненты (framework-free) для всего Shadow DOM корзины.
  // __cfUi публикуется другим content-скриптом и может появиться позже монтирования;
  // injectUiStyles идемпотентен, поэтому повторяем попытку, пока стили не внедрены.
  function ensureUiStyles() {
    if (!window.__cfUi || typeof window.__cfUi.injectUiStyles !== "function") return false;
    window.__cfUi.injectUiStyles(root);
    return true;
  }
  if (!ensureUiStyles()) {
    setTimeout(ensureUiStyles, 0);
    setTimeout(ensureUiStyles, 300);
  }

  const $ = (sel) => root.querySelector(sel);
  const trigger = $(".trigger");
  const pop = $(".pop");
  const searchInput = $(".search-input");
  const searchView = $(".search-view");
  const cartView = $(".cart-view");
  const searchStatus = $(".search-status");
  const categoryList = $(".category-list");
  const sideSuppliers = $(".side-suppliers");
  const sideWarehouses = $(".side-warehouses");
  const minPriceInput = $(".min-price");
  const maxPriceInput = $(".max-price");
  const sortSelect = $(".sort-select");
  const warehouseFilterSelect = $(".warehouse-filter");
  const availableButton = $(".available-filter");
  const photoOverlay = $(".photo-overlay");
  const photoLarge = $(".photo-large");
  const photoCaption = $(".photo-caption");
  const cartToggle = $(".cart-toggle");
  const cartDropdown = $(".cart-dropdown");
  const cartUpdated = $(".cart-updated");
  const partsView = $("#crmfix-parts-view");
  const kpView = $("[data-role='kp']");

  // Единая точка синхронизации сегментированного переключателя и атрибута контейнера.
  // data-view — единственный источник для CSS-вариантов; is-active/aria-pressed
  // только отражают состояние, логика обработчиков от них не зависит.
  function syncViewMode() {
    const mode = normalizeViewMode(state.viewMode);
    state.viewMode = mode;
    searchView.dataset.view = mode;
    const buttons = root.querySelectorAll("[data-act='view-mode']");
    for (const button of buttons) {
      const active = button.dataset.viewMode === mode;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    }
  }
  // Восстанавливаем сохранённый вид до первой синхронизации переключателя.
  state.viewMode = normalizeViewMode(readStoredViewMode() || state.viewMode);
  syncViewMode();

  // --- Хелперы фильтров из shared/parts-filters.js --------------------------
  // Хелперы публикуются классическим скриптом до cart.js. Если скрипт ещё не
  // загружен (или запущен тестовый стенд), локальный fallback повторяет
  // прежнее поведение — панель не зависит от момента загрузки модуля.
  function withPartsFilters(name, args, fallback) {
    const api = typeof window !== "undefined" ? window.__cfPartsFilters : null;
    if (api && typeof api[name] === "function") {
      try {
        const result = api[name].apply(api, args);
        if (result !== undefined && result !== null) return result;
      } catch (_) {
        // Некорректный ответ хелпера не должен ломать интерфейс.
      }
    }
    return fallback();
  }

  // --- Сворачиваемые секции сайдбара ---------------------------------------
  // Только «Категории» свёрнуты по умолчанию. Содержимое секций остаётся в DOM,
  // поэтому сворачивание не сбрасывает уже выбранные фильтры.
  const SIDE_SECTION_IDS = ["categories", "suppliers", "warehouses"];
  function isSectionCollapsed(id) {
    const stored = state.sideSections[id];
    const fallback = () => ({
      collapsed: typeof stored === "boolean" ? stored : id === "categories"
    });
    // sectionState() ожидает карту { [sectionId]: boolean }, а не одиночный
    // boolean: иначе явное переключение игнорируется и секция не сворачивается.
    const storedMap = typeof stored === "boolean" ? { [id]: stored } : state.sideSections;
    const result = withPartsFilters("sectionState", [id, storedMap], fallback);
    if (result && typeof result === "object" && typeof result.collapsed === "boolean") {
      return result.collapsed;
    }
    return fallback().collapsed;
  }
  function syncSideSections() {
    for (const id of SIDE_SECTION_IDS) {
      const section = root.querySelector(`.side-section[data-section="${id}"]`);
      if (!section) continue;
      const collapsed = isSectionCollapsed(id);
      section.classList.toggle("collapsed", collapsed);
      const head = section.querySelector(".side-section-head");
      if (head) head.setAttribute("aria-expanded", String(!collapsed));
      const body = section.querySelector(".side-section-body");
      if (body) {
        body.hidden = collapsed;
        body.classList.toggle("hidden", collapsed);
      }
    }
  }
  syncSideSections();

  // Единый мост в background: таймаут вместо вечного ожидания и один
  // тихий повтор после перезапуска воркера (shared/ui/bridge.js).
  const { send } = window.__cfBridge.createBridge({
    timeoutMs: 15000,
    timeoutText: "CFMod не ответил за 15 с. Проверьте, что расширение включено.",
    finalText: "CFMod сейчас перезапускается. Если данные не появятся — обновите страницу."
  });

  // Виджет смонтирован в header CRM, а родительский::_head создаёт собственный
  // stacking context (z-index:2). Внутренний z-index 2147483001 заперт в нём,
  // поэтому сайдбар CRM, отрисованный позже в корневом контексте, перекрывал
  // полноэкранный popup. Popover API переводит элемент в top layer браузера —
  // там он отрисовывается поверх ВСЕго дерева документа, независимо от z-index
  // и stacking context предков. Класс `.hidden` сохраняем как fallback.
  function setTopLayer(el, open) {
    if (!el) return;
    try {
      if (open) {
        if (typeof el.showPopover === "function" && !el.matches(":popover-open")) {
          el.showPopover();
        }
      } else if (typeof el.hidePopover === "function" && el.matches(":popover-open")) {
        el.hidePopover();
      }
    } catch (_) {
      /* браузер без Popover API — остаётся классический `.hidden` */
    }
  }

  // Перезапуск CSS-анимации открытия — общий хелпер shared/ui/dom.js.
  const replayOpenAnim = window.__cfUiDom.replayOpenAnim;

  /**
   * Пока окно открыто, хост обязан жить в document.body: внутри header CRM
   * любой stacking context предков (overflow/transform/z-index:2) перекрывает
   * полноэкранную панель сайдбаром. Возвращаем хост в группу только при
   * закрытии — во время открытия mount его не трогает.
   */
  function parkHost(open) {
    const host = root.host;
    if (!host) return;
    if (open) {
      if (host.parentElement !== document.body) document.body.appendChild(host);
      host.classList.remove("launcher");
      host.setAttribute("data-cart-open", "");
    } else {
      host.removeAttribute("data-cart-open");
      host.style.cssText = "";
      // Возвращаем через общий mount: он поставит хост на место «Маркета»
      // в общей группе, а не в конец после «Планера».
      const launcher = window.__cfLauncher;
      if (launcher && typeof launcher.mount === "function") {
        launcher.mount(host);
      } else {
        const group = document.getElementById("crmfix-launcher-group");
        if (group && host.parentElement !== group) group.appendChild(host);
      }
    }
  }

  function setOpen(open) {
    if (state.open === open) return;
    state.open = open;
    parkHost(open);
    pop.classList.toggle("hidden", !open);
    setTopLayer(pop, open);
    // Полноэкранное окно «Запчасти» проявляется целиком (без масштаба).
    if (open) replayOpenAnim(pop, "cf-anim-fade");
    else pop.classList.remove("cf-anim-fade");
    trigger.dataset.open = String(open);
    trigger.setAttribute("aria-expanded", String(open));

    if (open) {
      state.focusReturn = document.activeElement;
      state.bodyOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      kpRender();
      searchInput.focus();
    } else {
      closeLightbox();
      setCartOpen(false);
      document.body.style.overflow = state.bodyOverflow;
      if (state.focusReturn && document.contains(state.focusReturn)) {
        state.focusReturn.focus();
      } else {
        trigger.focus();
      }
      state.focusReturn = null;
    }
  }

  // --- Выпадающая корзина и живое обновление -------------------------------
  function setCartOpen(open) {
    if (state.cartOpen === open) return;
    state.cartOpen = open;
    cartDropdown.classList.toggle("hidden", !open);
    cartToggle.dataset.open = String(open);
    cartToggle.setAttribute("aria-expanded", String(open));
    // Выпадающая корзина всплывает тем же cf-anim-pop, что и панели.
    if (open) replayOpenAnim(cartDropdown, "cf-anim-pop");
    else cartDropdown.classList.remove("cf-anim-pop");
    if (open) {
      // Мгновенно показываем кэш, свежее подтягиваем фоном.
      renderCart();
      refreshCartSilently(true);
    }
  }

  function markCartUpdated(busy = false) {
    state.cartUpdatedAt = Date.now();
    try {
      cartUpdated.textContent = `обновлено в ${new Date().toLocaleTimeString("ru-RU", {
        hour: "2-digit", minute: "2-digit", second: "2-digit"
      })}`;
    } catch (_) { /* узел мог исчезнуть */ }
    try {
      const dot = cartDropdown.querySelector(".live-dot");
      if (dot && dot.classList && typeof dot.classList.toggle === "function") dot.classList.toggle("busy", !!busy);
    } catch (_) { /* индикатор всё равно не зависнет */ }
  }

  function cartDelay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function cartTargetKey(parser, origin) {
    return `${parser || ""}|${origin || ""}`;
  }

  function cartHasPendingQty(parser, origin) {
    const prefix = `${parser || ""}|${origin || ""}|`;
    for (const key of state.qtyPending.keys()) {
      if (String(key).startsWith(prefix)) return true;
    }
    return false;
  }

  const cartRemovePending = new Map();
  function cartRemovePendingKey(parser, origin, rawOffer) {
    return `${parser || ""}|${origin || ""}|${rawOffer || ""}`;
  }
  function markCartRemovePending(parser, origin, rawOffer, delta) {
    const key = cartRemovePendingKey(parser, origin, rawOffer);
    const next = (cartRemovePending.get(key) || 0) + delta;
    if (next > 0) cartRemovePending.set(key, next);
    else cartRemovePending.delete(key);
  }
  function isCartRemovePending(parser, origin, item) {
    let raw = "";
    try { raw = JSON.stringify(cartOfferPayload(item)); } catch (_) { raw = ""; }
    if (!raw) return false;
    return (cartRemovePending.get(cartRemovePendingKey(parser, origin, raw)) || 0) > 0;
  }
  function filterPendingRemovedItems(parser, origin, items) {
    const list = Array.isArray(items) ? items : [];
    if (!cartRemovePending.size) return list.slice();
    return list.filter((it) => !isCartRemovePending(parser, origin, it));
  }

  // Очередь реконсиляции корзины: один in-flight запрос, pending-цели не теряются.
  let cartRefreshRun = Promise.resolve();
  let cartRefreshQueuedFull = false;
  const cartRefreshQueued = new Map(); // key -> {parser, origin}
  let cartRefreshInFlight = false;
  let cartRefreshActiveToken = 0;

  function queueCartRefresh(targets = [], options = {}) {
    const full = !!(options && options.full);
    const list = Array.isArray(targets) ? targets : (targets ? [targets] : []);
    if (full || list.length === 0) {
      cartRefreshQueuedFull = true;
    } else {
      for (const t of list) {
        if (!t || !t.parser) { cartRefreshQueuedFull = true; continue; }
        cartRefreshQueued.set(cartTargetKey(t.parser, t.origin), {
          parser: t.parser,
          origin: t.origin || ""
        });
      }
    }
    cartRefreshRun = cartRefreshRun.then(() => flushCartRefreshQueue()).catch(() => flushCartRefreshQueue());
    return cartRefreshRun;
  }

  function mergeCartParts(updatedParts, requestedTargets) {
    const prev = Array.isArray(state.cartParts) ? state.cartParts : [];
    const keyOf = (p) => cartTargetKey(p && p.parser, p && (p.origin || ""));
    const map = new Map(prev.map((p) => [keyOf(p), p]));
    const requestedKeys = new Set((Array.isArray(requestedTargets) ? requestedTargets : [])
      .filter((t) => t && t.parser)
      .map((t) => cartTargetKey(t.parser, t.origin)));
    for (const part of (Array.isArray(updatedParts) ? updatedParts : [])) {
      if (!part || !part.parser) continue;
      const key = keyOf(part);
      if (requestedKeys.size && !requestedKeys.has(key)) continue;
      if (cartHasPendingQty(part.parser, part.origin || "")) {
        // Количество правится пользователем — не перетираем и не воскрешаем строки.
        cartRefreshQueued.set(key, { parser: part.parser, origin: part.origin || "" });
        continue;
      }
      map.set(key, {
        ...part,
        items: filterPendingRemovedItems(part.parser, part.origin || "", part.items)
      });
    }
    // Если сервер не вернул часть запрошенных поставщиков, оставляем локальное состояние.
    const order = prev.map(keyOf);
    const merged = [];
    const seen = new Set();
    for (const key of order) {
      if (map.has(key)) { merged.push(map.get(key)); seen.add(key); }
    }
    for (const [key, part] of map) {
      if (!seen.has(key)) merged.push(part);
    }
    state.cartParts = merged;
  }

  async function doCartRefreshFull() {
    const res = await send({ type: "CART_ALL" });
    if (!res || !res.ok) return;
    const body = cartDropdown.querySelector(".cart-dropdown-body");
    const scroll = body ? body.scrollTop : 0;
    const nextParts = Array.isArray(res.parts) ? res.parts : [];
    if (state.qtyPending.size) {
      // Полный ответ не должен перетирать строки с незакоммиченным qty.
      mergeCartParts(nextParts, nextParts.map((p) => ({ parser: p && p.parser, origin: (p && p.origin) || "" })));
    } else {
      state.cartParts = nextParts.map((p) => ({
        ...p,
        items: filterPendingRemovedItems(p && p.parser, (p && p.origin) || "", p && p.items)
      }));
    }
    state.cartError = "";
    renderCart();
    if (body) body.scrollTop = scroll;
  }

  async function doCartRefreshTargets(targets) {
    const requested = (Array.isArray(targets) ? targets : []).filter((t) => t && t.parser);
    const parsers = [];
    const seenParser = new Set();
    for (const t of requested) {
      if (seenParser.has(t.parser)) continue;
      seenParser.add(t.parser);
      parsers.push(t.parser);
    }
    if (!parsers.length) return;
    // Один батч-запрос на всех изменённых поставщиков (background CART_ALL поддерживает parsers[]).
    const res = await send({ type: "CART_ALL", parsers });
    if (!res || !res.ok) return;
    const updated = Array.isArray(res.parts) ? res.parts : [];
    mergeCartParts(updated, requested);
    state.cartError = "";
    renderCart();
  }

  async function flushCartRefreshQueue() {
    if (cartRefreshInFlight) return;
    cartRefreshInFlight = true;
    const token = ++cartRefreshActiveToken;
    let idleAttempts = 0;
    try {
      while (cartRefreshQueuedFull || cartRefreshQueued.size) {
        if (token !== cartRefreshActiveToken) return;
        if (!location.pathname.startsWith("/orders")) {
          cartRefreshQueued.clear();
          cartRefreshQueuedFull = false;
          break;
        }
        if (state.cartLoading) {
          idleAttempts += 1;
          if (idleAttempts > 20) {
            // Не блокируем reconcile навсегда из-за зависшего флага загрузки.
            state.cartLoading = false;
          } else {
            await cartDelay(250);
            continue;
          }
        }

        const wantFull = cartRefreshQueuedFull;
        const targets = wantFull ? [] : [...cartRefreshQueued.values()];
        cartRefreshQueued.clear();
        cartRefreshQueuedFull = false;

        const runnable = [];
        for (const t of targets) {
          if (cartHasPendingQty(t.parser, t.origin)) {
            cartRefreshQueued.set(cartTargetKey(t.parser, t.origin), t);
          } else {
            runnable.push(t);
          }
        }
        if (wantFull && state.qtyPending.size) {
          cartRefreshQueuedFull = true;
          idleAttempts += 1;
          if (idleAttempts > 40) break; // qtyPending держится долго — подождём следующего триггера
          await cartDelay(250);
          continue;
        }
        if (!wantFull && runnable.length === 0) {
          if (cartRefreshQueued.size) {
            idleAttempts += 1;
            if (idleAttempts > 40) break;
            await cartDelay(250);
            continue;
          }
          break;
        }

        state.cartRefreshing = true;
        markCartUpdated(true);
        try {
          if (wantFull) {
            await doCartRefreshFull();
          } else {
            await doCartRefreshTargets(runnable);
          }
          idleAttempts = 0;
        } catch (_) {
          // Следующий триггер/повтор подтянет состояние.
        } finally {
          if (token === cartRefreshActiveToken && !cartRefreshQueuedFull && cartRefreshQueued.size === 0) {
            state.cartRefreshing = false;
            markCartUpdated();
          }
        }
      }
    } finally {
      cartRefreshInFlight = false;
      if (token === cartRefreshActiveToken) {
        if (!cartRefreshQueuedFull && cartRefreshQueued.size === 0) {
          state.cartRefreshing = false;
          markCartUpdated();
        } else if (location.pathname.startsWith("/orders")) {
          setTimeout(() => {
            cartRefreshRun = cartRefreshRun.then(() => flushCartRefreshQueue()).catch(() => flushCartRefreshQueue());
          }, 300);
        }
      }
    }
  }

  /**
   * Тихая перезагрузка корзины без спиннера и без сброса ввода. Используется
   * опросом, фокусом вкладки и сигналом из background после изменений корзины.
   */
  async function refreshCartSilently(force = false) {
    if (!location.pathname.startsWith("/orders")) return;
    if (state.cartLoading) return;
    if (!force && Date.now() - state.cartUpdatedAt < 4000) return;
    // Не перерисовываем список, пока пользователь правит количество вручную
    // или в полёте запрос изменения количества — иначе оптимистичное значение будет перезаписано.
    if (state.qtyPending.size) return;
    const active = root.activeElement;
    if (active && cartView.contains(active) && active.matches("input, select")) return;
    return queueCartRefresh([], { full: true });
  }

  function startCartPolling() {
    if (state.cartPollTimer) return;
    state.cartPollTimer = setInterval(() => {
      if (document.hidden || !state.cartOpen) return;
      refreshCartSilently();
    }, 10000);
    document.addEventListener("visibilitychange", () => {
      // Дёргаем поставщиков только когда корзина открыта.
      if (!document.hidden && state.cartOpen) refreshCartSilently(true);
    });
    window.addEventListener("focus", () => {
      if (state.cartOpen) refreshCartSilently(true);
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes.cartRevision) {
        const v = changes.cartRevision.newValue;
        const parser = v && typeof v === "object" ? (v.parser || "") : "";
        const origin = v && typeof v === "object" ? (v.origin || "") : "";
        // Коалесцируем cartRevision в debounced reconcile, чтобы не дублировать локальный refresh.
        scheduleCartSync(parser, origin);
      }
    });
  }

  // Настройки «Использовать» переключаются в CFMod: background присылает
  // cf-suppliers-changed. Перечитываем LIST_WAREHOUSES и перерисовываем
  // сайдбар/фильтры, чтобы отключённый поставщик сразу исчез из «Складов».
  window.addEventListener("cf-suppliers-changed", async () => {
    await loadWarehouses(true);
    ensureValidParser();
    if (state.query) await runSearch();
    renderSidebar();
    renderCart();
  });

  function ensureMounted() {
    // Периодический fallback на случай, если __cfUi появился после таймеров выше.
    ensureUiStyles();
    const host = document.getElementById("crmfix-cart-widget");
    if (!host) return;
    // Маркет доступен на всех страницах CRM: SPA-переход не должен закрывать
    // уже открытую панель. Кнопка и панель живут в общем лаунчере header.
    window.__cfLauncher.mount(host);
  }

  function fmt(value) {
    return new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(Number(value) || 0);
  }

  function node(tag, cls, text) {
    const item = document.createElement(tag);
    if (cls) item.className = cls;
    if (text !== undefined) item.textContent = text;
    return item;
  }

  function spinnerNode() {
    return window.__cfUiDom.spinnerNode("spinner");
  }

  function setBusy(button, label) {
    // Кнопка могла быть перерисована/удалена из DOM, пока шёл асинхронный запрос —
    // никогда не падаем, иначе clearBusy в finally не отработает и спиннер зависнет.
    if (!button) return;
    try {
      if (button.dataset && button.dataset.busyLabel == null) {
        button.dataset.busyLabel = String(button.textContent || "").trim();
      }
      const text = label || (button.dataset && button.dataset.busyLabel) || "Выполняется";
      button.disabled = true;
      if (typeof button.setAttribute === "function") button.setAttribute("aria-label", text);
      button.title = text;
      button.textContent = "";
      const spinner = spinnerNode();
      if (spinner && typeof button.appendChild === "function") button.appendChild(spinner);
    } catch (_) { /* кнопка исчезла — спиннер всё равно не оставим */ }
  }

  function clearBusy(button, label, done = false) {
    // Всегда вызывать в finally: гарантированно снимаем спиннер и разблокируем кнопку.
    if (!button) return;
    try {
      button.disabled = false;
      button.textContent = label || (button.dataset && button.dataset.busyLabel) || "";
      if (typeof button.removeAttribute === "function") button.removeAttribute("aria-label");
      if (button.classList && typeof button.classList.toggle === "function") button.classList.toggle("done", done);
      if (button.dataset) delete button.dataset.busyLabel;
    } catch (_) { /* кнопка исчезла — спиннер всё равно не оставим */ }
  }

  // --- Фильтры и сайдбар ----------------------------------------------------
  // У поставщиков нет справочника категорий: используем производную категорию
  // из префикса артикула/названия (LCD, TP, FPC …). Позже можно заменить
  // реальным справочником, не меняя остальной UI.
  // Чистые правила категории/фильтра/сортировки — shared/cart-offers.js
  // (content/generated/cart-offers.js). Здесь только подстановка текущего state.
  const { categoryOf, matchesFilters: matchesFiltersPure, sortOffers: sortOffersPure } =
    window.__cfCartOffers;

  /** Единый фильтр для результатов и корзины. */
  function matchesFilters(item, price, options = {}) {
    return matchesFiltersPure(item, price, state, options);
  }

  function sortOffers(list) {
    return sortOffersPure(list, state.sort);
  }

  function buildCategories() {
    const offers = [];
    for (const o of state.offers) {
      if (!matchesFilters(o, o.price, { ignoreCategory: true })) continue;
      offers.push(o);
    }
    for (const p of state.cartParts || []) {
      for (const i of p.items || []) {
        const row = { ...i, name: i.name, article: i.article, supplier: p.parser };
        if (!matchesFilters(row, row.price, { ignoreCategory: true })) continue;
        offers.push(row);
      }
    }
    const items = withPartsFilters("categoryItems", [offers, categoryOf], () => {
      const counts = new Map();
      for (const o of offers) {
        const c = categoryOf(o.name, o.article);
        counts.set(c, (counts.get(c) || 0) + 1);
      }
      return [...counts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 12)
        .map(([name, count]) => ({ name, count }));
    });
    if (!Array.isArray(items)) return [];
    // Хелпер возвращает все категории, локальный fallback ограничивал списком.
    // Ограничение применяем здесь, чтобы поведение не зависело от источника.
    return items.filter(Boolean).slice(0, 12)
      .map((item) => [item.name, Number(item.count) || 0]);
  }

  function sideButton(label, count, active, dataset) {
    const btn = node("button", `side-item cf-btn cf-btn--ghost${active ? " active" : ""}`);
    btn.type = "button";
    btn.appendChild(node("span", null, label));
    if (count != null) btn.appendChild(node("span", "cnt", String(count)));
    Object.assign(btn.dataset, dataset || {});
    return btn;
  }

  // Варианты склада для выпадающего фильтра. Контракт warehouseOptions()
  // возвращает { value, label, parser, id, name } — value уже содержит parser|id.
  function buildWarehouseOptions() {
    const items = withPartsFilters("warehouseOptions", [state.warehouses], () => {
      const out = [];
      const seen = new Set();
      for (const info of state.warehouses) {
        for (const w of info.warehouses || []) {
          const key = `${info.parser}|${w.id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({
            value: key,
            label: `${info.label}: ${w.name || "склад"}`,
            parser: info.parser,
            id: w.id,
            name: w.name || ""
          });
        }
      }
      return out;
    });
    if (!Array.isArray(items)) return [];
    return items.filter(Boolean).map((item) => ({
      value: String(item.value),
      label: String(item.label),
      parser: item.parser || "",
      id: item.id,
      name: item.name || ""
    }));
  }

  function syncFilterControls() {
    if (document.activeElement !== minPriceInput && minPriceInput.value !== String(state.minPrice)) {
      minPriceInput.value = String(state.minPrice);
    }
    if (document.activeElement !== maxPriceInput && maxPriceInput.value !== String(state.maxPrice)) {
      maxPriceInput.value = String(state.maxPrice);
    }
    if (document.activeElement !== sortSelect) sortSelect.value = state.sort;
    availableButton.classList.toggle("active", state.onlyAvailable);
    const indicator = availableButton.querySelector(".cnt");
    if (indicator) indicator.textContent = state.onlyAvailable ? "да" : "нет";
    for (const chip of root.querySelectorAll(".quick-chip[data-max]")) {
      chip.classList.toggle("active", Number(chip.dataset.max) === Number(state.maxPrice) && state.maxPrice !== "");
    }

    if (document.activeElement !== warehouseFilterSelect) {
      warehouseFilterSelect.textContent = "";
      const all = node("option", null, "Все склады");
      all.value = "";
      warehouseFilterSelect.appendChild(all);
      for (const opt of buildWarehouseOptions()) {
        const option = node("option", null, opt.label);
        option.value = opt.value;
        option.dataset.name = opt.name;
        warehouseFilterSelect.appendChild(option);
      }
      const current = state.warehouseFilter
        ? `${state.warehouseFilter.parser}|${state.warehouseFilter.id}` : "";
      warehouseFilterSelect.value = current;
      if (!warehouseFilterSelect.value && current) {
        state.warehouseFilter = null;
      }
    }
  }

  // Источники для фильтра «Поставщики»: активные поставщики из LIST_WAREHOUSES
  // и поставщики из результатов поиска. Дедуп по parser: запись со складами
  // приоритетнее. После cf-suppliers-changed активный список — единственный
  // авторитетный источник, поэтому отключённые поставщики больше не попадают
  // ни в фильтр, ни в подпись статуса.
  function supplierSources() {
    const out = [];
    const seen = new Set();
    const add = (s) => {
      if (!s || !s.parser || seen.has(s.parser)) return;
      seen.add(s.parser);
      out.push(s);
    };
    const active = state.warehouses;
    for (const s of active) add(s);
    for (const s of state.suppliers) {
      if (active.length && !active.some((info) => info.parser === s.parser)) continue;
      add(s);
    }
    return out;
  }

  // Выбранный поставщик мог быть отключён в настройках — возвращаем «Все поставщики».
  function ensureValidParser() {
    if (!state.parser) return;
    if (!supplierSources().some((s) => s.parser === state.parser && !s.error)) state.parser = "";
  }

  // Подпись выбранного поставщика для статуса поиска. Единственный источник
  // подписи — state.warehouses/state.suppliers через supplierLabel(); при
  // отсутствии хелпера используем label из этих же записей.
  function partsSupplierLabel(parser) {
    if (!parser) return "все поставщики";
    const info = supplierSources().find((s) => s.parser === parser);
    const label = withPartsFilters("supplierLabel", [info || parser], () =>
      (info && (info.label || info.name)) || parser
    );
    return String(label || (info && info.label) || parser);
  }

  // Кнопки «Поставщики» в сайдбаре: подписи и счётчики от supplierItems().
  function supplierItems() {
    const sources = supplierSources();
    const counts = Object.create(null);
    for (const o of state.offers) {
      if (!matchesFilters(o, o.price, { ignoreCategory: true })) continue;
      const parser = o.supplier;
      if (!parser) continue;
      counts[parser] = (counts[parser] || 0) + 1;
    }
    // Контракт supplierItems() ожидает функцию (parser) => количество.
    // Передача объекта приводила к нулям в сайдбаре при непустой выдаче.
    const countByParser = (parser) => counts[parser] || 0;
    const items = withPartsFilters("supplierItems", [sources, countByParser], () =>
      sources.map((s) => ({
        parser: s.parser,
        label: s.label || s.parser,
        count: countByParser(s.parser)
      }))
    );
    if (!Array.isArray(items)) return [];
    return items.filter(Boolean).map((item) => ({
      parser: item.parser,
      label: item.label || item.parser,
      count: Number(item.count) || 0
    }));
  }

  function renderSidebar() {
    const categories = buildCategories();
    if (state.category && !categories.some(([c]) => c === state.category)) state.category = "";

    categoryList.textContent = "";
    categoryList.appendChild(sideButton("Все категории", null, !state.category, { act: "category", category: "" }));
    for (const [cat, count] of categories) {
      categoryList.appendChild(sideButton(cat, count, state.category === cat, { act: "category", category: cat }));
    }

    sideSuppliers.textContent = "";
    sideSuppliers.appendChild(sideButton("Все поставщики", null, !state.parser, { act: "supplier", parser: "" }));
    for (const item of supplierItems()) {
      sideSuppliers.appendChild(sideButton(item.label || item.parser, item.count,
        state.parser === item.parser, { act: "supplier", parser: item.parser }));
    }

    sideWarehouses.textContent = "";
    const infos = state.warehouses;
    if (!infos.length) {
      sideWarehouses.appendChild(node("div", "side-empty", "Склады появятся после загрузки"));
    } else {
      for (const info of infos) {
        const row = node("div", "side-warehouse-row");
        const nameButton = sideButton(info.label || info.parser, null, state.parser === info.parser,
          { act: "supplier", parser: info.parser });
        nameButton.classList.add("side-warehouse-name");
        row.appendChild(nameButton);

        const id = String(info.selectedId || info.currentId || "");
        const select = node("select", "side-warehouse-select");
        select.dataset.act = "side-warehouse";
        select.dataset.parser = info.parser;
        select.dataset.origin = info.origin || "";
        select.dataset.side = "1";
        select.title = `Склад поставщика ${info.label || info.parser}`;
        const warehouses = info.warehouses || [];
        if (!warehouses.length) {
          const option = node("option", null, "Склад по умолчанию");
          option.value = "";
          select.appendChild(option);
        }
        for (const w of warehouses) {
          const option = node("option", null, w.name || w.id || "Склад");
          option.value = String(w.id || "");
          option.dataset.name = w.name || "";
          select.appendChild(option);
        }
        select.value = id;
        const key = `${info.parser}|${info.origin || ""}`;
        select.disabled = state.warehouseBusy.has(key);
        row.appendChild(select);

        const status = node("div", "side-warehouse-status");
        const message = state.warehouseMessage.get(key);
        if (info.error) {
          status.textContent = info.error;
          status.classList.add("err");
        } else if (state.warehouseBusy.has(key)) {
          status.appendChild(spinnerNode());
          status.appendChild(document.createTextNode("Переключаю склад…"));
        } else if (message) {
          status.textContent = message.text;
          if (!message.ok) status.classList.add("err");
        } else if (info.note && !warehouses.length) {
          status.textContent = info.note;
        }
        row.appendChild(status);
        sideWarehouses.appendChild(row);
      }
    }

    syncFilterControls();
    syncSideSections();
  }

  function updateBadges() {
    $(".badge").textContent = String(state.cartBadge);
    const trigger = $(".trigger");
    if (trigger) trigger.dataset.count = String(state.cartBadge);
    const count = cartToggle.querySelector(".cart-count");
    if (count) count.textContent = String(state.cartBadge);

    // Итог в шапке считаем по всей корзине, а не по отфильтрованному списку.
    let qty = 0;
    let amount = 0;
    for (const part of state.cartParts || []) {
      for (const item of (part.items || [])) {
        qty += Number(item.qty) || 0;
        amount += (Number(item.qty) || 0) * (Number(item.price) || 0);
      }
    }
    const title = cartDropdown.querySelector(".cart-dropdown-title");
    if (title) title.textContent = `Корзина · ${qty} шт · ${fmt(amount)} ₽`;

    trigger.dataset.state = state.cartLoading || state.searching
      ? "loading"
      : state.cartBadge ? "ok" : "idle";
    renderSidebar();
  }

  async function loadWarehouses(force = false) {
    if (state.warehousesLoading && !force) return;
    state.warehousesLoading = true;
    try {
      const res = await send({ type: "LIST_WAREHOUSES" });
      if (res && res.ok) state.warehouses = res.suppliers || [];
    } finally {
      state.warehousesLoading = false;
      ensureValidParser();
      renderSidebar();
      renderCart();
    }
  }

  function warehouseInfo(parser, origin) {
    return state.warehouses.find((w) => w.parser === parser && w.origin === origin)
      || state.warehouses.find((w) => w.parser === parser)
      || null;
  }

  function warehouseLabel(part, item) {
    if (item && (item.warehouseName || item.storeName || item.storageName)) {
      return item.warehouseName || item.storeName || item.storageName;
    }
    if (part && part.warehouseName) return part.warehouseName;
    const info = warehouseInfo(part?.parser, part?.origin);
    const id = part?.warehouseId || info?.selectedId || info?.currentId;
    const selected = (info?.warehouses || []).find((w) => String(w.id) === String(id));
    return selected?.name || "";
  }

  // Спиннер занятости без текста: подпись остаётся только для скринридера.
  function setSearchStatus(text, kind = "", spinner = false) {
    searchStatus.textContent = "";
    searchStatus.className = `search-status${kind ? ` ${kind}` : ""}`;
    if (spinner) {
      searchStatus.setAttribute("aria-label", text || "Загрузка");
      searchStatus.appendChild(spinnerNode());
      return;
    }
    searchStatus.removeAttribute("aria-label");
    searchStatus.appendChild(document.createTextNode(text || ""));
  }

  async function runSearch(button) {
    const query = searchInput.value.trim();
    state.query = query;
    // Подпись берём до очистки state.suppliers — поставщик мог прийти только
    // из результатов предыдущего поиска и отсутствовать в LIST_WAREHOUSES.
    const supplierName = partsSupplierLabel(state.parser);
    state.searchError = "";
    state.searchMessage = "";
    state.offers = [];
    state.suppliers = [];
    state.addedOffers.clear();
    state.offerQty.clear();

    if (query.length < 3) {
      state.searchError = "Введите минимум 3 символа — иначе поиск вернёт слишком много совпадений.";
      renderSearch();
      return;
    }

    state.searching = true;
    setSearchStatus(`Ищу «${query}» · ${supplierName}…`, "", true);
    renderSearch();
    setBusy(button, "Ищу…");

    try {
      const res = await send({
        type: "SEARCH_PARTS",
        query,
        parser: state.parser || undefined
      });
      if (res && res.ok) {
        state.offers = res.offers || [];
        state.suppliers = res.suppliers || [];
        state.searchMessage = res.message || "";
        // Список поставщиков мог измениться — сбрасываем неактивного, если он был выбран.
        ensureValidParser();
      } else {
        state.searchError = (res && res.error) || "Не удалось выполнить поиск.";
      }
    } catch (err) {
      state.searchError = String(err && err.message ? err.message : err);
    } finally {
      state.searching = false;
      clearBusy(button);
      renderSearch();
    }
  }

  // --- Фото поставщиков -----------------------------------------------------

  function photoButton(src, title) {
    const button = node("button", "photo-thumb cf-btn cf-btn--ghost");
    button.type = "button";
    button.dataset.act = "photo";
    button.dataset.src = src || "";
    button.dataset.title = title || "";
    if (src) {
      button.dataset.hasPhoto = "true";
      button.title = "Открыть фото";
      const img = document.createElement("img");
      img.src = src;
      img.alt = title || "Фото запчасти";
      img.loading = "lazy";
      img.addEventListener("error", () => {
        button.dataset.hasPhoto = "false";
        button.title = "Фото недоступно";
        button.textContent = "📷";
      });
      button.appendChild(img);
    } else {
      button.dataset.hasPhoto = "false";
      button.title = "Фото у поставщика отсутствует";
      button.textContent = "📷";
    }
    return button;
  }

  function openLightbox(src, title) {
    if (!src) return;
    state.lightbox = { src, title };
    photoLarge.src = src;
    photoLarge.alt = title || "Фото запчасти";
    photoCaption.textContent = title || "";
    photoOverlay.classList.remove("hidden");
    setTopLayer(photoOverlay, true);
    // Оверлей проявляется, карточка фото слегка всплывает — как у пикера заказа.
    replayOpenAnim(photoOverlay, "cf-anim-fade");
    replayOpenAnim($(".photo-dialog"), "cf-anim-pop");
    $(".photo-close").focus();
  }

  function closeLightbox() {
    state.lightbox = null;
    photoOverlay.classList.add("hidden");
    setTopLayer(photoOverlay, false);
    // Закрытие мгновенное (display:none не интерполируется) — классы снимаем,
    // чтобы следующее открытие гарантированно переиграло анимацию.
    photoOverlay.classList.remove("cf-anim-fade");
    const dialog = $(".photo-dialog");
    if (dialog) dialog.classList.remove("cf-anim-pop");
    photoLarge.removeAttribute("src");
  }

  // --- Плоский список результатов ------------------------------------------

  // Предел количества из адаптера поставщика. Если поставщик не отдал остаток,
  // используем 99 — но никогда не разрешаем больше реального остатка, когда он есть.
  function offerLimit(offer) {
    const raw = Number(offer.maxQty ?? offer.stock);
    return Number.isFinite(raw) && raw > 0 ? Math.max(1, Math.floor(raw)) : 99;
  }

  function offerAvailable(offer) {
    // Наличие честно: явный available:false или явный нулевой остаток (0), но не
    // «источник не знает» (null/undefined/"").
    if (offer.available === false) return false;
    if (offer.maxQty === 0) return false;
    const stock = offer.stock;
    const known = stock !== null && stock !== undefined && stock !== "";
    if (known && Number(stock) === 0) return false;
    if (offer.available === true) return true;
    return known && Number(stock) > 0;
  }

  function offerQtyValue(index, offer) {
    const saved = Number(state.offerQty.get(index));
    if (Number.isInteger(saved) && saved > 0) return Math.min(saved, offerLimit(offer));
    return 1;
  }

  function makeOfferStepper(offer, index) {
    const limit = offerLimit(offer);
    const qty = offerQtyValue(index, offer);
    const wrap = node("div", "offer-qty");
    // Класс qty-stepper обязателен: он даёт те же кнопки/поле, что и в корзине.
    const row = node("div", "offer-qty-row qty-stepper");

    const minus = node("button", "cf-btn cf-btn--ghost", "−");
    minus.type = "button";
    minus.dataset.act = "offer-qty-dec";
    minus.dataset.index = String(index);
    minus.title = "Уменьшить количество";
    minus.disabled = qty <= 1;

    const input = document.createElement("input");
    input.type = "number";
    input.min = "1";
    input.max = String(limit);
    input.step = "1";
    input.value = String(qty);
    input.dataset.act = "offer-qty-input";
    input.dataset.index = String(index);
    input.setAttribute("aria-label", `Количество: ${offer.name}`);
    input.title = `Доступно: ${limit} шт.`;

    const plus = node("button", "cf-btn cf-btn--ghost", "+");
    plus.type = "button";
    plus.dataset.act = "offer-qty-inc";
    plus.dataset.index = String(index);
    plus.title = "Увеличить количество";
    plus.disabled = qty >= limit;

    row.append(minus, input, plus);
    wrap.appendChild(row);

    const rawLimit = Number(offer.maxQty ?? offer.stock);
    const hasStock = Number.isFinite(rawLimit) && rawLimit > 0;
    wrap.appendChild(node("div", `stock-note ${hasStock ? "" : "none"}`,
      hasStock ? `остаток ${limit} шт.` : "остаток уточняется"));
    return wrap;
  }

  // --- Удаление из корзины: optimistic UI + фоновое удаление + отдельная реконсиляция ---

  /**
   * Мгновенно убирает позицию из локального state.cartParts.
   * Возвращает rollback() для отката только этой строки (не всего снапшота).
   */
  function cartOptimisticRemove(parser, origin, rawOffer) {
    const parts = Array.isArray(state.cartParts) ? state.cartParts : null;
    if (!parts) return null;
    const o = origin || "";
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!part || part.parser !== parser || (part.origin || "") !== o) continue;
      const items = Array.isArray(part.items) ? part.items : [];
      const idx = items.findIndex((it) => {
        try { return JSON.stringify(cartOfferPayload(it)) === rawOffer; } catch (_) { return false; }
      });
      if (idx === -1) return null;
      const [removed] = items.splice(idx, 1);
      markCartRemovePending(parser, o, rawOffer, 1);
      return () => {
        markCartRemovePending(parser, o, rawOffer, -1);
        const currentParts = Array.isArray(state.cartParts) ? state.cartParts : [];
        const current = currentParts.find((p) => p && p.parser === parser && (p.origin || "") === o);
        if (!current) {
          // Поставщик исчез из локального состояния — полная сверка восстановит картину.
          scheduleCartSync(parser, o);
          return;
        }
        const curItems = Array.isArray(current.items) ? current.items : (current.items = []);
        const exists = curItems.some((it) => {
          try { return JSON.stringify(cartOfferPayload(it)) === rawOffer; } catch (_) { return false; }
        });
        if (!exists) curItems.splice(Math.min(idx, curItems.length), 0, removed);
        renderCart();
        scheduleCartSync(parser, o);
      };
    }
    return null;
  }

  /** Реальное удаление у поставщика в фоне; затем отдельная реконсиляция. */
  async function cartRemoveInBackground(parser, origin, offer, rawOffer, rollback) {
    try {
      const res = await send({ type: "CART_REMOVE", parser, origin, offer });
      if (!res || !res.ok) {
        // Откатываем только удалённую строку и сверяемся с сервером.
        if (typeof rollback === "function") rollback();
        else markCartRemovePending(parser, origin || "", rawOffer || "", -1);
        alert((res && res.error) || "Не удалось удалить позицию");
        scheduleCartSync(parser, origin);
        return;
      }
      markCartRemovePending(parser, origin || "", rawOffer || "", -1);
      // Успех: отдельный sync+check (дебаунс собирает несколько удалений в один запрос).
      scheduleCartSync(parser, origin);
    } catch (err) {
      if (typeof rollback === "function") rollback();
      else markCartRemovePending(parser, origin || "", rawOffer || "", -1);
      alert(String((err && err.message) ? err.message : err) || "Не удалось удалить позицию");
      scheduleCartSync(parser, origin);
    }
  }

  // --- Отдельная реконсиляция корзины (cartSync) ---
  let cartSyncTimer = null;
  const cartSyncPending = new Map();
  let cartSyncDrain = null;

  /**
   * Накапливает изменённых поставщиков и планирует ОДНУ отдельную сверку.
   * После удаления многих позиций → один sync+check, а не запрос на каждую.
   */
  function scheduleCartSync(parser, origin) {
    const list = Array.isArray(parser) ? parser : (parser && typeof parser === "object" && parser.parser ? [parser] : [{ parser, origin }]);
    for (const item of list) {
      if (!item || !item.parser) continue;
      cartSyncPending.set(cartTargetKey(item.parser, item.origin), { parser: item.parser, origin: item.origin || "" });
    }
    if (cartSyncTimer) clearTimeout(cartSyncTimer);
    const run = () => {
      cartSyncTimer = null;
      const promise = cartSync().catch(() => {});
      cartSyncDrain = promise;
      return promise;
    };
    cartSyncTimer = setTimeout(run, 120);
    return cartSyncDrain || Promise.resolve();
  }

  /** Точечно подтянуть изменённых поставщиков и сделать финальный полный check. */
  async function cartSync() {
    cartSyncTimer = null;
    const targets = [...cartSyncPending.values()];
    cartSyncPending.clear();
    if (targets.length) {
      await queueCartRefresh(targets);
    }
    // Отдельный финальный sync+check: полная сверка корзины с сервером.
    await queueCartRefresh([], { full: true });
  }

  function cartOfferFor(offer) {
    if (!state.cartParts) return null;
    const rows = [];
    for (const part of state.cartParts) {
      if (part.parser !== offer.supplier) continue;
      for (const item of part.items || []) rows.push(item);
    }
    const variantId = offer.variantId ?? offer.firstVariantId;
    const checks = [
      (x) => variantId != null && String(x.variantId ?? x.variant_id) === String(variantId),
      (x) => offer.productId != null && String(x.productId ?? x.product_id ?? x.id) === String(offer.productId),
      (x) => offer.article && String(x.article || x.sku || "") === String(offer.article),
      (x) => offer.href && String(x.href || "") === String(offer.href)
    ];
    for (const check of checks) {
      const found = rows.find(check);
      if (found) return found;
    }
    return null;
  }

  async function setOfferQty(index, value) {
    const offer = state.offers[index];
    if (!offer) return;
    const limit = offerLimit(offer);
    const qty = Math.min(limit, Math.max(1, Number(value) || 1));
    state.offerQty.set(index, qty);

    if (state.addedOffers.has(index)) {
      // Позиция уже в корзине — сразу меняем количество у поставщика.
      const previousQty = Number(state.addedOffers.get(index)) || 0;
      const cartOffer = cartOfferFor(offer) || offer;
      const res = await send({
        type: "CART_QTY",
        parser: offer.supplier,
        origin: offer.origin,
        offer: {
          name: offer.name,
          article: offer.article,
          href: offer.href,
          image: offer.image,
          productId: offer.productId ?? null,
          productSlug: offer.productSlug || "",
          variantId: offer.variantId ?? offer.firstVariantId ?? null,
          basketItemId: cartOffer.basketItemId ?? cartOffer.cartItemId ?? null,
          cartItemId: cartOffer.cartItemId ?? cartOffer.basketItemId ?? null,
          qty
        },
        qty
      });
      if (res && res.ok) {
        state.addedOffers.set(index, qty);
        state.cartParts = null;
        state.cartBadge = Math.max(0, state.cartBadge - previousQty + qty);
        setSearchStatus(`Количество обновлено: ${offer.supplierLabel || offer.supplier}`, "ok");
      } else {
        setSearchStatus((res && res.error) || "Не удалось изменить количество.", "err");
      }
    }
    renderSearch();
    updateBadges();
  }

  // --- Четыре вида одной и той же строки предложения ------------------------
  // Все режимы создают ОДНИ И ТЕ ЖЕ узлы с data-act/data-index: фото, счётчик,
  // «В корзину». Меняется только обёртка и порядок узлов, условия обработчиков
  // (root.addEventListener) остаются прежними.
  function makeOfferSupplier(offer) {
    return node("span", "part-supplier", offer.supplierLabel || offer.supplier);
  }

  /**
   * Единая кнопка карточки товара в магазине поставщика. Используется makeOfferInfo(),
   * а значит появляется во всех четырёх режимах сетки без дублирования кода в ветках.
   * Нативная ссылка с target/rel безопаснее window.open и не требует data-act.
   */
  function makeOfferStoreLink(offer) {
    const url = safeOfferUrl(offer && offer.href, offer && offer.origin);
    if (!url) return null;
    const link = node("a", "btn-store cf-btn cf-btn--ghost");
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    const name = String((offer && offer.name) || "товар").slice(0, 120);
    link.setAttribute("aria-label", `Открыть карточку товара в магазине: ${name}`);
    link.title = "Открыть карточку в магазине поставщика";
    // Иконка статична: данные поставщика в разметку не попадают.
    link.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"'
      + ' stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
      + '<path d="M14 4h6v6M20 4 10 14"></path>'
      + '<path d="M17 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h4"></path>'
      + '</svg><span class="store-label">В магазине</span>';
    return link;
  }

  function makeOfferInfo(offer, withSupplier) {
    const info = node("div", "part-info");
    info.appendChild(node("div", "part-name", offer.name || "Без названия"));
    const meta = node("div", "part-meta");
    if (offer.article) meta.appendChild(node("span", null, `арт. ${offer.article}`));
    if (withSupplier) meta.appendChild(makeOfferSupplier(offer));
    const store = makeOfferStoreLink(offer);
    if (store) meta.appendChild(store);
    info.appendChild(meta);
    return info;
  }

  function makeOfferStatus(available, badge) {
    return node("div", `row-status ${available ? "ok" : "bad"}${badge ? " cf-badge" : ""}`,
      available ? "в наличии" : "нет в наличии");
  }

  function makeOfferQty(offer, index, available) {
    return available ? makeOfferStepper(offer, index) : node("div", "offer-qty");
  }

  function makeOfferAction(offer, index, available) {
    const action = node("div", "row-action");
    // Основной склад — не корзина поставщика: позиция уже лежит у нас.
    if (offer.supplier === "main-warehouse") {
      const own = node("button", "btn-add cf-btn cf-btn--ghost", "На складе");
      own.type = "button";
      own.disabled = true;
      own.title = `В наличии: ${fmt(offer.stock || 0)} шт. Оформите списание в CrmFix.`;
      action.appendChild(own);
      return action;
    }
    const added = state.addedOffers.has(index);
    const add = node("button", "btn-add cf-btn cf-btn--ghost", added ? "✓ В корзине" : "В корзину");
    add.type = "button";
    add.dataset.act = "add";
    add.dataset.index = String(index);
    add.disabled = !available || added;
    add.classList.toggle("done", added);
    add.title = added
      ? "Товар уже добавлен — измените количество счётчиком в строке"
      : available ? "Добавить в корзину поставщика" : "Нет в наличии";
    action.appendChild(add);
    return action;
  }

  function buildOfferView(offer, index, mode) {
    const available = offerAvailable(offer);
    const badge = mode === "cards" || mode === "gallery";
    const photo = photoButton(offer.image, offer.name);
    const status = makeOfferStatus(available, badge);
    const price = node("div", "row-price", `${fmt(offer.price)} ₽`);
    const qty = makeOfferQty(offer, index, available);
    const action = makeOfferAction(offer, index, available);

    if (mode === "cards") {
      const card = node("div", "part-card cf-card");
      const photoWrap = node("div", "card-photo");
      photoWrap.appendChild(photo);
      card.appendChild(photoWrap);
      card.appendChild(makeOfferInfo(offer, false));
      const meta = node("div", "card-meta");
      meta.appendChild(status);
      meta.appendChild(makeOfferSupplier(offer));
      meta.appendChild(price);
      card.appendChild(meta);
      const footer = node("div", "card-footer");
      footer.appendChild(qty);
      footer.appendChild(action);
      card.appendChild(footer);
      return card;
    }

    if (mode === "gallery") {
      const tile = node("div", "part-gallery cf-card");
      const photoWrap = node("div", "gallery-photo");
      photoWrap.appendChild(photo);
      const overlay = node("div", "gallery-overlay");
      overlay.appendChild(status);
      overlay.appendChild(price);
      photoWrap.appendChild(overlay);
      tile.appendChild(photoWrap);
      const body = node("div", "gallery-body");
      body.appendChild(makeOfferInfo(offer, true));
      const footer = node("div", "gallery-footer");
      footer.appendChild(qty);
      footer.appendChild(action);
      body.appendChild(footer);
      tile.appendChild(body);
      return tile;
    }

    // list и compact: прежний порядок шести колонок — вёрстка списка не меняется.
    const row = node("div", "part-row cf-card");
    row.appendChild(photo);
    row.appendChild(makeOfferInfo(offer, true));
    row.appendChild(status);
    row.appendChild(price);
    row.appendChild(qty);
    row.appendChild(action);
    return row;
  }

  function renderSearch() {
    syncViewMode();
    searchView.innerHTML = "";

    if (state.searchError) {
      setSearchStatus(state.searchError, "err");
      searchView.appendChild(node("div", "error", state.searchError));
      updateBadges();
      return;
    }
    if (state.searching) {
      setSearchStatus(`Ищу «${state.query}»…`, "", true);
      const waiting = node("div", "empty cf-empty");
      waiting.appendChild(spinnerNode());
      waiting.appendChild(document.createTextNode("Опрашиваю активных поставщиков…"));
      searchView.appendChild(waiting);
      updateBadges();
      return;
    }
    if (!state.query) {
      setSearchStatus("");
      searchView.appendChild(node("div", "hint",
        "Введите название или артикул детали. Плагин опросит всех активных поставщиков и покажет цены — добавлять в корзину можно прямо здесь."));
      updateBadges();
      return;
    }

    const good = state.suppliers.filter((s) => !s.error);
    const bad = state.suppliers.filter((s) => s.error);
    setSearchStatus(
      `«${state.query}»: ${state.offers.length} предложений · ${good.length} из ${state.suppliers.length} поставщиков ответили`,
      bad.length ? "" : "ok"
    );

    if (state.suppliers.length) {
      const summary = node("div", "supplier-summary");
      for (const s of state.suppliers) {
        const count = state.offers.filter((o) => o.supplier === s.parser).length;
        const empty = !s.error && count === 0;
        const chipClass = s.error || empty ? "bad" : "good";
        // «Нет в наличии» — это не недоступный поставщик: склад ответил, но остатка нет.
        const chipText = s.error === "нет в наличии"
          ? `${s.label}: 0 (нет в наличии)`
          : s.error ? `${s.label}: недоступен`
          : empty ? `${s.label}: 0 (нет выдачи)` : `${s.label}: ${count}`;
        summary.appendChild(node("span", `chip cf-chip ${chipClass}`, chipText));
      }
      searchView.appendChild(summary);
    }

    if (!state.offers.length) {
      searchView.appendChild(node("div", "empty cf-empty",
        "Ничего не найдено. Попробуйте артикул, модель телефона или более короткий запрос."));
      for (const s of bad) searchView.appendChild(node("div", "supplier-error", `${s.label}: ${s.error}`));
      updateBadges();
      return;
    }

    const offers = sortOffers(state.offers.filter((o) => matchesFilters(o, o.price)));
    const head = node("div", "list-head");
    const label = node("span");
    label.appendChild(node("strong", null, String(offers.length)));
    label.appendChild(document.createTextNode(` из ${state.offers.length} предложений после фильтров`));
    head.appendChild(label);
    const sortLabel = {
      "": "без сортировки",
      "price-asc": "сначала дешёвые",
      "price-desc": "сначала дорогие",
      "name": "по названию"
    }[state.sort] || "без сортировки";
    head.appendChild(node("span", null, `Цена: ${sortLabel}`));
    searchView.appendChild(head);

    if (!offers.length) {
      searchView.appendChild(node("div", "empty cf-empty", "Под выбранные фильтры ничего не подошло. Попробуйте сбросить фильтры."));
    } else {
      const list = node("div", "parts-list " + viewModeClass(state.viewMode));
      for (const offer of offers) {
        const index = state.offers.indexOf(offer);
        list.appendChild(buildOfferView(offer, index, state.viewMode));
      }
      searchView.appendChild(list);
    }

    for (const s of bad) searchView.appendChild(node("div", "supplier-error", `${s.label}: ${s.error}`));
    updateBadges();
  }

  async function addOffer(index, button) {
    const offer = state.offers[index];
    if (!offer || button.disabled) return;
    const qty = offerQtyValue(index, offer);
    if (!offerAvailable(offer)) {
      setSearchStatus("Нет в наличии — добавление невозможно.", "err");
      return;
    }
    setBusy(button, "Добавляю…");
    const res = await send({
      type: "CART_ADD",
      parser: offer.supplier,
      origin: offer.origin,
      offer: {
        name: offer.name,
        price: offer.price,
        href: offer.href || "",
        article: offer.article || "",
        image: offer.image || "",
        productId: offer.productId ?? null,
        productSlug: offer.productSlug || "",
        variantId: offer.variantId ?? offer.firstVariantId ?? null,
        tierPrices: offer.tierPrices || {},
        qty
      }
    });
    if (res && res.ok) {
      state.addedOffers.set(index, qty);
      // Не сбрасываем cartParts целиком: сохраняем оптимистичный/текущий вид и сверяем в фоне.
      state.cartBadge += qty;
      // Мутация CART_ADD уже подтверждена; reconcile — fire-and-forget (debounced/batched),
      // чтобы UI кнопки и подбор не ждали сетевого чтения корзины.
      scheduleCartSync(offer.supplier, offer.origin);
      clearBusy(button, "✓ В корзине", true);
      button.disabled = true;
      setSearchStatus(`Добавлено в корзину: ${offer.supplierLabel || offer.supplier} · ${qty} шт.`, "ok");
    } else {
      clearBusy(button);
      button.disabled = false;
      const message = (res && res.error) || "Не удалось добавить товар в корзину.";
      setSearchStatus(message, "err");
      alert(message);
    }
    updateBadges();
  }

  // ---------- коммерческое предложение ----------
  //
  // Режим «КП» внутри «Маркета». Двухпанельный layout:
  //   слева  — источники позиций (модель, услуги CRM, запчасти),
  //            с фильтром, сортировкой и счётчиками;
  //   справа — состав КП и sticky-итог (не уезжает под скролл).
  // Цена не переизобретается: движок shared/price-calculator.js.
  // Черновик автосохраняется (localStorage); сброс — с подтверждением.

  const KP_STORAGE_KEY = "cfmod-kp-draft-v1";
  const KP_MAIN_WAREHOUSE = "main-warehouse";
  let kpDomBuilt = false;

  function kpApi() {
    return typeof window !== "undefined" ? window.__cfPriceCalculator : null;
  }

  // --- конструктор скидок/маржи из настроек (background/settings.js kpPricing) ---
  let kpPricing = null; // { minMargin, discountTiers } | null (null = значения движка)
  let kpLastCartNote = "";

  function kpPricingTiers() {
    const api = kpApi();
    const fallback = api && Array.isArray(api.PACKAGE_DISCOUNT_TIERS) ? api.PACKAGE_DISCOUNT_TIERS : [[2, 3], [3, 5], [4, 8], [5, 10]].map(([minItems, pct]) => ({ minItems, discount: pct / 100 }));
    const src = kpPricing && Array.isArray(kpPricing.discountTiers) && kpPricing.discountTiers.length ? kpPricing.discountTiers : fallback;
    return src.map((tier) => ({ minItems: Number(tier.minItems) || 1, discount: Number(tier.discount) || 0 })).sort((a, b) => a.minItems - b.minItems);
  }

  /** Аргументы для packageQuote: передаём только заданные, иначе движок берёт свои значения. */
  function kpPricingArgs() {
    const args = {};
    if (kpPricing && typeof kpPricing.minMargin === "number" && Number.isFinite(kpPricing.minMargin)) args.minMargin = kpPricing.minMargin;
    if (kpPricing && Array.isArray(kpPricing.discountTiers) && kpPricing.discountTiers.length) args.discountTiers = kpPricing.discountTiers;
    return args;
  }

  /** Режим формирования цены позиции: smart (гибкий движок) | legacy (androidModulePrice). */
  function kpPricingMode() {
    return kpPricing && kpPricing.pricingMode === "legacy" ? "legacy" : "smart";
  }

  /** Правила движка kpLinePrice из kpPricing.lineRules. */
  function kpLineRules() {
    return kpPricing && kpPricing.lineRules && typeof kpPricing.lineRules === "object" ? kpPricing.lineRules : {};
  }

  function kpNormalizePricing(value) {
    if (!value || typeof value !== "object") return null;
    const minMarginRaw = Number(value.minMargin);
    const tiers = Array.isArray(value.discountTiers)
      ? value.discountTiers.map((tier) => ({ minItems: Math.max(1, Math.floor(Number(tier && tier.minItems) || 0)), discount: Math.min(Math.max(Number(tier && tier.discount) || 0, 0), 0.95) })).filter((tier) => tier.minItems >= 1).sort((a, b) => a.minItems - b.minItems)
      : null;
    return {
      minMargin: Number.isFinite(minMarginRaw) ? Math.min(Math.max(minMarginRaw, 0), 0.95) : (kpApi() && typeof kpApi().MIN_PACKAGE_MARGIN === "number" ? kpApi().MIN_PACKAGE_MARGIN : 0.25),
      discountTiers: tiers && tiers.length ? tiers : null,
      pricingMode: value.pricingMode === "legacy" ? "legacy" : "smart",
      lineRules: value.lineRules && typeof value.lineRules === "object" ? value.lineRules : {}
    };
  }

  /** Загрузить kpPricing из chrome.storage и пересчитать. */
  async function kpLoadPricing() {
    try {
      // kpPricing — глобальные правила цены. Через background GET_STATE (chrome.storage)
      // И с сервера CFMod /api/kp-pricing (не настраивать на каждом рабочем компьютере):
      // сервер — источник правды, локальное значение — fallback.
      const res = await send({ type: "GET_STATE" });
      const s = (res && res.settings) || {};
      let raw = s.kpPricing;
      try {
        const server = await send({ type: "KP_PRICING_GET" }); // background → CFMod-сервер /api/kp-pricing
        if (server && server.ok && server.kpPricing != null) raw = server.kpPricing; // сервер приоритетнее
      } catch (_) { /* сервер недоступен — оставляем локальное */ }
      kpPricing = kpNormalizePricing(raw);
    } catch (_) { kpPricing = null; }
    kpRecompute(); // пересчёт ВСЕХ позиций по новым правилам
    if (kpEnsure().open && kpView) kpRender();
  }

  // --- сохранность черновика (P2.1) ---------------------------------------

  function kpStorage() {
    try { return typeof window !== "undefined" ? window.localStorage : null; } catch (_) { return null; }
  }

  function kpDefaultFlags() {
    return { complexity: false, risks: false, original: false };
  }

  function kpPersist() {
    const k = kpEnsure();
    const store = kpStorage();
    if (!store) return;
    try {
      store.setItem(KP_STORAGE_KEY, JSON.stringify({
        open: k.open,
        query: k.query,
        model: k.model,
        platform: k.platform,
        services: k.services,
        matches: k.matches,
        selected: Array.from(k.selected),
        lines: k.lines,
        lineSeq: k.lineSeq,
        flags: k.flags
      }));
    } catch (_) { /* приватный режим / переполнение квоты */ }
  }

  function kpClearStorage() {
    const store = kpStorage();
    if (!store) return;
    try { store.removeItem(KP_STORAGE_KEY); } catch (_) { /* noop */ }
  }

  function kpRestore(k) {
    const store = kpStorage();
    if (!store) return;
    let raw = null;
    try { raw = store.getItem(KP_STORAGE_KEY); } catch (_) { return; }
    if (!raw) return;
    let data = null;
    try { data = JSON.parse(raw); } catch (_) { return; }
    if (!data || typeof data !== "object") return;
    k.open = Boolean(data.open);
    k.query = typeof data.query === "string" ? data.query : "";
    k.model = data.model && typeof data.model === "object" ? data.model : null;
    k.platform = data.platform === "apple" ? "apple" : (k.model ? "android" : "");
    k.services = Array.isArray(data.services) ? data.services : [];
    k.matches = Array.isArray(data.matches) ? data.matches : [];
    k.selected = new Set(Array.isArray(data.selected) ? data.selected : []);
    k.lines = Array.isArray(data.lines) ? data.lines : [];
    k.lineSeq = Number(data.lineSeq) || k.lines.length;
    // Совместимость со старым черновиком: флаги могли лежать в data.manual.
    const savedFlags = data.flags && typeof data.flags === "object"
      ? data.flags
      : (data.manual && typeof data.manual === "object" ? data.manual : {});
    k.flags = Object.assign(kpDefaultFlags(), {
      complexity: Boolean(savedFlags.complexity),
      risks: Boolean(savedFlags.risks),
      original: Boolean(savedFlags.original)
    });
    kpRecompute();
  }

  // --- состояние -----------------------------------------------------------

  function kpEnsure() {
    if (!state.kp) {
      state.kp = {
        open: false,
        loading: false,
        error: "",
        // Введённый запрос модели сохраняем, не стираем при перерисовке/ошибке.
        query: "",
        model: null,
        platform: "", // "" | apple | android; "android" только когда модель найдена
        services: [],
        // Совпадения по всему прайсу, когда модель не найдена.
        matches: [],
        selected: new Set(),
        lines: [],
        quote: null,
        lineSeq: 0,
        // Запчасти по модели: ищутся в «Маркете» (поставщики + основной склад).
        parts: [],
        partsLoading: false,
        partsError: "",
        // UI списков источников: фильтр, сортировка.
        filter: "",
        sort: "",
        // Флаги правой колонки: применяются к позициям КП и новым запчастям.
        flags: kpDefaultFlags(),
        // Раскрытые услуги в блоке «Запчасти к услугам».
        openServices: {}
      };
      kpRestore(state.kp);
    }
    return state.kp;
  }

  // --- расчёт пакета -------------------------------------------------------

  function kpLinePrice(line) {
    const price = Number(line && line.price) || 0;
    return price > 0 ? price : 0;
  }

  /**
   * Прозрачная цена Apple-услуги через движок: listPrice (прайс CRM) и cost
   * (себестоимость подцепленных деталей) пересчитываются, затем цена
   * ограничивается applePriceCap. Итог для клиента упирается в потолок прайса,
   * а partCost уменьшает маржу.
   */
  function kpAppleServiceInfo(service) {
    const api = kpApi();
    const cap = api ? api.applePriceCap(service) : (Number(service.price) || 0);
    const listPrice = Number(service.price) || 0;
    const cost = Number(service.partCost) || 0;
    const flags = service.flags || kpCurrentFlags();
    if (api && typeof api.kpLinePriceInfo === "function") {
      return api.kpLinePriceInfo({
        apple: true,
        type: "",
        kind: "service",
        listPrice,
        cost,
        appleCap: cap || 0,
        flags
      }, kpLineRules());
    }
    return { price: cap || listPrice, cost, multiplier: 1, flagFactor: 1, added: 0, cap: cap || null };
  }

  function kpItems() {
    const k = kpEnsure();
    const lines = k.lines.map((line) => ({
      name: line.name,
      price: kpLinePrice(line),
      cost: Number(line.cost) || 0
    }));
    if (k.platform === "apple") {
      const services = k.services
        .filter((service) => k.selected.has(service.id))
        .map((service) => {
          const info = kpAppleServiceInfo(service);
          return { name: service.name, price: info.price || 0, cost: Number(service.partCost) || 0 };
        })
        .filter((item) => item.price > 0);
      return [...services, ...lines];
    }
    return lines;
  }

  /** Строка с фиксированной ценой из прайса: её не пересчитываем. */
  function kpLinePriceLocked(line) {
    return Boolean(line && (
      line.locked ||
      line.source === "price-list" ||
      line.priceSource === "price-list"
    ));
  }

  /** Пересчитать ВСЁ: цены каждой позиции по текущим правилам + пакетную скидку/маржу. */
  function kpRepriceLines() {
    const k = kpEnsure();
    // Пересчитываем все позиции, которые не являются фиксированной строкой
    // прайса. В частности, строка, ставшая service после подцепки запчасти,
    // обязана пересчитаться при изменении множителей/флагов.
    for (const line of k.lines) {
      if (kpLinePriceLocked(line)) continue;
      kpRecomputeLinePrice(line);
    }
  }

  function kpRecompute() {
    const k = kpEnsure();
    const api = kpApi();
    kpRepriceLines(); // смена множителей/порогов в настройках сразу меняет цену всех позиций
    k.quote = api ? api.packageQuote(kpItems(), kpPricingArgs()) : null;
  }

  /** Единая точка после любого изменения: пересчёт + автосохранение + перерисовка. */
  function kpChanged() {
    kpRecompute();
    kpPersist();
    kpRender();
  }

  /** Текущие флаги правой колонки. */
  function kpCurrentFlags(k) {
    const kk = k || kpEnsure();
    const src = kk.flags || {};
    return {
      complexity: Boolean(src.complexity),
      risks: Boolean(src.risks),
      original: Boolean(src.original)
    };
  }

  /** Применить флаги ко всем пересчитываемым позициям и Apple-услугам. */
  function kpApplyFlags(flags) {
    const k = kpEnsure();
    k.flags = Object.assign(kpDefaultFlags(), flags || {});
    const next = kpCurrentFlags(k);
    for (const line of k.lines) {
      if (kpLinePriceLocked(line)) continue; // фикс-цена прайса не меняется
      line.flags = Object.assign({}, next);
      kpRecomputeLinePrice(line);
    }
    if (k.platform === "apple") {
      for (const service of k.services) {
        if (k.selected.has(service.id)) service.flags = Object.assign({}, next);
      }
    }
  }

  // --- поиск модели --------------------------------------------------------

  async function kpSearchModel() {
    const k = kpEnsure();
    const input = kpView.querySelector(".kp-model-input");
    const query = String((input ? input.value : k.query) || k.query || "").trim();
    k.query = query;
    if (query.length < 2) {
      k.error = "Введите модель (минимум 2 символа).";
      kpRenderModel(k); // ввод НЕ стираем
      kpPersist();
      return;
    }
    k.loading = true;
    k.error = "";
    kpRenderModel(k);
    const res = await send({ type: "PRICE_LIST", model: query });
    k.loading = false;
    if (!res || !res.ok) {
      k.error = (res && res.error) || "Не удалось получить прайс-лист.";
      kpRenderModel(k); // запрос остаётся в поле
      kpPersist();
      return;
    }
    k.model = res.model || null;
    // Платформа честная: android только если модель найдена; не подменяем на android при matches.
    k.platform = k.model ? (res.platform === "apple" ? "apple" : "android") : "";
    k.services = Array.isArray(res.services) ? res.services : [];
    k.matches = Array.isArray(res.matches) ? res.matches : [];
    k.selected = new Set();
    k.lines = [];
    k.parts = [];
    k.partsError = "";
    k.quote = null;
    k.filter = "";
    k.openServices = {};
    kpRecompute();
    kpRender();
    kpPersist();
    // КП собирается из запчастей под модель: ищем их сразу после выбора модели.
    if (k.model) void kpSearchParts();
  }

  /** Сменить/сбросить модель без потери уже собранных позиций. */
  function kpClearModel() {
    const k = kpEnsure();
    k.model = null;
    k.platform = "";
    k.services = [];
    k.parts = [];
    k.partsError = "";
    k.selected = new Set();
    k.filter = "";
    k.openServices = {};
    kpRecompute();
    kpRender();
    kpPersist();
  }

  // --- запчасти из «Маркета» ----------------------------------------------

  async function kpSearchParts() {
    const k = kpEnsure();
    if (!k.model || k.partsLoading) return;
    k.partsLoading = true;
    k.partsError = "";
    kpRenderSources(k);
    const res = await send({ type: "SEARCH_PARTS", query: k.model.name });
    k.partsLoading = false;
    if (!res || !res.ok) {
      k.partsError = (res && res.error) || "Не удалось найти запчасти.";
      kpRenderSources(k);
      return;
    }
    // Не режем список: фильтр — только на уровне отображения.
    k.parts = Array.isArray(res.offers) ? res.offers : [];
    if (!k.parts.length) k.partsError = "Запчасти по модели не найдены.";
    kpRenderSources(k);
  }

  /** Тип модульного ремонта по названию запчасти для Android-калькулятора. */
  function kpPartType(name) {
    const text = String(name || "").toLocaleLowerCase("ru-RU");
    // клей/проклейка/скотч — отдельный материал, не запчасть из типа
    if (/клей|проклейк|силикон|скотч/.test(text)) return "";
    if (/диспле|экран|lcd|oled|тачскрин|матриц|видео.?панель/.test(text)) return "Дисплей";
    if (/аккум|акб|батар/.test(text)) return "Аккумулятор";
    if (/шлейф|плата|коннектор|разъем/.test(text)) return "Шлейф плата";
    return "";
  }

  /** Ключевое слово запчасти для услуги (подбор «к услугам»). */
  function kpServiceKeyword(name) {
    const t = String(name || "").toLocaleLowerCase("ru-RU").replace(/ё/g, "е");
    // «Восстановление влагозащиты» → скотч; точнее по контексту (дисплей vs задняя крышка).
    if (/влагозащит|водонепроницаем|водозащит/.test(t)) return kpWaterproofKeyword(t);
    if (/проклейк|клей/.test(t)) return "клей проклейк силикон скотч"; // услуга проклейки/клея
    if (/диспле|экран|lcd|oled|тачскрин|матриц|видео.?панель|жк/.test(t)) return "дисплей экран";
    if (/аккум|акб|батар/.test(t)) return "аккумулятор акб";
    if (/шлейф/.test(t)) return "шлейф";
    if (/коннектор|разъем/.test(t)) return "коннектор разъем";
    if (/датчик/.test(t)) return "датчик";
    if (/кнопк/.test(t)) return "кнопка";
    if (/плата/.test(t)) return "плата";
    if (/камер/.test(t)) return "камера";
    if (/динамик|динамик/.test(t)) return "динамик";
    if (/микрофон/.test(t)) return "микрофон";
    return "";
  }

  /**
   * «Восстановление влагозащиты» → СКОТЧ. Точный подбор по контексту услуги:
   *  - дисплей/экран → «Скотч дисплея» / «Скотч для защиты/очистки LCD дисплеев»;
   *  - задняя крышка/крышка iPhone → «Скотч задней крышки» / «Скотч проклейка задней крышки водонепроницаемая» / «Скотч сборки водонепроницаемый».
   *  (названия сверены по поставщикам: liberti/moba/mlservice/partsdirect + свой склад).
   */
  function kpWaterproofKeyword(t) {
    const display = /диспле|экран|lcd|oled|матриц|тачскрин/.test(t);
    const cover = /крышк|задн|cover|back/.test(t);
    if (cover && !display) return 'скотч задней крышки водонепроницаемая'; // скотч задней крышки (iPhone/задняя панель)
    // по умолчанию для «Восстановление влагозащиты»: СКОТЧ ДИСПЛЕЯ
    return 'скотч дисплея экран lcd';                                // скотч дисплея
  }

  /** Тип запчасти, нужной для услуги (для сопоставления с предложениями). */
  function kpServicePartType(serviceName) {
    return kpPartType(serviceName);
  }

  function kpNormText(value) {
    return String(value || "").toLocaleLowerCase("ru-RU").replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  }

  /** Предложение поставщика подходит к услуге? (тип + ключевое слово + общие слова) */
  function kpOfferMatchesService(offer, serviceName) {
    const svc = kpNormText(serviceName);
    const off = kpNormText(offer && offer.name);
    if (!svc || !off) return false;
    // 1) совпадение выведенного типа запчасти
    const sType = kpServicePartType(serviceName);
    const oType = kpPartType(offer.name);
    if (sType && oType && sType === oType) return true;
    // 2) ключевые слова услуги встречаются в названии запчасти
    const kw = kpServiceKeyword(serviceName);
    if (kw) {
      for (const token of kw.split(" ")) if (token.length >= 3 && off.includes(token)) return true;
    }
    // 3) общие значимые слова
    const svcTokens = svc.split(" ").filter((token) => token.length >= 4 && !/замен|ремонт|проклейк|услуг/.test(token));
    return svcTokens.some((token) => off.includes(token));
  }

  /** Запчасти поставщиков, подобранные к конкретной услуге. */
  function kpMatchPartsForService(serviceName, parts) {
    return (Array.isArray(parts) ? parts : []).filter((offer) => kpOfferMatchesService(offer, serviceName));
  }

  /** Услуга из общего прайса, когда модель не определилась. */
  function kpAddMatch(match) {
    const k = kpEnsure();
    const price = Number(match && match.price) || 0;
    if (!(price > 0)) return;
    k.lineSeq += 1;
    k.lines.push({
      id: `kp-${k.lineSeq}`,
      kind: "service",
      source: "price-list",
      type: "",
      name: [match.modelName, match.name].filter(Boolean).join(" · "),
      listPrice: price,
      cost: Number(match.partCost) || 0,
      price,
      flags: kpCurrentFlags(k)
    });
    kpChanged();
  }

  function kpAddPart(offer) {
    const k = kpEnsure();
    if (!offer) return;
    const api = kpApi();
    const cost = Number(offer.price) || 0;
    const type = kpPartType(offer.name);
    const flags = kpCurrentFlags(k);
    // Android: цена по движку КП, если тип узнан. Apple: выше прайса
    // поднимать нельзя, поэтому берём цену запчасти как есть.
    const smart = kpPricingMode() === "smart" && api && typeof api.kpLinePrice === "function";
    let priceInfo = null;
    let price;
    if (k.platform === "android" && api && type) {
      if (smart) {
        priceInfo = api.kpLinePriceInfo ? api.kpLinePriceInfo({ type, cost, kind: "module", ...flags }, kpLineRules()) : null;
        price = priceInfo ? priceInfo.price : api.kpLinePrice({ type, cost, kind: "module", ...flags }, kpLineRules());
      } else {
        price = api.androidModulePrice({ type, cost }); // legacy-режим
      }
    } else {
      price = cost;
    }
    if (!(price > 0)) return;
    k.lineSeq += 1;
    k.lines.push({
      id: `kp-${k.lineSeq}`,
      kind: "part",
      source: offer.warehouseId || offer.parser || offer.supplier || "market",
      type,
      name: offer.name,
      partPrice: cost,
      listPrice: cost,
      cost,
      price,
      priceInfo,
      flags,
      meta: [offer.supplierLabel || offer.supplier || "", offer.warehouseName || ""].filter(Boolean).join(" · ")
    });
    kpChanged();
  }

  // --- удаление / безопасный сброс ----------------------------------------

  function kpRemoveLine(id) {
    const k = kpEnsure();
    k.lines = k.lines.filter((line) => line.id !== id);
    kpChanged();
  }

  /** Безопасный сброс: подтверждение + очистка автосохранённого черновика. */
  let kpResetArmed = false;
  let kpResetTimer = null;

  /** Безопасный сброс: двойное подтверждение (как «Оформить заказ»), без нативных диалогов. */
  function kpSafeReset() {
    const k = kpEnsure();
    const hasWork = k.lines.length || k.selected.size || k.model || k.query;
    if (!hasWork) { kpDoReset(); return; }
    const btn = kpView ? kpView.querySelector(".kp-reset") : null;
    if (!kpResetArmed) {
      kpResetArmed = true;
      if (btn) { btn.textContent = "Нажмите ещё раз — удалить"; btn.classList.add("cf-btn--danger"); }
      if (kpResetTimer) clearTimeout(kpResetTimer);
      kpResetTimer = setTimeout(() => {
        kpResetArmed = false;
        const b = kpView ? kpView.querySelector(".kp-reset") : null;
        if (b) { b.textContent = "Сбросить"; b.classList.remove("cf-btn--danger"); }
      }, 6000);
      return;
    }
    kpDoReset();
  }

  function kpDoReset() {
    const k = kpEnsure();
    const wasOpen = k.open;
    kpResetArmed = false;
    if (kpResetTimer) { clearTimeout(kpResetTimer); kpResetTimer = null; }
    state.kp = null;
    kpDomBuilt = false;
    if (kpView) kpView.innerHTML = "";
    kpClearStorage();
    kpEnsure().open = wasOpen;
    kpRender();
    kpClearStorage(); // сброс не оставляет автосохранённый черновик
  }

  // --- фильтрация / сортировка списков ------------------------------------

  function kpMatch(text, query) {
    const q = String(query || "").trim().toLocaleLowerCase("ru-RU");
    if (!q) return true;
    return String(text || "").toLocaleLowerCase("ru-RU").includes(q);
  }

  function kpSortList(list, sort, nameOf, priceOf) {
    const arr = list.slice();
    const byName = (a, b) => String(nameOf(a) || "").localeCompare(String(nameOf(b) || ""), "ru-RU");
    if (sort === "name") arr.sort(byName);
    else if (sort === "price-asc") arr.sort((a, b) => (priceOf(a) - priceOf(b)) || byName(a, b));
    else if (sort === "price-desc") arr.sort((a, b) => (priceOf(b) - priceOf(a)) || byName(a, b));
    return arr;
  }

  function kpSection(title, count, extra) {
    const section = node("section", "kp-section");
    const head = node("div", "kp-section-title");
    head.appendChild(node("span", null, title));
    if (count != null) head.appendChild(node("span", "kp-count", count));
    if (extra) head.appendChild(extra);
    section.appendChild(head);
    return section;
  }

  // --- DOM-скелет (строится один раз) -------------------------------------

  function kpEnsureDom() {
    if (kpDomBuilt || !kpView) return;
    kpView.innerHTML = "";

    // шапка
    const head = node("div", "kp-head kp-head-sources");
    const headText = node("div");
    headText.appendChild(node("h3", "kp-title", "Коммерческое предложение"));
    headText.appendChild(node("p", "kp-sub",
      "Модель → позиции → итог. Позиции слева, состав и цена всегда справа."));
    head.appendChild(headText);
    const back = node("button", "icon-btn cf-btn cf-btn--ghost kp-back", "✕");
    back.type = "button";
    back.title = "К поиску запчастей";
    back.setAttribute("aria-label", "К поиску");
    back.addEventListener("click", () => { kpEnsure().open = false; kpRender(); kpPersist(); });
    head.appendChild(back);

    // панель источников
    const sources = node("div", "kp-pane kp-pane-sources");

    const steps = node("div", "kp-steps");
    steps.appendChild(node("span", "kp-step", "1 · Модель"));
    steps.appendChild(node("span", "kp-step", "2 · Позиции"));
    steps.appendChild(node("span", "kp-step", "3 · Итог"));
    sources.appendChild(head);
    sources.appendChild(steps);

    // поиск модели
    const modelRow = node("div", "kp-row kp-model-row kp-model-row-source");
    const modelInput = node("input", "cf-input kp-model-input");
    modelInput.type = "search";
    modelInput.placeholder = "Модель, например iPhone 13 или Redmi Note 12";
    modelInput.setAttribute("aria-label", "Модель");
    modelInput.setAttribute("data-focus-key", "kp-model");
    modelInput.autocomplete = "off";
    modelInput.addEventListener("input", () => { kpEnsure().query = modelInput.value; kpPersist(); });
    modelInput.addEventListener("keydown", (e) => { if (e.key === "Enter") void kpSearchModel(); });
    const search = node("button", "cf-btn cf-btn--primary kp-model-search", "Найти");
    search.type = "button";
    search.addEventListener("click", () => void kpSearchModel());
    modelRow.appendChild(modelInput);
    modelRow.appendChild(search);
    sources.appendChild(modelRow);

    sources.appendChild(node("div", "kp-model-area"));
    sources.appendChild(node("div", "kp-error kp-sub", ""));

    // тулбар источников
    const toolbar = node("div", "kp-source-toolbar");
    const filter = node("input", "cf-input kp-filter");
    filter.type = "search";
    filter.placeholder = "Фильтр по списку…";
    filter.setAttribute("aria-label", "Фильтр списка источников");
    filter.setAttribute("data-focus-key", "kp-filter");
    filter.autocomplete = "off";
    filter.addEventListener("input", () => {
      const k = kpEnsure();
      k.filter = filter.value;
      kpRenderSources(k); // перерисовываем только список, фокус не трогаем
    });
    const sort = node("select", "cf-select kp-sort");
    sort.setAttribute("aria-label", "Сортировка");
    for (const [value, label] of [["", "Как есть"], ["name", "По названию"], ["price-asc", "Дешевле"], ["price-desc", "Дороже"]]) {
      const option = node("option", null, label);
      option.value = value;
      sort.appendChild(option);
    }
    sort.addEventListener("change", () => { kpEnsure().sort = sort.value; kpRenderSources(kpEnsure()); });
    const count = node("span", "kp-count kp-source-count", "");
    toolbar.appendChild(filter);
    toolbar.appendChild(sort);
    toolbar.appendChild(count);
    sources.appendChild(toolbar);

    sources.appendChild(node("div", "kp-source-list"));

    // панель итога
    const summary = node("div", "kp-pane kp-pane-summary");
    const sumHead = node("div", "kp-head");
    const sumTitle = node("h4", "kp-title");
    sumTitle.appendChild(document.createTextNode("Состав КП "));
    const linesCount = node("span", "kp-count kp-lines-count", "0");
    sumTitle.appendChild(linesCount);
    sumHead.appendChild(sumTitle);
    summary.appendChild(sumHead);

    // итог + флаги фиксируем сверху (sticky), состав КП — компактно под ними
    const topBlock = node("div", "kp-summary-top");
    topBlock.appendChild(node("div", "kp-summary", ""));
    topBlock.appendChild(kpFlagsPanel()); // галочки под итогом, в правой колонке
    summary.appendChild(topBlock);
    const linesList = node("div", "kp-lines kp-lines-list kp-lines-compact");
    summary.appendChild(linesList);

    const actionsBar = node("div", "kp-actions");
    const reset = node("button", "cf-btn cf-btn--ghost kp-reset", "Сбросить");
    reset.type = "button";
    reset.title = "Очистить черновик КП";
    reset.addEventListener("click", kpSafeReset);
    const toCart = node("button", "cf-btn cf-btn--primary kp-add-cart", "В корзину");
    toCart.type = "button";
    toCart.title = "Добавить подцепленные запчасти в корзину поставщиков (свой склад не включаем)";
    toCart.addEventListener("click", () => void kpAddToCart());
    actionsBar.appendChild(toCart);
    actionsBar.appendChild(reset);
    summary.appendChild(actionsBar);

    kpView.appendChild(sources);
    kpView.appendChild(summary);
    kpDomBuilt = true;
    void kpLoadPricing(); // подтянуть конструктор скидок/маржи из настроек
  }

  /** Флаги «Сложность / Риски / Оригинальная ЗЧ»: применяем к уже собранным строкам. */
  function kpFlagsSync() {
    const k = kpEnsure();
    const read = (selector, fallback) => {
      const el = kpView.querySelector(selector);
      return el ? Boolean(el.checked) : Boolean(fallback);
    };
    const flags = {
      complexity: read(".kp-flag-complexity", k.flags.complexity),
      risks: read(".kp-flag-risks", k.flags.risks),
      original: read(".kp-flag-original", k.flags.original)
    };
    kpApplyFlags(flags);
    kpRecompute(); // пересчёт существующих позиций с новыми флагами
    kpPersist();
    kpRender();
  }

  /** Галочки «Сложность / Риски / Оригинальная ЗЧ» — в правой колонке. */
  function kpFlagsPanel() {
    const k = kpEnsure();
    const flags = node("div", "kp-flags kp-flags-panel");
    flags.setAttribute("aria-label", "Флаги позиции");
    flags.appendChild(node("span", "kp-section-title", "Флаги позиции"));
    for (const [cls, label, key] of [
      ["kp-flag-complexity", "Сложность", "complexity"],
      ["kp-flag-risks", "Риски", "risks"],
      ["kp-flag-original", "Оригинальная ЗЧ", "original"]
    ]) {
      const wrap = node("label");
      const box = node("input", cls);
      box.type = "checkbox";
      box.checked = Boolean(k.flags[key]);
      box.addEventListener("change", kpFlagsSync);
      wrap.appendChild(box);
      wrap.appendChild(document.createTextNode(label));
      flags.appendChild(wrap);
    }
    return flags;
  }

  // --- перерисовка частей --------------------------------------------------

  function kpRender() {
    if (!kpView || !partsView) return;
    const k = kpEnsure();
    kpView.classList.toggle("hidden", !k.open);
    partsView.classList.toggle("hidden", k.open);
    kpRecompute(); // всегда пересчитываем пакет перед показом
    kpUpdateToggle(k);
    if (!k.open) return;
    kpEnsureDom();
    const snap = kpCaptureFocus();
    // восстановим значения статичных полей без пересоздания (не теряем ввод)
    const modelInput = kpView.querySelector(".kp-model-input");
    if (modelInput && modelInput.value !== k.query && root.activeElement !== modelInput) modelInput.value = k.query;
    const filterInput = kpView.querySelector(".kp-filter");
    if (filterInput && filterInput.value !== k.filter && root.activeElement !== filterInput) filterInput.value = k.filter;
    const sortSelect = kpView.querySelector(".kp-sort");
    if (sortSelect && sortSelect.value !== k.sort) sortSelect.value = k.sort;
    kpRenderModel(k);
    kpRenderSources(k);
    kpRenderLines(k);
    kpRenderSummary(k);
    kpRestoreFocus(snap); // восстановить фокус после полной перерисовки
  }

  function kpRenderModel(k) {
    const modelRow = kpView.querySelector(".kp-model-row-source");
    if (modelRow) modelRow.hidden = false; // поиск модели доступен на любой платформе
    const area = kpView.querySelector(".kp-model-area");
    const errorEl = kpView.querySelector(".kp-error.kp-sub");
    const searchBtn = kpView.querySelector(".kp-model-search");
    if (searchBtn) { searchBtn.disabled = k.loading; searchBtn.textContent = k.loading ? "Ищу…" : "Найти"; }
    if (errorEl) { errorEl.textContent = k.error || ""; errorEl.hidden = !k.error; }
    if (!area) return;
    area.innerHTML = "";
    if (k.model) {
      const chip = node("div", "kp-model-chip");
      chip.appendChild(node("span", null, k.model.name));
      const clear = node("button", "cf-btn cf-btn--ghost kp-clear-model", "сменить");
      clear.type = "button";
      clear.title = "Выбрать другую модель";
      clear.addEventListener("click", kpClearModel);
      chip.appendChild(clear);
      area.appendChild(chip);
      const platform = node("div", "kp-platform",
        k.platform === "apple" ? "Apple · цена не выше прайса CRM" : "Android · цена по таблице калькулятора");
      area.appendChild(platform);
    } else if (k.matches.length) {
      area.appendChild(node("p", "kp-sub", "Модель не найдена. Выберите похожую услугу ниже."));
    }
    kpUpdateCounts(k);
  }

  /** Цена услуги в списке источников: Apple ограничен прайсом, Android — цена прайса. */
  function kpServicePrice(service, platform, api) {
    if (platform === "apple") {
      const cap = api ? api.applePriceCap(service) : Number(service.price);
      return Number(cap) || Number(service.price) || 0;
    }
    return Number(service.price) || 0;
  }

  function kpRenderSources(k) {
    const list = kpView.querySelector(".kp-source-list");
    if (!list) return;
    const pane = kpView.querySelector(".kp-pane-sources");
    const scroll = pane ? pane.scrollTop : 0;
    const snap = kpCaptureFocus();
    const api = kpApi();
    const filter = k.filter || "";
    list.innerHTML = "";

    let totalAll = 0;

    // --- подбор по всему прайсу (модель не найдена) ---
    if (!k.model && k.matches.length) {
      let items = k.matches.filter((m) => kpMatch(`${m.modelName || ""} ${m.name || ""}`, filter));
      items = kpSortList(items, k.sort, (m) => m.name, (m) => Number(m.price) || 0);
      totalAll += items.length;
      const section = kpSection("Похожие услуги по прайсу", String(items.length));
      const listBox = node("div", "kp-list");
      items.forEach((match, index) => {
        const item = node("div", "kp-item");
        const name = node("span", "name", `${match.modelName || "Модель"} · ${match.name}`);
        name.appendChild(node("span", "kp-meta", `цена ${fmt(match.price)} ₽${Number(match.partCost) ? ` · себес. ${fmt(match.partCost)} ₽` : ""}`));
        item.appendChild(name);
        const add = node("button", "cf-btn cf-btn--ghost", "В КП");
        add.type = "button";
        add.setAttribute("data-focus-key", `kp-match-${index}`);
        add.addEventListener("click", () => kpAddMatch(match));
        item.appendChild(add);
        listBox.appendChild(item);
      });
      if (!items.length) listBox.appendChild(node("div", "kp-empty", "Ничего не найдено по фильтру"));
      section.appendChild(listBox);
      list.appendChild(section);
    }

    // --- услуги CRM: Apple и Android ---
    if (k.model && k.services.length) {
      let services = k.services.filter((s) => kpMatch(s.name, filter));
      services = kpSortList(services, k.sort, (s) => s.name, (s) => kpServicePrice(s, k.platform, api));
      totalAll += services.length;

      const extra = node("span", "kp-toolbar-actions");
      const allBtn = node("button", "cf-btn cf-btn--ghost kp-select-all", "Выбрать всё");
      allBtn.type = "button";
      allBtn.addEventListener("click", () => { services.forEach((s) => k.selected.add(s.id)); kpChanged(); });
      const clearBtn = node("button", "cf-btn cf-btn--ghost kp-select-clear", "Снять");
      clearBtn.type = "button";
      clearBtn.addEventListener("click", () => { services.forEach((s) => k.selected.delete(s.id)); kpChanged(); });
      extra.appendChild(allBtn); extra.appendChild(clearBtn);

      const section = kpSection("Услуги CRM", `${services.length} · выбрано ${k.selected.size}`, extra);
      const listBox = node("div", "kp-list");
      for (const service of services) {
        const price = kpServicePrice(service, k.platform, api);
        const cap = k.platform === "apple" ? (api ? api.applePriceCap(service) : Number(service.price)) : 0;
        const checked = k.selected.has(service.id);
        const item = node("label", `kp-item kp-item-check${checked ? " is-selected" : ""}`);
        const box = node("input");
        box.type = "checkbox";
        box.checked = checked;
        box.setAttribute("data-focus-key", `kp-svc-${service.id}`);
        box.setAttribute("aria-label", service.name);
        box.addEventListener("change", () => {
          const kk = kpEnsure();
          if (!kk.openServices) kk.openServices = {};
          const ref = kk.platform === "apple" ? `apple:${service.id}` : `svc:${service.id}`;
          if (box.checked) {
            kk.selected.add(service.id);
            kk.openServices[ref] = true; // раскрыть «Запчасти к услуге»
            const line = kk.lines.find((l) => l.serviceId === service.id);
            if (line) kk.openServices[`line:${line.id}`] = true;
          } else {
            kk.selected.delete(service.id);
          }
          kpChanged();
        });
        item.appendChild(box);
        const name = node("span", "name", service.name);
        if (service.warranty) name.appendChild(node("span", "kp-meta", `гарантия ${service.warranty} дн.`));
        item.appendChild(name);
        item.appendChild(node("span", "price", `${fmt(price)} ₽`));
        if (k.platform === "apple" && cap && cap < service.price) item.appendChild(node("span", "cap", `прайс ${fmt(service.price)}`));
        listBox.appendChild(item);
      }
      if (!services.length) listBox.appendChild(node("div", "kp-empty", "Ничего не найдено по фильтру"));
      section.appendChild(listBox);
      list.appendChild(section);
    }

    // --- запчасти по поставщикам, подобранные К УСЛУГАМ в КП ---
    kpRenderServiceParts(k, list);

    // --- запчасти по модели (Маркет + свой склад) ---
    if (k.model) {
      const findBtn = node("button", "cf-btn", k.partsLoading ? "Ищу запчасти…" : "Найти запчасти по модели");
      findBtn.type = "button";
      findBtn.disabled = k.partsLoading;
      findBtn.addEventListener("click", () => void kpSearchParts());
      const section = kpSection("Запчасти по модели", k.parts.length ? `${k.parts.length}` : "", findBtn);

      let parts = k.parts.filter((offer) => kpMatch(`${offer.name || ""} ${offer.supplierLabel || ""} ${offer.supplier || ""}`, filter));
      parts = kpSortList(parts, k.sort, (o) => o.name, (o) => Number(o.price) || 0);
      totalAll += parts.length;

      if (k.partsError) section.appendChild(node("div", "kp-sub", k.partsError));
      const listBox = node("div", "kp-list");
      const platformNote = k.platform === "apple"
        ? "Apple: добавится по цене поставщика (выше прайса не поднимаем)."
        : "Android: при распознанном типе цена посчитается калькулятором, иначе по цене запчасти.";
      for (const offer of parts) {
        const item = node("div", "kp-item");
        const name = node("span", "name", offer.name);
        const supplier = offer.supplierLabel || offer.supplier || "";
        const where = [supplier, offer.warehouseName || ""].filter(Boolean).join(" · ");
        if (where) name.appendChild(node("span", "kp-meta", where));
        item.appendChild(name);
        item.appendChild(node("span", "price", `${fmt(offer.price)} ₽`));
        const add = node("button", "cf-btn cf-btn--ghost", "В КП");
        add.type = "button";
        add.disabled = !(Number(offer.price) > 0);
        add.addEventListener("click", () => kpAddPart(offer));
        item.appendChild(add);
        listBox.appendChild(item);
      }
      if (k.partsLoading) listBox.appendChild(node("div", "kp-empty", "Ищу запчасти…"));
      else if (!k.parts.length && !k.partsError) listBox.appendChild(node("div", "kp-empty", "Нажмите «Найти запчасти по модели»"));
      else if (k.parts.length && !parts.length) listBox.appendChild(node("div", "kp-empty", "Ничего не найдено по фильтру"));
      section.appendChild(listBox);
      section.appendChild(node("p", "kp-meta kp-hint", platformNote));
      list.appendChild(section);
    }

    const countEl = kpView.querySelector(".kp-source-count");
    if (countEl) countEl.textContent = totalAll ? String(totalAll) : "";

    kpRenderFlags(k);
    if (pane) pane.scrollTop = scroll;
    kpRestoreFocus(snap);
    kpUpdateCounts(k);
  }

  /** Пересчитать цену строки КП с её себестоимостью/типом/флагами. */
  function kpRecomputeLinePrice(line) {
    const api = kpApi();
    if (!api || !line || kpLinePriceLocked(line)) return;
    const kind = line.kind === 'outsource' ? 'outsource' : 'module';
    const flags = line.flags || {};
    const input = { type: line.type || '', cost: Number(line.cost) || 0, kind: kind, complexity: Boolean(flags.complexity), risks: Boolean(flags.risks), original: Boolean(flags.original) };
    if (kpPricingMode() === 'legacy') {
      line.price = kind === 'outsource' ? api.androidOutsourcePrice(line.cost) : api.androidModulePrice({ type: line.type || 'Дисплей', cost: line.cost, complexity: input.complexity, risks: input.risks, original: input.original });
      return;
    }
    if (api.kpLinePriceInfo) {
      line.priceInfo = api.kpLinePriceInfo(input, kpLineRules());
      line.price = line.priceInfo.price;
      return;
    }
    if (api.kpLinePrice) line.price = api.kpLinePrice(input, kpLineRules());
  }

  /** Доступные услуги для подбора запчастей (Apple-выбор, Android-прайс, строки КП). */
  function kpServiceOptions(k) {
    const opts = [];
    if (k.platform === 'apple') {
      for (const svc of k.services.filter((x) => k.selected.has(x.id))) opts.push({ ref: 'apple:' + svc.id, name: svc.name, kind: 'apple' });
      if (!opts.length) {
        for (const svc of k.services) opts.push({ ref: 'apple-avail:' + svc.id, name: svc.name, kind: 'apple-avail' });
      }
    } else {
      // Android: услуги прайса CRM доступны для подцепки запчастей даже без строки КП.
      const lineServiceIds = new Set(k.lines.map((line) => line.serviceId).filter(Boolean));
      for (const svc of k.services) {
        if (lineServiceIds.has(svc.id)) continue; // уже есть строка КП — она ниже
        opts.push({ ref: 'svc:' + svc.id, name: svc.name, kind: 'svc', price: Number(svc.price) || 0 });
      }
    }
    for (const line of k.lines) {
      if (line.kind === 'service' || line.kind === 'module' || line.kind === 'outsource') opts.push({ ref: 'line:' + line.id, name: line.name, kind: 'line' });
    }
    return opts;
  }

  function kpRenderServiceParts(k, list) {
    if (!k.model) return;
    const services = kpServiceOptions(k);
    const parts = Array.isArray(k.parts) ? k.parts : [];
    const section = kpSection('Запчасти к услугам', services.length ? String(services.length) : '');

    // сразу ищем запчасти (по модели), не ждём ручного нажатия
    if (!k.parts.length && !k.partsLoading && !k.partsError) void kpSearchParts();

    if (!services.length) {
      // запчасти всегда показываем, даже если услуга ещё не выбрана
      section.appendChild(node('div', 'kp-empty', 'Выберите услугу (АКБ / Дисплей / проклейка / Восстановление влагозащиты…) — раскройте и выберите запчасть.'));
      list.appendChild(section);
      return;
    }

    // --- сами услуги = КОЛЛАПС (<details>): выбрал → раскрыл → выбрал ЗЧ ---
    // никакого отдельного dropdown; одна раскрытая услуга, меньше места.
    if (!k.openServices) k.openServices = {};
    for (const svc of services) {
      const serviceName = svc.name;
      // Только основной склад исключаем; наличие в КП не фильтруем.
      const matched = kpMatchPartsForService(serviceName, parts).filter((offer) => !kpIsMainWarehouse(offer));
      const ref = svc.ref;

      const item = node('details', 'kp-service-item kp-service-parts');
      item.setAttribute('data-service-ref', ref);
      if (k.openServices[ref]) item.open = true; // запоминаем раскрытие

      const summaryEl = node('summary', 'kp-service-summary');
      summaryEl.appendChild(node('span', 'kp-service-name', serviceName || 'Услуга'));
      summaryEl.appendChild(node('span', 'kp-count', matched.length ? 'подобрано ' + matched.length : 'запчасть не найдена'));
      item.appendChild(summaryEl);

      item.addEventListener('toggle', () => { const kk = kpEnsure(); if (!kk.openServices) kk.openServices = {}; kk.openServices[ref] = item.open; });

      if (k.partsLoading) item.appendChild(node('div', 'kp-empty', 'Ищу запчасти…'));
      if (matched.length) {
        const listBox = node('div', 'kp-list');
        for (const offer of matched) { // все подобранные детали, без обрезки
          const it = node('div', 'kp-item');
          const name = node('span', 'name', offer.name);
          const where = [offer.supplierLabel || offer.supplier || '', offer.warehouseName || ''].filter(Boolean).join(' · ');
          if (where) name.appendChild(node('span', 'kp-meta', where));
          it.appendChild(name);
          it.appendChild(node('span', 'kp-price', fmt(offer.price) + ' ₽'));
          const add = node('button', 'cf-btn cf-btn--primary', '+ в себес. услуги');
          add.type = 'button';
          add.title = 'Добавить запчасть в себестоимость услуги (не отдельной позицией)';
          add.disabled = !(Number(offer.price) > 0); // наличие НЕ фильтруем; игнорируем только основной склад
          add.addEventListener('click', () => kpAddPartToService(ref, offer));
          it.appendChild(add);
          listBox.appendChild(it);
        }

        item.appendChild(listBox);
      } else if (!k.partsLoading) {
        item.appendChild(node('div', 'kp-empty', 'Подходящие запчасти по поставщикам не найдены. Можно добавить вручную.'));
      }
      section.appendChild(item);
    }
    list.appendChild(section);
  }

  /** Основной склад CrmFix: позиция уже наша, в корзину поставщика НЕ добавляем. */
  function kpIsMainWarehouse(offer) {
    const p = String((offer && (offer.supplier || offer.parser || offer.source)) || '');
    return p === KP_MAIN_WAREHOUSE;
  }

  /** Запись детали, подцепленной к услуге (деталь + поставщик + цена + склад). */
  function kpPartRecord(offer) {
    return {
      name: offer.name || '',
      price: Number(offer.price) || 0,
      cost: Number(offer.price) || 0,
      supplier: offer.supplier || offer.parser || '',
      supplierLabel: offer.supplierLabel || offer.supplier || offer.parser || '',
      origin: offer.origin || '',
      warehouseId: offer.warehouseId ?? null,
      warehouseName: offer.warehouseName || '',
      source: offer.source || '',
      mainWarehouse: kpIsMainWarehouse(offer),
      href: offer.href || '',
      article: offer.article || '',
      image: offer.image || '',
      productId: offer.productId ?? null,
      productSlug: offer.productSlug || '',
      variantId: offer.variantId ?? offer.firstVariantId ?? null,
      tierPrices: offer.tierPrices || {},
      parser: offer.parser || offer.supplier || ''
    };
  }

  /**
   * Запчасть по поставщику добавляется В СЕБЕСТОИМОСТЬ УСЛУГИ, а не отдельной позицией.
   * Услугу запоминаем + список подцепленных деталей (для раскрытия + корзины).
   * Основной склад исключаем; наличие в КП не проверяем.
   */
  function kpAddPartToService(serviceRef, offer) {
    const k = kpEnsure();
    if (!offer || kpIsMainWarehouse(offer)) return;
    const partCost = Number(offer.price) || 0;
    if (!(partCost > 0)) return;
    const record = kpPartRecord(offer);
    const ref = String(serviceRef || '');
    const flags = kpCurrentFlags(k);

    if (ref.startsWith('apple:') || ref.startsWith('apple-avail:')) {
      const id = ref.slice(ref.indexOf(':') + 1);
      const service = k.services.find((s) => s.id === id);
      if (service) {
        service.partCost = (Number(service.partCost) || 0) + partCost; // в себестоимость услуги
        if (!Array.isArray(service.kpParts)) service.kpParts = [];
        service.kpParts.push(record);
        service.flags = Object.assign({}, flags);
        k.selected.add(id);
        // Apple: цена клиента ограничена прайсом, partCost уменьшает маржу.
        service.priceInfo = kpAppleServiceInfo(service);
      }
    } else if (ref.startsWith('svc:')) {
      const id = ref.slice('svc:'.length);
      const service = k.services.find((s) => s.id === id);
      if (service) {
        let line = k.lines.find((l) => l.serviceId === id);
        if (!line) {
          k.lineSeq += 1;
          line = {
            id: `kp-${k.lineSeq}`,
            kind: 'service',
            source: 'crm-service',
            serviceId: id,
            type: kpPartType(service.name),
            name: service.name,
            listPrice: Number(service.price) || 0,
            cost: Number(service.partCost) || 0,
            price: Number(service.price) || 0,
            flags: Object.assign({}, flags)
          };
          k.lines.push(line); // это строка услуги, а не отдельная позиция запчасти
        }
        line.cost = (Number(line.cost) || 0) + partCost; // запчасть → в себестоимость
        if (!Array.isArray(line.parts)) line.parts = [];
        line.parts.push(record);
        line.flags = Object.assign({}, flags);
        kpRecomputeLinePrice(line);
      }
    } else if (ref.startsWith('line:')) {
      const id = ref.slice('line:'.length);
      const line = k.lines.find((l) => l.id === id);
      if (line) {
        line.cost = (Number(line.cost) || 0) + partCost; // в себестоимость услуги
        if (!Array.isArray(line.parts)) line.parts = [];
        line.parts.push(record);
        line.flags = Object.assign({}, flags);
        if (line.kind === 'part') line.kind = 'service';
        kpRecomputeLinePrice(line);
      }
    }

    kpRecompute();
    kpPersist();
    kpRender();
  }

  /** Детали, подцепленные к услугам КП. */
  function kpLineParts(entry) { return Array.isArray(entry && entry.parts) ? entry.parts : []; }

  /** Все добавленные запчасти, которые надо купить у поставщиков (для корзины из КП). */
  function kpCartParts() {
    const k = kpEnsure();
    const out = [];
    const push = (rec) => { if (rec && !rec.mainWarehouse && !kpIsMainWarehouse(rec)) out.push(rec); }; // игнорируем ТОЛЬКО основной склад
    for (const line of k.lines) kpLineParts(line).forEach(push);
    if (k.platform === 'apple') for (const s of k.services.filter((x) => k.selected.has(x.id))) (Array.isArray(s.kpParts) ? s.kpParts : []).forEach(push);
    return out;
  }

  /** Добавить одну деталь в корзину поставщика (CART_ADD); основной склад пропускаем. */
  async function kpAddOfferToCart(offer) {
    if (!offer || kpIsMainWarehouse(offer)) return false; // с основного склада — уже наша
    // наличие не фильтруем; свой склад пропускаем выше (kpIsMainWarehouse)
    const parser = offer.parser || offer.supplier || '';
    if (!parser) return false;
    const res = await send({
      type: 'CART_ADD',
      parser,
      origin: offer.origin || '',
      offer: {
        name: offer.name, price: offer.price, href: offer.href || '', article: offer.article || '',
        image: offer.image || '', productId: offer.productId ?? null, productSlug: offer.productSlug || '',
        variantId: offer.variantId ?? offer.firstVariantId ?? null, tierPrices: offer.tierPrices || {}, qty: 1
      }
    });
    return Boolean(res && res.ok);
  }

  /** «Добавить в корзину» из КП: все подцепленные запчасти у поставщиков (кроме основного склада). */
  async function kpAddToCart() {
    const parts = kpCartParts();
    let added = 0;
    const touched = new Map();
    // Мутации CART_ADD выполняем последовательно (безопасность/сессии парсеров).
    // Параллельный CART_ADD потенциально опасен для сайтов с cookie/state-сессией корзины,
    // поэтому не включаем без отдельного контракта парсеров.
    for (const rec of parts) {
      if (await kpAddOfferToCart(rec)) {
        added += 1;
        const parser = rec.parser || rec.supplier || '';
        if (parser) touched.set(cartTargetKey(parser, rec.origin || ''), { parser, origin: rec.origin || '' });
      }
    }
    // Один debounced/batched reconcile в фоне (без ожидания в UI-клике, кроме этой async-функции возврата результата).
    if (touched.size) scheduleCartSync([...touched.values()]);
    kpLastCartNote = added ? ('Добавлено в корзину: ' + added) : 'Нет подцепленных запчастей у поставщиков';
    kpRenderSummary(kpEnsure());
    return added;
  }

  /** Обновить галочки правой колонки (панель всегда доступна). */
  function kpRenderFlags(k) {
    const flagsPanel = kpView.querySelector('.kp-flags-panel');
    if (flagsPanel) flagsPanel.hidden = false;
    const c = kpView.querySelector('.kp-flag-complexity'); if (c) c.checked = Boolean(k.flags.complexity);
    const r = kpView.querySelector('.kp-flag-risks'); if (r) r.checked = Boolean(k.flags.risks);
    const o = kpView.querySelector('.kp-flag-original'); if (o) o.checked = Boolean(k.flags.original);
  }

  /** Раскрывающиеся подробности по услуге: деталь + поставщик + цена + склад. */
  function kpRenderDetails(item, parts, heading) {
    if (!Array.isArray(parts) || !parts.length) return;
    const details = node('details', 'kp-line-details');
    details.appendChild(node('summary', 'kp-line-summary', (heading || 'подробности') + ' · ' + parts.length));
    const list = node('div', 'kp-part-list');
    for (const rec of parts) {
      const row = node('div', 'kp-part-detail');
      const name = node('span', 'kp-part-name', rec.name || 'деталь');
      const who = [rec.supplierLabel || rec.supplier || '', rec.warehouseName || ''].filter(Boolean).join(' · ');
      if (who) name.appendChild(node('span', 'kp-meta', who));
      row.appendChild(name);
      row.appendChild(node('span', 'kp-part-price', fmt(rec.price || rec.cost || 0) + ' ₽'));
      list.appendChild(row);
    }
    details.appendChild(list);
    item.appendChild(details);
  }

  function kpRenderLines(k) {
    const box = kpView.querySelector(".kp-lines-list");
    if (!box) return;
    box.innerHTML = "";
    const countEl = kpView.querySelector(".kp-lines-count");
    // счётчик позиций = строки КП + выбранные Apple-услуги
    const appleSelected = k.platform === "apple" ? k.selected.size : 0;
    const totalCount = k.lines.length + appleSelected;
    if (countEl) countEl.textContent = String(totalCount);
    kpUpdateToggle(k);

    if (!k.lines.length && !appleSelected) {
      box.appendChild(node("div", "kp-empty", "Пока пусто. Добавьте услугу или запчасть кнопкой «В КП»."));
      return;
    }

    // выбранные Apple-услуги как строки (read-only, снять — в источнике)
    if (k.platform === "apple") {
      for (const service of k.services.filter((s) => k.selected.has(s.id))) {
        const info = kpAppleServiceInfo(service);
        const item = node("div", "kp-line kp-line-apple");
        const name = node("span", "name", service.name);
        name.appendChild(node("span", "kp-meta", "услуга CRM · снять выбор в источнике"));
        item.appendChild(name);
        item.appendChild(node("span", "cap", `себес. ${fmt(service.partCost || 0)} ₽`));
        item.appendChild(node("span", "sum", `${fmt(info.price || 0)} ₽`));
        const acts = node("span", "kp-acts");
        const un = node("button", "cf-btn cf-btn--ghost", "Снять");
        un.type = "button";
        un.addEventListener("click", () => { k.selected.delete(service.id); kpChanged(); });
        acts.appendChild(un);
        item.appendChild(acts);
        kpRenderDetails(item, Array.isArray(service.kpParts) ? service.kpParts : [], "детали к услуге");
        box.appendChild(item);
      }
    }

    for (const entry of k.lines) {
      const item = node("div", "kp-line");
      const name = node("span", "name", entry.name);
      const meta = [];
      if (entry.kind === "outsource") meta.push("аутсорсинг");
      else if (entry.kind === "part") meta.push("запчасть");
      else if (entry.kind === "service") meta.push("услуга");
      else if (entry.kind === "module") meta.push("модуль");
      if (entry.meta) meta.push(entry.meta);
      if (entry.priceInfo && entry.priceInfo.multiplier != null && entry.priceInfo.cost > 0) {
        const pi = entry.priceInfo;
        const fl = pi.flagFactor && pi.flagFactor !== 1 ? ` ×${Math.round(pi.flagFactor * 100) / 100}флаги` : "";
        meta.push(`×${Math.round(pi.multiplier * 100) / 100}${fl} +${fmt(pi.added || 0)} · себес. ${fmt(pi.cost)}`);
      }
      if (entry.flags && (entry.flags.complexity || entry.flags.risks || entry.flags.original)) {
        const fl = [];
        if (entry.flags.complexity) fl.push("сложность");
        if (entry.flags.risks) fl.push("риски");
        if (entry.flags.original) fl.push("ориг. ЗЧ");
        meta.push(fl.join(", "));
      }
      if (meta.length) name.appendChild(node("span", "kp-meta", meta.join(" · ")));
      item.appendChild(name);
      item.appendChild(node("span", "cap", `себес. ${fmt(entry.cost)} ₽`));
      item.appendChild(node("span", "sum", `${fmt(kpLinePrice(entry))} ₽`));
      const acts = node("span", "kp-acts");
      const del = node("button", "cf-btn cf-btn--ghost", "Удалить");
      del.type = "button";
      del.setAttribute("aria-label", `Удалить «${entry.name}»`);
      del.setAttribute("data-focus-key", `kp-del-${entry.id}`);
      del.addEventListener("click", () => kpRemoveLine(entry.id));
      acts.appendChild(del);
      item.appendChild(acts);
      kpRenderDetails(item, kpLineParts(entry), "детали к услуге");
      box.appendChild(item);
    }
  }

  function kpRenderSummary(k) {
    const box = kpView.querySelector(".kp-summary");
    if (!box) return;
    const quote = k.quote;
    box.innerHTML = "";

    if (!quote || !quote.items) {
      // Не скрываем итог при 0 — показываем пустое состояние.
      box.appendChild(node("div", "kp-breakdown", "Позиций: 0"));
      const total = node("div", "total", "Итого: 0 ₽"); box.appendChild(total);
      box.appendChild(node("div", "kp-meta", "Добавьте позиции, чтобы увидеть скидку и маржу."));
      return;
    }

    const row = (label, value, cls) => {
      const r = node("div", `kp-breakdown${cls ? ` ${cls}` : ""}`);
      r.appendChild(node("span", "muted", label));
      r.appendChild(node("span", null, value));
      return r;
    };

    box.appendChild(row("Позиций", String(quote.items)));
    box.appendChild(row("Сумма без скидки", `${fmt(quote.sum)} ₽`));
    const discountPct = Math.round(quote.discount * 100);
    box.appendChild(row(`Скидка за комплекс ${discountPct}%`, `−${fmt(Math.max(0, quote.sum - quote.final))} ₽`));
    // прогресс до следующего порога скидки
    const nextTier = kpNextDiscountTier(quote.items);
    if (nextTier) box.appendChild(row(`Ещё ${nextTier.need} поз. → скидка ${nextTier.pct}%`, ""));
    box.appendChild(node("div", "kp-divider"));
    box.appendChild(node("div", "total", `Итого клиенту: ${fmt(quote.final)} ₽`));
    box.appendChild(node("div", "kp-divider"));
    if (quote.feasible) {
      box.appendChild(node("div", "ok", `Маржа ${Math.round(quote.margin * 100)}% · себестоимость ${fmt(quote.cost)} ₽`));
    } else {
      box.appendChild(node("div", "warn",
        `Внимание: при такой себестоимости пакет не даёт минимальную маржу. Мин. итог ${fmt(quote.minFinal)} ₽.`));
    }
    if (kpLastCartNote) box.appendChild(node("div", "kp-meta kp-cart-note", kpLastCartNote));
  }

  /** Следующий порог скидки за количество позиций (из конструктора в настройках). */
  function kpNextDiscountTier(items) {
    const tiers = kpPricingTiers().map((tier) => [tier.minItems, Math.round(tier.discount * 100)]);
    const current = tiers.reduce((acc, [min, pct]) => (items >= min ? Math.max(acc, pct) : acc), 0);
    for (const [min, pct] of tiers) {
      if (items < min && pct > current) return { need: min - items, pct };
    }
    return null;
  }

  // --- сохранение/восстановление фокуса и скролла -------------------------

  function kpCaptureFocus() {
    const active = root.activeElement;
    if (!active || !kpView.contains(active)) return null;
    const key = active.getAttribute("data-focus-key");
    if (!key) return null;
    return {
      key,
      start: typeof active.selectionStart === "number" ? active.selectionStart : null,
      end: typeof active.selectionEnd === "number" ? active.selectionEnd : null
    };
  }

  function kpRestoreFocus(snap) {
    if (!snap) return;
    const el = kpView.querySelector(`[data-focus-key="${CSS.escape(snap.key)}"]`);
    if (!el) return;
    try {
      el.focus();
      if (snap.start != null && typeof el.setSelectionRange === "function") el.setSelectionRange(snap.start, snap.end == null ? snap.start : snap.end);
    } catch (_) { /* noop */ }
  }

  // реагируем на изменение конструктора скидок/маржи в настройках
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes || !changes.settings) return;
      void kpLoadPricing();
    });
  } catch (_) { /* нет chrome.storage в тестовом стенде */ }

  // --- тумблер «КП» --------------------------------------------------------

  function kpLineCount(k) {
    const kk = k || kpEnsure();
    const appleSelected = kk.platform === "apple" ? kk.selected.size : 0;
    return kk.lines.length + appleSelected;
  }

  function kpUpdateToggle(k) {
    const toggle = root.querySelector(".kp-toggle");
    if (!toggle) return;
    const kk = k || kpEnsure();
    toggle.setAttribute("aria-expanded", String(Boolean(kk.open)));
    const badge = toggle.querySelector("[data-role='kp-badge']");
    if (badge) {
      const count = kpLineCount(kk);
      badge.textContent = String(count);
      badge.hidden = count === 0;
    }
  }

  function kpUpdateCounts(k) {
    kpUpdateToggle(k);
    const linesCount = kpView.querySelector(".kp-lines-count");
    if (linesCount) linesCount.textContent = String(kpLineCount(k));
  }

  async function loadCart(button) {
    if (state.cartLoading) return;
    state.cartLoading = true;
    state.cartError = "";
    // Кэш не сбрасываем: пока грузим свежее, показываем прошлое.
    setBusy(button, "Загружаю…");
    try {
      renderCart();
      const res = await send({ type: "CART_ALL" });
      if (res && res.ok) state.cartParts = res.parts || [];
      else state.cartError = (res && res.error) || "Не удалось загрузить корзины.";
    } catch (err) {
      state.cartError = String(err && err.message ? err.message : err);
    } finally {
      // Гарантируем сброс флага и снятие спиннера даже при ошибке/перерисовке.
      state.cartLoading = false;
      clearBusy(button);
      try { renderCart(); } catch (_) { /* узел мог исчезнуть */ }
      markCartUpdated();
    }
  }

  // Единый набор идентификаторов для удаления и смены количества.
  // Разные поставщики ищут строку корзины по разным полям — передаём все сразу.
  function cartOfferPayload(item) {
    return {
      name: item.name,
      productName: item.name,
      price: item.price,
      image: item.image || "",
      id: item.id ?? null,
      productId: item.productId ?? item.id ?? null,
      basketItemId: item.basketItemId ?? item.itemId ?? null,
      cartItemId: item.cartItemId ?? item.basketItemId ?? item.itemId ?? null,
      itemId: item.itemId ?? item.basketItemId ?? null,
      variantId: item.variantId ?? item.variant_id ?? item.firstVariantId ?? null,
      variant_id: item.variant_id ?? item.variantId ?? null,
      article: item.article || item.sku || "",
      sku: item.sku || item.article || "",
      productSlug: item.productSlug || item.slug || "",
      href: item.href || ""
    };
  }

  // Ячейка количества в корзине. Остаток уже проверен на этапе поиска запчастей,
  // поэтому дублирующую подпись «остаток … / остаток уточняется» здесь не показываем —
  // это лишний UI. Ограничение maxQty в stepper остаётся на месте.
  function makeCartQtyCell(item, qtyKey) {
    const wrap = node("div", "offer-qty");
    wrap.appendChild(makeStepper(item, qtyKey));
    if (state.qtyPending.has(qtyKey)) wrap.appendChild(node("span", "qty-pending", "…"));
    return wrap;
  }

  function makeStepper(item, qtyKey) {
    const qty = Number(item.qty) || 1;
    const maxQty = Number(item.maxQty) > 0 ? Number(item.maxQty) : 99;
    const pending = state.qtyPending.has(qtyKey);
    const stepper = node("div", "qty-stepper");
    stepper.dataset.qtyKey = qtyKey;

    const minus = node("button", "cf-btn cf-btn--ghost", "−");
    minus.type = "button";
    minus.dataset.act = "qty-dec";
    minus.dataset.qtyKey = qtyKey;
    minus.title = "Уменьшить количество";
    minus.setAttribute("aria-label", `Уменьшить количество: ${item.name}`);
    minus.disabled = pending || qty <= 1;

    const qtyInput = document.createElement("input");
    qtyInput.type = "number";
    qtyInput.min = "1";
    qtyInput.max = String(maxQty);
    qtyInput.step = "1";
    qtyInput.value = String(qty);
    qtyInput.dataset.act = "qty-input";
    qtyInput.dataset.qtyKey = qtyKey;
    qtyInput.setAttribute("aria-label", `Количество: ${item.name}`);
    qtyInput.disabled = pending;

    const plus = node("button", "cf-btn cf-btn--ghost", "+");
    plus.type = "button";
    plus.dataset.act = "qty-inc";
    plus.dataset.qtyKey = qtyKey;
    plus.title = "Увеличить количество";
    plus.setAttribute("aria-label", `Увеличить количество: ${item.name}`);
    plus.disabled = pending || qty >= maxQty;

    stepper.append(minus, qtyInput, plus);
    return stepper;
  }

  // --- Плоская корзина ------------------------------------------------------

  function renderCart() {
    cartView.innerHTML = "";
    const parts = state.cartParts || [];
    // cartParts === null означает «данных ещё нет» — счётчик после «В корзину» не сбрасываем.
    if (state.cartParts) {
      state.cartBadge = parts.reduce((n, p) => n + ((p.items && p.items.length) || 0), 0);
    }

    if (state.cartLoading) {
      const loading = node("div", "empty cf-empty");
      loading.setAttribute("aria-label", "Загружаю корзины");
      loading.appendChild(spinnerNode());
      cartView.appendChild(loading);
      updateBadges();
      return;
    }
    if (state.cartError) {
      cartView.appendChild(node("div", "error", state.cartError));
      updateBadges();
      return;
    }
    if (!parts.length) {
      cartView.appendChild(node("div", "empty cf-empty", "Нет активных поставщиков в настройках."));
      updateBadges();
      return;
    }

    const errors = parts.filter((p) => p.error);
    for (const p of errors) {
      cartView.appendChild(node("div", "chip cf-chip bad", `${p.label || p.parser}: ${p.error}`));
    }

    // Одна строка на деталь, поставщик — обычная пометка в строке.
    const rows = [];
    for (const part of parts) {
      if (part.error) continue;
      (part.items || []).forEach((item, index) => {
        const row = {
          item,
          part,
          index,
          name: item.name,
          article: item.article,
          supplier: part.parser,
          supplierLabel: part.label,
          price: item.price,
          available: item.available,
          warehouseId: item.warehouseId,
          warehouseName: item.warehouseName || warehouseLabel(part, item)
        };
        if (!matchesFilters(row, item.price)) return;
        rows.push(row);
      });
    }

    if (!rows.length) {
      cartView.appendChild(node("div", "empty cf-empty", parts.some((p) => !p.error && (p.items || []).length)
        ? "Под выбранные фильтры в корзине ничего нет."
        : "Корзина пуста."));
      updateBadges();
      return;
    }

    const head = node("div", "list-head");
    head.appendChild(node("span", null, `${rows.length} позиций в корзине`));
    head.appendChild(node("span", null, "поставщик указан у каждой детали"));
    cartView.appendChild(head);

    let totalQty = 0;
    let totalAmount = 0;
    const bySupplier = new Map();

    const list = node("div", "parts-list");
    for (const { item, part, index } of rows) {
      const qtyKey = `${part.parser}|${part.origin || ""}|${index}`;
      const rowEl = node("div", "part-row cart cf-card");
      rowEl.appendChild(photoButton(item.image, item.name));

      const info = node("div", "part-info");
      info.appendChild(node("div", "part-name", item.name || "Без названия"));
      const meta = node("div", "part-meta");
      if (item.article) meta.appendChild(node("span", null, `арт. ${item.article}`));
      meta.appendChild(node("span", "part-supplier", part.label || part.parser));
      const wh = warehouseLabel(part, item);
      if (wh) meta.appendChild(node("span", "warehouse-badge cf-badge", wh));
      info.appendChild(meta);
      rowEl.appendChild(info);

      const available = item.available !== false && item.canBeOrdered !== false;
      rowEl.appendChild(node("div", `row-status ${available ? "ok" : "bad"}`,
        available ? "в наличии" : "нет в наличии"));
      rowEl.appendChild(node("div", "row-price", `${fmt(item.price)} ₽`));
      rowEl.appendChild(makeCartQtyCell(item, qtyKey));

      const action = node("div", "row-action");
      const remove = node("button", "item-remove cf-btn cf-btn--ghost", "✕");
      remove.type = "button";
      remove.dataset.act = "remove";
      remove.dataset.parser = part.parser;
      remove.dataset.origin = part.origin || "";
      remove.dataset.offer = JSON.stringify(cartOfferPayload(item));
      remove.title = "Удалить из корзины";
      action.appendChild(remove);
      rowEl.appendChild(action);
      list.appendChild(rowEl);

      const qty = Number(item.qty) || 1;
      totalQty += qty;
      totalAmount += qty * (Number(item.price) || 0);
      const key = `${part.parser}|${part.origin || ""}`;
      if (!bySupplier.has(key)) {
        bySupplier.set(key, {
          parser: part.parser,
          origin: part.origin || "",
          label: part.label || part.parser,
          positions: 0,
          warehouseId: String(part.warehouseId || warehouseInfo(part.parser, part.origin)?.selectedId || ""),
          warehouseName: part.warehouseName || ""
        });
      }
      bySupplier.get(key).positions += 1;
    }
    cartView.appendChild(list);

    const totals = node("div", "totals");
    const addRow = (label, value, grand) => {
      const r = node("div", `totals-row${grand ? " grand" : ""}`);
      r.appendChild(node("span", null, label));
      r.appendChild(node("span", null, value));
      totals.appendChild(r);
    };
    addRow("Позиций", String(rows.length));
    addRow("Количество", `${totalQty} шт`);
    addRow("Сумма", `${fmt(totalAmount)} ₽`, true);
    cartView.appendChild(totals);

    // Оформление остаётся ручным: кнопка по поставщику и двойное подтверждение.
    const bar = node("div", "checkout-bar");
    bar.appendChild(node("div", "checkout-title", "Оформить заказ вручную (два нажатия):"));
    const buttons = node("div", "checkout-buttons");
    for (const info of bySupplier.values()) {
      const key = `${info.parser}|${info.origin}`;
      const armed = state.armed === key;
      const button = node("button",
        `btn-checkout cf-btn cf-btn--primary${armed ? " confirm cf-btn--danger" : ""}`,
        armed ? "Подтвердить" : `Оформить · ${info.label}`);
      button.type = "button";
      button.dataset.act = "checkout";
      button.dataset.parser = info.parser;
      button.dataset.origin = info.origin;
      button.dataset.warehouseId = info.warehouseId;
      button.dataset.warehouseName = info.warehouseName;
      button.title = armed
        ? "Нажмите ещё раз, чтобы подтвердить и отправить заказ"
        : `Оформить ${info.positions} поз. у ${info.label}`;
      buttons.appendChild(button);
    }
    bar.appendChild(buttons);
    cartView.appendChild(bar);

    if (state.orderResult) {
      cartView.appendChild(node("div",
        `order-result cf-badge${state.orderResult.error ? " err cf-badge--err" : ""}`,
        state.orderResult.text));
    }
    cartView.appendChild(node("div", "foot-note",
      "Заказ отправляется только после второго нажатия. Изменение количества и удаление — сразу в корзине поставщика."));

    updateBadges();
  }

  function resetFilters() {
    state.parser = "";
    state.category = "";
    state.minPrice = "";
    state.maxPrice = "";
    state.onlyAvailable = false;
    state.sort = "";
    state.warehouseFilter = null;
    syncFilterControls();
    if (state.query) {
      runSearch();
      renderCart();
    } else {
      renderSearch();
      renderCart();
    }
  }

  function disarmOrder() {
    state.armed = null;
    if (state.armTimer) clearTimeout(state.armTimer);
    state.armTimer = null;
  }

  // --- Оптимистичное изменение количества ----------------------------------
  function qtyLocation(key) {
    const pieces = String(key || "").split("|");
    if (pieces.length < 3) return null;
    const index = Number(pieces[pieces.length - 1]);
    const origin = pieces.slice(1, -1).join("|");
    const parser = pieces[0];
    const part = (state.cartParts || []).find(
      (p) => p.parser === parser && (p.origin || "") === origin
    );
    const item = part?.items?.[index];
    return item ? { part, item } : null;
  }

  function setQtyOptimistic(key, newQty, focusInput = false) {
    const loc = qtyLocation(key);
    if (!loc || !Number.isInteger(newQty)) return;
    const maxQty = Number(loc.item.maxQty) > 0 ? Number(loc.item.maxQty) : 99;
    newQty = Math.min(maxQty, Math.max(1, newQty));

    const pending = state.qtyPending.get(key) || { oldQty: Number(loc.item.qty) || 1 };
    if (newQty === Number(loc.item.qty) && !state.qtyPending.has(key)) return;

    loc.item.qty = newQty;
    const gen = (state.qtyGen.get(key) || 0) + 1;
    state.qtyGen.set(key, gen);
    state.qtyPending.set(key, { ...pending, gen });

    if (state.qtyTimers.has(key)) clearTimeout(state.qtyTimers.get(key));
    state.qtyTimers.set(key, setTimeout(() => commitQty(key, gen), 500));

    renderCart();
    if (focusInput) {
      const input = [...cartView.querySelectorAll("input[data-act='qty-input']")]
        .find((el) => el.dataset.qtyKey === key);
      if (input) {
        input.focus();
        input.select();
      }
    }
  }

  async function commitQty(key, gen) {
    state.qtyTimers.delete(key);
    const pending = state.qtyPending.get(key);
    const loc = qtyLocation(key);
    if (!pending || !loc) return;
    // Пока шёл запрос пользователь мог нажать ещё раз — тогда этот ответ уже не актуален.
    if ((state.qtyGen.get(key) || 0) !== gen) return;

    const qty = Number(loc.item.qty) || 1;
    const res = await send({
      type: "CART_QTY",
      parser: loc.part.parser,
      origin: loc.part.origin || "",
      qty,
      offer: cartOfferPayload(loc.item)
    });

    if ((state.qtyGen.get(key) || 0) !== gen) return;
    state.qtyPending.delete(key);
    if (res && res.ok) {
      // Сайт мог ограничить количество остатком — берём фактическое значение.
      const actual = Number(res.qty);
      if (Number.isInteger(actual) && actual > 0) loc.item.qty = actual;
      renderCart();
    } else {
      loc.item.qty = pending.oldQty;
      renderCart();
      const message = (res && res.error) || "Не удалось изменить количество.";
      setSearchStatus(message, "err");
      alert(message);
    }
  }

  function warehouseStatusOf(select) {
    const row = select.closest(".side-warehouse-row");
    return row ? row.querySelector(".side-warehouse-status") : null;
  }

  async function switchWarehouse(select) {
    const { parser, origin } = select.dataset;
    if (!parser) return;
    const warehouseId = select.value || "";
    const warehouseName = select.selectedOptions[0]?.dataset.name || "";
    const key = `${parser}|${origin || ""}`;
    const status = warehouseStatusOf(select);

    if (!warehouseId && !warehouseName) return;
    state.warehouseMessage.delete(key);
    select.disabled = true;
    state.warehouseBusy.add(key);
    if (status) {
      status.classList.remove("hidden", "err");
      status.textContent = "";
      status.appendChild(spinnerNode());
      status.appendChild(document.createTextNode(" Переключаю склад…"));
    }

    try {
      const res = await send({
        type: "SET_WAREHOUSE",
        parser,
        origin,
        warehouseId,
        warehouseName
      });
      if (!res || res.ok === false) {
        throw new Error((res && res.error) || "Не удалось переключить склад.");
      }
      await loadWarehouses();
      await loadCart();
      state.warehouseMessage.set(key, { text: "Склад изменён", ok: true });
    } catch (err) {
      state.warehouseMessage.set(key, {
        text: (err && err.message) || "Не удалось переключить склад.",
        ok: false
      });
    } finally {
      state.warehouseBusy.delete(key);
      // loadWarehouses() перерисовывает сайдбар, пока key ещё в warehouseBusy —
      // поэтому статус оставался «Переключаю склад…» и селект был заблокирован.
      renderSidebar();
    }
  }

  // --- События --------------------------------------------------------------

  root.addEventListener("click", async (e) => {
    const button = e.target.closest("[data-act]");
    const act = button && button.dataset.act;

    if (act === "toggle") {
      setOpen(!state.open);
      return;
    }
    if (act === "close") {
      setOpen(false);
      return;
    }
    if (act === "kp-toggle") {
      const kp = kpEnsure();
      kp.open = !kp.open;
      kpRender();
      kpPersist();
      return;
    }
    if (act === "cart-toggle") {
      setCartOpen(!state.cartOpen);
      return;
    }
    if (act === "cart-close") {
      setCartOpen(false);
      return;
    }
    if (act === "photo") {
      openLightbox(button.dataset.src, button.dataset.title);
      return;
    }
    if (act === "photo-close") {
      closeLightbox();
      return;
    }
    if (act === "search") {
      await runSearch(button);
      return;
    }
    if (act === "refresh") {
      // Обновляем и результаты, и корзину (она теперь в выпадающей панели).
      // Спиннер гарантированно снимается в finally — иначе кнопка ↻ крутится бесконечно.
      setBusy(button, "Обновляю…");
      try {
        // Управляем занятостью сами: не передаём кнопку в loadCart/runSearch,
        // чтобы они не дублировали setBusy/clearBusy на одном элементе.
        await loadCart(null);
        await runSearch(null);
      } catch (_) {
        // loadCart/runSearch сами не бросают, но бережём спиннер.
      } finally {
        clearBusy(button);
      }
      return;
    }
    if (act === "side-section") {
      const id = button.dataset.section || "";
      if (SIDE_SECTION_IDS.indexOf(id) === -1) return;
      // Меняем только свёрнутость: выбранные фильтры и списки не трогаем.
      state.sideSections[id] = !isSectionCollapsed(id);
      syncSideSections();
      return;
    }
    if (act === "category") {
      state.category = button.dataset.category || "";
      renderSearch();
      renderCart();
      return;
    }
    if (act === "supplier") {
      const previous = state.parser;
      // Единственный выбор поставщика — кнопки .side-suppliers [data-act="supplier"].
      state.parser = button.dataset.parser || "";
      if (state.query && previous !== state.parser) {
        await runSearch();
        renderCart();
      } else {
        renderSearch();
        renderCart();
      }
      return;
    }
    if (act === "available") {
      state.onlyAvailable = !state.onlyAvailable;
      syncFilterControls();
      renderSearch();
      renderCart();
      return;
    }
    if (act === "price-max") {
      state.maxPrice = button.dataset.max || "";
      syncFilterControls();
      renderSearch();
      renderCart();
      return;
    }
    if (act === "price-clear") {
      state.minPrice = "";
      state.maxPrice = "";
      syncFilterControls();
      renderSearch();
      renderCart();
      return;
    }
    if (act === "reset-filters") {
      resetFilters();
      return;
    }
    if (act === "open-settings") {
      window.open(chrome.runtime.getURL("options.html"), "_blank", "noopener");
      return;
    }
    if (act === "offer-qty-dec" || act === "offer-qty-inc") {
      const index = Number(button.dataset.index);
      const offer = state.offers[index];
      if (!offer) return;
      const current = offerQtyValue(index, offer);
      await setOfferQty(index, current + (act === "offer-qty-inc" ? 1 : -1));
      return;
    }
    if (act === "qty-dec" || act === "qty-inc") {
      const key = button.dataset.qtyKey;
      const loc = qtyLocation(key);
      if (!loc) return;
      setQtyOptimistic(key, Number(loc.item.qty) + (act === "qty-inc" ? 1 : -1));
      return;
    }
    if (act === "qty-input") {
      // Фактическое значение отправляется из обработчика change.
      return;
    }
    if (act === "add") {
      await addOffer(Number(button.dataset.index), button);
      return;
    }
    if (act === "remove") {
      const { parser, origin, offer: raw } = button.dataset;
      if (!parser || !raw) return;
      let offer;
      try {
        offer = JSON.parse(raw);
      } catch (_) {
        return;
      }
      // 1) Мгновенно убираем позицию локально (optimistic UI), не ждём поставщика.
      const rollback = cartOptimisticRemove(parser, origin || "", raw);
      renderCart();
      // 2) Реальное удаление у поставщика — в фоне, интерфейс не блокируем.
      // 3) Отдельная реконсиляция (scheduleCartSync → cartSync) после удаления.
      void cartRemoveInBackground(parser, origin || "", offer, raw, rollback);
      return;
    }
    if (act === "checkout") {
      const { parser, origin } = button.dataset;
      if (!parser) return;
      const key = `${parser}|${origin || ""}`;

      if (state.armed !== key) {
        disarmOrder();
        state.armed = key;
        state.orderResult = null;
        button.textContent = "Подтвердить";
        button.classList.add("confirm", "cf-btn--danger");
        button.title = "Нажмите ещё раз, чтобы подтвердить и отправить заказ";
        state.armTimer = setTimeout(() => {
          disarmOrder();
          renderCart();
        }, 6000);
        return;
      }

      disarmOrder();
      setBusy(button, "Оформляю…");
      button.classList.remove("confirm", "cf-btn--danger");
      const res = await send({
        type: "ORDER_PLACE",
        parser,
        origin,
        confirm: true,
        warehouseId: button.dataset.warehouseId || undefined,
        warehouseName: button.dataset.warehouseName || undefined
      });
      clearBusy(button);
      if (res && res.ok) {
        state.orderResult = { text: res.message || "Заказ оформлен.", error: false };
        await loadCart();
      } else {
        state.orderResult = { text: (res && res.error) || "Не удалось оформить заказ.", error: true };
        renderCart();
      }
    }
  });

  // Переключатель вида — отдельный слушатель: основной data-act-делегат выше
  // не меняется, а новые кнопки не влияют на корзину, qty и лайтбокс.
  // Повторный клик по активному режиму ничего не перерисовывает.
  root.addEventListener("click", (e) => {
    const button = e.target.closest && e.target.closest("[data-act='view-mode']");
    if (!button || !root.contains(button)) return;
    const mode = normalizeViewMode(button.dataset.viewMode);
    if (mode === state.viewMode) return;
    state.viewMode = mode;
    // Вид запоминаем между перезагрузками страницы. Ключ и хранилище общие с
    // readStoredViewMode; в Node/vm localStorage нет — просто пропускаем.
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem("cfmod-parts-view", mode);
      }
    } catch (_) {
      // Приватный режим или запрет хранилища — вид не запомнится, это не критично.
    }
    syncViewMode();
    renderSearch();
  });

  root.addEventListener("click", (e) => {
    // Клик по фону раскрытого фото закрывает его.
    if (state.lightbox && e.target === photoOverlay) closeLightbox();
  });

  // Клик вне кнопки и панели сворачивает выпадающую корзину. composedPath()
  // нужен, потому что извне Shadow DOM события видны как клик по хосту.
  document.addEventListener("click", (e) => {
    if (!state.cartOpen) return;
    const path = typeof e.composedPath === "function" ? e.composedPath() : [];
    if (path.includes(cartToggle) || path.includes(cartDropdown)) return;
    setCartOpen(false);
  }, true);

  let priceDebounce = null;
  root.addEventListener("input", (e) => {
    const target = e.target;
    if (!target || !target.matches(".price-input")) return;
    state.minPrice = minPriceInput.value;
    state.maxPrice = maxPriceInput.value;
    clearTimeout(priceDebounce);
    priceDebounce = setTimeout(() => {
      renderSearch();
      renderCart();
      syncFilterControls();
    }, 180);
  });

  root.addEventListener("change", async (e) => {
    const target = e.target;
    if (target && target.matches(".price-input")) {
      state.minPrice = minPriceInput.value;
      state.maxPrice = maxPriceInput.value;
      renderSearch();
      renderCart();
      return;
    }
    if (target && target.matches(".sort-select")) {
      state.sort = target.value || "";
      renderSearch();
      return;
    }
    if (target && target.matches(".warehouse-filter")) {
      const [parser, id] = String(target.value || "").split("|");
      const previous = state.parser;
      state.warehouseFilter = parser
        ? { parser, id: id || "", name: target.selectedOptions[0]?.dataset.name || "" }
        : null;
      if (parser) state.parser = parser;
      if (state.query && previous !== state.parser) {
        await runSearch();
        renderCart();
      } else {
        renderSearch();
        renderCart();
      }
      return;
    }
    if (target && target.matches(".side-warehouse-select")) {
      await switchWarehouse(target);
      return;
    }
    if (target && target.matches("input[data-act='offer-qty-input']")) {
      const index = Number(target.dataset.index);
      const offer = state.offers[index];
      if (!offer) return;
      const limit = offerLimit(offer);
      const value = Number(target.value);
      if (!Number.isInteger(value) || value < 1 || value > limit) {
        target.value = String(offerQtyValue(index, offer));
        setSearchStatus(`Количество должно быть целым числом от 1 до ${limit}.`, "err");
        return;
      }
      await setOfferQty(index, value);
      return;
    }
    if (target && target.matches("input[data-act='qty-input']")) {
      const loc = qtyLocation(target.dataset.qtyKey);
      if (!loc) return;
      const maxQty = Number(loc.item.maxQty) > 0 ? Number(loc.item.maxQty) : 99;
      const value = Number(target.value);
      if (!Number.isInteger(value) || value < 1 || value > maxQty) {
        target.value = String(Number(loc.item.qty) || 1);
        setSearchStatus(`Количество должно быть целым числом от 1 до ${maxQty}.`, "err");
        return;
      }
      setQtyOptimistic(target.dataset.qtyKey, value, true);
      return;
    }
  });

  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      runSearch();
    }
  });

  // Полноэкранное окно: Esc закрывает, Tab остаётся внутри (простой focus trap).
  document.addEventListener("keydown", (e) => {
    if (!state.open) return;
    if (e.key === "Escape") {
      e.preventDefault();
      if (state.lightbox) closeLightbox();
      else if (state.cartOpen) setCartOpen(false);
      else setOpen(false);
      return;
    }
    if (e.key !== "Tab" || state.lightbox) return;
    const focusables = [...pop.querySelectorAll(
      "button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex='-1'])"
    )].filter((el) => el.offsetParent !== null);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = root.activeElement;
    if (e.shiftKey && active === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  }, true);

  // --- Инъекция в модальное окно прайс-листа CrmFix ---
  // Ищем модальное окно с ag-grid, где колонка Price пуста/нулевая — туда вставляем дропдаун.

  function observePriceModal() {
    if (state.priceModalObserver) return;

    const tryAttach = () => {
      const modals = document.querySelectorAll('[role="dialog"], .ant-modal, .crmfix-modal, .price-modal');
      for (const modal of modals) {
        if (!modal.offsetParent) continue;
        const header = modal.querySelector(".ant-modal-header, .modal-header, h2, h3, .modal-title");
        const headerText = (header?.textContent || "").toLowerCase();
        if (headerText.includes("прайс") || headerText.includes("price") || headerText.includes("закуп")) {
          attachToGrid(modal);
          return true;
        }
        const grid = modal.querySelector(".ag-root-wrapper, [role='grid'], .ag-theme-alpine");
        if (grid && grid.querySelector('[col-id="Price"], [col-id="price"]')) {
          attachToGrid(modal);
          return true;
        }
      }
      return false;
    };

    state.priceModalObserver = new MutationObserver(() => {
      tryAttach();
    });
    state.priceModalObserver.observe(document.body, { childList: true, subtree: true });
    tryAttach();
  }

  function attachToGrid(modal) {
    if (modal.dataset.crmfixPriceInjected === "true") return;
    modal.dataset.crmfixPriceInjected = "true";

    const grid = modal.querySelector(".ag-root-wrapper, [role='grid'], .ag-theme-alpine");
    if (!grid) return;

    const searchInputInModal = modal.querySelector('input[placeholder*="Поиск" i], input[placeholder*="поиск" i], input[placeholder*="Search" i], input[type="search"]');
    if (searchInputInModal) {
      let debounce = null;
      searchInputInModal.addEventListener("input", () => {
        clearTimeout(debounce);
        debounce = setTimeout(() => {
          state.modalSearchQuery = searchInputInModal.value.trim();
          refreshGridPrices(grid);
        }, 300);
      });
    }

    refreshGridPrices(grid);
  }

  async function refreshGridPrices(grid) {
    const rows = grid.querySelectorAll('[role="row"][row-index], .ag-row[role="row"]');
    for (const row of rows) {
      if (row.getAttribute("row-index") === null && !row.hasAttribute("row-id")) continue;

      const priceCell = row.querySelector('[col-id="Price"], [col-id="price"]');
      if (!priceCell) continue;

      const nameCell = row.querySelector('[col-id="Name"], [col-id="PartName"], [col-id="Part"], [col-id="ag-Grid-AutoColumn"]')
        || row.querySelector('[role="gridcell"]:first-child');
      if (!nameCell) continue;

      const partName = nameCell.textContent?.trim();
      if (!partName) continue;
      if (priceCell.querySelector(".crmfix-price-dropdown")) continue;

      const query = (state.modalSearchQuery || "") + " " + partName;

      try {
        const res = await send({ type: "PRICE_OPTIONS", parser: null, query });
        if (!res || !res.ok || !res.offers?.length) continue;

        const bySupplier = new Map();
        for (const o of res.offers) {
          const key = o.supplier || o.supplierLabel || "поставщик";
          if (!bySupplier.has(key) || o.price < bySupplier.get(key).price) {
            bySupplier.set(key, o);
          }
        }
        const options = [...bySupplier.values()].sort((a, b) => a.price - b.price);

        const select = document.createElement("select");
        select.className = "crmfix-price-dropdown";
        select.style.cssText = "width:100%;font:inherit;padding:2px 6px;border-radius:3px;border:1px solid #d9d9d9;background:#fff;cursor:pointer;";
        select.appendChild(new Option("— выбрать —", ""));
        options.forEach((o, index) => {
          const title = `${fmt(o.price)} ₽ · ${o.supplierLabel || o.supplier || "поставщик"}`;
          select.appendChild(new Option(title, String(index)));
        });

        select.addEventListener("change", async () => {
          if (select.value === "") return;
          const offer = options[Number(select.value)];
          if (!offer) return;
          priceCell.textContent = `${fmt(offer.price)} ₽`;
          priceCell.style.color = "#1677ff";
          priceCell.style.fontWeight = "600";
          try {
            const added = await send({
              type: "CART_ADD",
              parser: offer.supplier,
              origin: offer.origin,
              offer: {
                name: offer.name || partName,
                price: offer.price,
                href: offer.href || "",
                article: offer.article || "",
                image: offer.image || "",
                productId: offer.productId ?? null,
                productSlug: offer.productSlug || "",
                variantId: offer.variantId ?? offer.firstVariantId ?? null,
                tierPrices: offer.tierPrices || {},
                qty: 1
              }
            });
            if (!added || added.ok === false) {
              throw new Error((added && added.error) || "Не удалось добавить товар в корзину.");
            }
            state.cartParts = null;
            state.cartBadge += 1;
            updateBadges();
          } catch (err) {
            alert((err && err.message) || "Не удалось добавить товар в корзину.");
          }
        });

        priceCell.innerHTML = "";
        priceCell.appendChild(select);
      } catch (_) {
        // Молча игнорируем ошибки инъекции.
      }
    }
  }

  // Запуск.
  ensureMounted();
  setInterval(ensureMounted, 1500);
  observePriceModal();

  // Корзину и склады грузим только на заказах; счётчик вернём из кэша,
  // а сеть не дёргаем, пока пользователь не откроет панель/выпадашку.
  if (location.pathname.startsWith("/orders")) {
    loadWarehouses();
    startCartPolling();
  }
})();
