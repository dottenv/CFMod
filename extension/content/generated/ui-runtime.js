// СГЕНЕРИРОВАНО scripts/build-content.mjs. Не редактировать вручную.
(() => {
  "use strict";
  const GLOBAL = typeof window !== "undefined" && window ? window : globalThis;
  if (GLOBAL.__cfUi && typeof GLOBAL.__cfUi.injectUiStyles === "function") return;

  /**
   * CFMod UI style system — СГЕНЕРИРОВАНО из tokens.css + components.css.
   * Не редактировать вручную: node shared/ui/sync-runtime.js
   */
  const UI_STYLE_ID = "cf-ui-styles";

  const TOKENS_CSS = `/* CFMod — единый источник дизайн-токенов расширения.

    Палитра, радиусы, тени и типографика СОВПАДАЮТ с веб-клиентом
    (web/src/tokens.css): приглушённый синий, сплошные поверхности, 1px границы,
    без градиентов и «стекла». Имена токенов оставлены прежними, чтобы старые
    компоненты не ломались, а значения сведены к веб-значениям.

    Файл подключается напрямую в options и вставляется как <style>
    через shared/ui/styles.js во все Shadow DOM content-скрипты.

    Правило: все цвета/отступы/радиусы/тени живут здесь. Компоненты и контент-
    скрипты используют только var(--cf-*), поэтому палитра не дублируется. */

  :root,
  :host {
    color-scheme: light;

    /* --- Текст (как в вебе) --- */
    --cf-text: #1f2733;
    --cf-text-2: #48515f;
    --cf-text-3: #394352;
    --cf-text-4: #394352;
    --cf-muted: #6d7684;
    --cf-muted-2: #8b939f;
    --cf-muted-3: #8b939f;
    --cf-label: #6d7684;
    --cf-arrow: #98a1ad;
    --cf-icon-muted: #8b939f;
    --cf-white: #ffffff;
    --cf-black: #1f2733;
    --cf-text-on-primary: var(--cf-white);

    /* --- Поверхности: только сплошные цвета --- */
    --cf-bg: #f5f6f8;
    --cf-card: #ffffff;
    --cf-surface: #ffffff;
    --cf-surface-2: #f8f9fb;
    --cf-surface-3: #f1f3f6;
    --cf-surface-4: #f1f3f6;
    --cf-soft: #f0f2f5;
    --cf-soft-2: #f6f7f9;
    --cf-row-hover: #f2f4f7;
    --cf-split: #e5e8ed;
    --cf-disabled: #aab2bd;

    /* Тёмные значения оставлены для страницы настроек (prefers-color-scheme). */
    --cf-split-dark: #2c333e;
    --cf-card-dark: #1d222a;
    --cf-bg-dark: #14171c;
    --cf-primary-bg: #111a2c;

    /* --- Границы: всегда 1px solid --- */
    --cf-border: #dfe3e9;
    --cf-border-soft: #eceef2;
    --cf-border-strong: #cbd2dc;
    --cf-border-panel: #e5e8ed;
    --cf-border-icon: #e5e8ed;
    --cf-input-border: #d6dbe3;

    /* --- Акцент: один приглушённый синий, как в вебе --- */
    --cf-primary: #315f9e;
    --cf-primary-hover: #2b548c;
    --cf-primary-dark: #274d80;
    --cf-primary-press: #22436f;
    --cf-primary-soft: #eaf0f8;

    /* --- Статусы --- */
    --cf-ok: #2f7d5b;
    --cf-ok-fg: #2f7d5b;
    --cf-ok-bg: #eaf5f0;
    --cf-ok-border: #cfe4da;
    --cf-warn: #8a6300;
    --cf-warn-strong: #8a6300;
    --cf-warn-bg: #faf3e5;
    --cf-warn-border: #ead8b8;
    --cf-warn-strong-bg: #faf3e5;
    --cf-warn-strong-border: #ead8b8;
    --cf-warn-hover-bg: #f3e7d0;
    --cf-err: #a9434c;
    --cf-err-bg: #fbedee;
    --cf-err-border: #f0d3d6;
    --cf-info-bg: #eaf0f8;
    --cf-info-border: #cdd9e9;
    --cf-live: #3f8f6b;
    --cf-live-busy: #a88030;
    --cf-scrollbar: #cbd2dc;
    --cf-overlay: rgba(17, 24, 34, 0.38);

    /* --- Отступы --- */
    --cf-space-1: 4px;
    --cf-space-2: 8px;
    --cf-space-3: 12px;
    --cf-space-4: 16px;
    --cf-space-5: 20px;
    --cf-space-6: 24px;
    --cf-space-8: 32px;

    /* --- Радиусы: 4px мелкое, 6px элементы, 8px панели. Пилюль нет --- */
    --cf-radius-sm: 4px;
    --cf-radius: 6px;
    --cf-radius-lg: 8px;
    --cf-radius-xl: 8px;
    --cf-radius-pill: 6px;

    /* --- Тени: максимум одна очень лёгкая, только для выезжающих слоёв --- */
    --cf-shadow-1: 0 1px 2px rgba(20, 28, 40, 0.06);
    --cf-shadow-2: 0 1px 2px rgba(20, 28, 40, 0.06);
    --cf-shadow-3: 0 1px 2px rgba(20, 28, 40, 0.08);
    --cf-shadow-4: 0 1px 2px rgba(20, 28, 40, 0.08);
    --cf-shadow-focus: 0 0 0 1px var(--cf-primary);
    --cf-shadow-drawer: 0 1px 2px rgba(20, 28, 40, 0.08);
    --cf-shadow-icon: none;
    --cf-shadow-badge: none;

    /* --- Кнопки лаунчеров в header CRM.
           Геометрия и поведение прежние (32px, 6px), цвета — из веб-палитры. --- */
    --cf-btn-height: 32px;
    --cf-btn-padding-x: 14px;
    --cf-btn-gap: 8px;
    --cf-btn-radius: var(--cf-radius);
    --cf-btn-font-size: 13px;
    --cf-btn-font-weight: 500;
    --cf-btn-border: var(--cf-input-border);
    --cf-btn-bg: var(--cf-card);
    --cf-btn-text: var(--cf-text);
    --cf-btn-shadow: none;
    --cf-btn-hover-border: var(--cf-primary);
    --cf-btn-hover-bg: var(--cf-card);
    --cf-btn-hover-text: var(--cf-primary);
    --cf-btn-hover-shadow: none;
    --cf-btn-active-border: var(--cf-primary-press);
    --cf-btn-active-bg: var(--cf-primary-soft);
    --cf-btn-active-text: var(--cf-primary-press);
    --cf-btn-focus-border: var(--cf-primary);
    --cf-btn-focus-width: 1px;
    --cf-btn-focus-offset: 2px;
    --cf-btn-focus-shadow: none;
    --cf-btn-icon-size: 16px;
    --cf-btn-loading-opacity: 0.72;

    /* Вариант «Сплошной акцент»: геометрия от --cf-btn-*, заливка от primary. */
    --cf-launcher-bg: var(--cf-primary);
    --cf-launcher-text: var(--cf-text-on-primary);
    --cf-launcher-border: var(--cf-primary);
    --cf-launcher-shadow: none;
    --cf-launcher-active-bg: var(--cf-primary-press);
    --cf-launcher-active-text: var(--cf-text-on-primary);
    --cf-launcher-active-border: var(--cf-primary-press);
    --cf-launcher-focus-border: var(--cf-primary);
    --cf-launcher-focus-shadow: none;

    /* Счётчик «Планера»: компактная метка в стиле веб-.cf-badge. */
    --cf-launcher-badge-size: 16px;
    --cf-launcher-badge-offset-y: -6px;
    --cf-launcher-badge-offset-x: -6px;
    --cf-launcher-badge-padding-x: 4px;
    --cf-launcher-badge-radius: var(--cf-radius-sm);
    --cf-launcher-badge-bg: var(--cf-err);
    --cf-launcher-badge-text: var(--cf-text-on-primary);
    --cf-launcher-badge-font-size: 10px;
    --cf-launcher-badge-ring-width: 2px;
    --cf-launcher-badge-ring: var(--cf-white);

    /* Единая группа лаунчеров (light DOM): зазор между кнопками. */
    --cf-header-group-gap: 8px;

    /* --- Шрифт: тот же стек и размер, что в веб-клиенте --- */
    --cf-font: -apple-system, BlinkMacSystemFont, "Segoe UI Variable", "Segoe UI", Roboto, Arial, sans-serif;
    --cf-font-mono: Consolas, "SFMono-Regular", Menlo, monospace;
    --cf-font-size: 13px;
    --cf-line-height: 1.45;

    /* --- Движение: только быстрые opacity/transform, как в вебе --- */
    --cf-motion-fast: 120ms;
    --cf-motion-base: 140ms;
    --cf-motion-slow: 140ms;
    --cf-ease-out: ease-out;
    --cf-panel-enter-shift: 8px;
    --cf-overlay-enter-opacity: 0.38;

    /* --- Сдвиг плавающих виджетов при открытом правом drawer. --- */
    --cf-widget-shift: -400px;
    --cf-widget-shift-suppliers: calc(var(--cf-widget-shift) - 56px);
  }`;

  const COMPONENTS_CSS = `/* CFMod — framework-free компоненты.
     Используются и в light DOM (drawer заказов, popup, options), и в Shadow DOM
     (корзина, панели заказов). Все значения берутся из tokens.css.
     Префикс cf-* исключает конфликты с CSS CrmFix и сторонними фреймворками.

     Базовый слой нейтрален: он даёт палитру, отступы, фокус и анимацию, но не
     задаёт ширину/высоту панели и не обрезает контент. Геометрию (380px drawer,
     сетки и колонки корзины) задают локальные стили orders.js / cart.js. */

  /* box-sizing нужен и в light DOM, и в Shadow DOM корзины: без него
     width:100% + padding + border вылезает за узкую колонку. */
  .cf-panel, .cf-panel__head, .cf-panel__title, .cf-panel__close,
  .cf-tabs, .cf-tab, .cf-body, .cf-footer,
  .cf-card, .cf-card__title, .cf-card__meta,
  .cf-btn, .cf-input, .cf-select, .cf-textarea,
  .cf-badge, .cf-chip, .cf-empty, .cf-toast, .cf-checkbox, .cf-divider,
  .cf-skeleton { box-sizing: border-box; }

  /* Дети flex/grid-контейнеров должны сжиматься: длинный заголовок или ярлык
     не раздвигает узкую панель. */
  .cf-panel__head, .cf-body, .cf-footer, .cf-tabs, .cf-card, .cf-card__meta,
  .cf-panel__head > *, .cf-tabs > *, .cf-card__meta > *,
  .cf-footer > *, .cf-body > .cf-card { min-width: 0; }

  .cf-panel {
    background: var(--cf-card);
    border: 1px solid var(--cf-border);
    border-radius: var(--cf-radius-lg);
    box-shadow: var(--cf-shadow-1);
    color: var(--cf-text);
    font-family: var(--cf-font);
    font-size: var(--cf-font-size);
    line-height: var(--cf-line-height);
    /* overflow намеренно не задаётся: локальные стили сами решают, что обрезать */
  }
  .cf-panel__head {
    display: flex; align-items: center; justify-content: space-between; gap: var(--cf-space-2);
    padding: var(--cf-space-3);
    border-bottom: 1px solid var(--cf-border-soft);
    /* Плоская поверхность: в веб-клиенте нет градиентов и «стекла». */
    background: var(--cf-card);
  }
  .cf-panel__title { margin: 0; font-size: 14px; font-weight: 600; }
  .cf-panel__close {
    width: 26px; height: 26px; display: grid; place-items: center; padding: 0;
    border: 1px solid var(--cf-border); border-radius: var(--cf-radius-sm);
    background: var(--cf-card); color: var(--cf-muted);
    font: inherit; font-size: 14px; line-height: 1; cursor: pointer;
  }
  .cf-panel__close:hover { border-color: var(--cf-primary); color: var(--cf-primary); }

  .cf-tabs {
    display: flex; gap: 3px; padding: 3px;
    border: 1px solid var(--cf-border); border-radius: var(--cf-radius);
    background: var(--cf-soft);
  }
  .cf-tab {
    flex: 1 1 0; padding: 7px 6px;
    border: 1px solid transparent; border-radius: var(--cf-radius-sm);
    background: transparent; color: var(--cf-text-2);
    font: inherit; font-size: 12px; font-weight: 500; cursor: pointer;
  }
  .cf-tab:hover { color: var(--cf-text); background: var(--cf-row-hover); }
  .cf-tab.is-active {
    background: var(--cf-card); color: var(--cf-text);
    border-color: var(--cf-border); box-shadow: none;
  }

  .cf-body { padding: var(--cf-space-3); overflow-y: auto; overscroll-behavior: contain; }
  .cf-footer {
    padding: var(--cf-space-3);
    border-top: 1px solid var(--cf-border);
    background: var(--cf-white);
  }

  .cf-card {
    border: 1px solid var(--cf-border); border-radius: var(--cf-radius);
    background: var(--cf-card); padding: 9px 11px;
    /* Карточка веб-клиента — просто рамка, без тени. */
    box-shadow: none;
  }
  .cf-card + .cf-card { margin-top: var(--cf-space-2); }
  .cf-card__title { font-weight: 700; }
  .cf-card__meta {
    display: flex; justify-content: space-between; gap: var(--cf-space-2);
    font-size: 11.5px; color: var(--cf-muted);
  }

  /* Кнопки повторяют .cf-btn из веб-клиента: 6px радиус, 500, лёгкий hover. */
  .cf-btn {
    min-height: 34px; padding: 8px 12px; max-width: 100%;
    border: 1px solid var(--cf-border); border-radius: var(--cf-radius);
    background: var(--cf-card); color: var(--cf-text);
    font: inherit; font-size: 13px; font-weight: 500; line-height: 1.4;
    cursor: pointer;
    transition: background var(--cf-motion-fast), border-color var(--cf-motion-fast), color var(--cf-motion-fast);
  }
  .cf-btn:hover:not(:disabled) { border-color: var(--cf-border-strong); background: var(--cf-row-hover); color: var(--cf-text); }
  .cf-btn:disabled { opacity: .5; cursor: not-allowed; }
  .cf-btn--primary {
    border-color: var(--cf-primary); background: var(--cf-primary); color: var(--cf-text-on-primary);
  }
  .cf-btn--primary:not(:disabled):hover {
    border-color: var(--cf-primary-hover); background: var(--cf-primary-hover); color: var(--cf-text-on-primary);
  }
  .cf-btn--primary:not(:disabled):active { background: var(--cf-primary-press); border-color: var(--cf-primary-press); }
  .cf-btn--ghost { border-color: var(--cf-border); background: var(--cf-card); }
  .cf-btn--ghost:not(:disabled):hover { background: var(--cf-row-hover); }
  .cf-btn--danger { border-color: var(--cf-err-border); background: var(--cf-err-bg); color: var(--cf-err); }
  .cf-btn--danger:not(:disabled):hover { border-color: var(--cf-err); background: var(--cf-err-bg); color: var(--cf-err); }

  /* Единый спиннер занятости: текст в кнопке не нужен, состояние читается по
     вращению и aria-label. */
  .cf-spinner {
    display: inline-block; width: 14px; height: 14px;
    vertical-align: -2px; border: 2px solid currentColor;
    border-right-color: transparent; border-radius: 50%;
    animation: cf-spin .7s linear infinite;
  }
  @keyframes cf-spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) {
    .cf-spinner { animation-duration: 0s; }
  }

  .cf-input,
  .cf-select,
  .cf-textarea {
    width: 100%; min-width: 0;
    border: 1px solid var(--cf-input-border); border-radius: var(--cf-radius);
    background: var(--cf-card); color: var(--cf-text);
    font: inherit; font-size: 13px; outline: none;
    transition: border-color var(--cf-motion-fast);
  }
  .cf-input, .cf-select { min-height: 34px; padding: 7px 8px; }
  .cf-textarea { min-height: 72px; padding: 8px 10px; resize: vertical; }
  .cf-textarea.compact { min-height: 50px; }
  .cf-input:focus, .cf-select:focus, .cf-textarea:focus {
    border-color: var(--cf-primary); box-shadow: none;
  }

  .cf-badge {
    display: inline-grid; place-items: center;
    min-width: 18px; height: 18px; padding: 0 5px; max-width: 100%;
    border-radius: var(--cf-radius-sm);
    background: var(--cf-primary-soft); color: var(--cf-primary);
    font-size: 11px; font-weight: 500; overflow-wrap: anywhere;
    box-shadow: none;
  }
  .cf-badge--ok { background: var(--cf-ok-bg); color: var(--cf-ok); box-shadow: none; }
  .cf-badge--warn { background: var(--cf-warn-bg); color: var(--cf-warn); box-shadow: none; }
  .cf-badge--err { background: var(--cf-err-bg); color: var(--cf-err); box-shadow: none; }
  .cf-badge--info { background: var(--cf-info-bg); color: var(--cf-primary-dark); box-shadow: none; }

  .cf-chip {
    display: inline-block; padding: 3px 8px; max-width: 100%;
    border: 1px solid var(--cf-border); border-radius: var(--cf-radius-sm);
    background: var(--cf-soft-2); color: var(--cf-text-2);
    font-size: 11px; font-weight: 500; overflow-wrap: anywhere; cursor: pointer;
  }
  .cf-chip:hover { border-color: var(--cf-primary); background: var(--cf-primary-soft); color: var(--cf-primary); }

  .cf-empty { padding: var(--cf-space-5) var(--cf-space-2); color: var(--cf-muted); text-align: center; }

  .cf-toast {
    padding: 9px 16px; border-radius: var(--cf-radius-lg);
    background: var(--cf-card); border: 1px solid var(--cf-border); color: var(--cf-text);
    box-shadow: var(--cf-shadow-1);
  }

  .cf-checkbox {
    width: 16px; height: 16px; margin: 0;
    accent-color: var(--cf-primary); cursor: pointer;
  }

  .cf-divider { height: 1px; margin: var(--cf-space-2) 0; border: 0; background: var(--cf-border-soft); }

  .cf-skeleton {
    border-radius: var(--cf-radius-lg);
    background: var(--cf-soft);
    animation: cf-skeleton-pulse 1.4s ease-in-out infinite;
  }
  @keyframes cf-skeleton-pulse { 50% { opacity: .55; } }

  /* Единый видимый фокус для клавиатуры — мышь его не показывает. */
  .cf-panel__close:focus-visible,
  .cf-tab:focus-visible,
  .cf-btn:focus-visible,
  .cf-input:focus-visible,
  .cf-select:focus-visible,
  .cf-textarea:focus-visible,
  .cf-chip:focus-visible,
  .cf-checkbox:focus-visible {
    outline: 1px solid var(--cf-primary);
    outline-offset: 2px;
  }

  /* --- Единая анимация открытия оверлеев и панелей ---
     Классы навешиваются в момент open(), когда \`.hidden\` уже снят.
     Закрытие остаётся мгновенным: \`display:none\` не интерполируется. */
  @keyframes cf-overlay-in {
    from { opacity: 0; }
    to   { opacity: 1; }
  }
  @keyframes cf-panel-in {
    from {
      opacity: 0;
      transform: translate3d(0, var(--cf-panel-enter-shift), 0) scale(.985);
    }
    to {
      opacity: 1;
      transform: translate3d(0, 0, 0) scale(1);
    }
  }
  @keyframes cf-panel-slide-in {
    from { opacity: .6; transform: translate3d(100%, 0, 0); }
    to   { opacity: 1; transform: translate3d(0, 0, 0); }
  }

  .cf-anim-fade  { animation: cf-overlay-in var(--cf-motion-base) var(--cf-ease-out) both; }
  .cf-anim-pop   { animation: cf-panel-in var(--cf-motion-base) var(--cf-ease-out) both; }
  .cf-anim-slide { animation: cf-panel-slide-in var(--cf-motion-slow) var(--cf-ease-out) both; }

  @media (prefers-reduced-motion: reduce) {
    .cf-panel, .cf-panel__close, .cf-tab, .cf-btn,
    .cf-input, .cf-select, .cf-textarea, .cf-chip, .cf-skeleton,
    .cf-anim-fade, .cf-anim-pop, .cf-anim-slide {
      animation: none !important;
      transition: none !important;
    }
  }`;

  const UI_CSS = `${TOKENS_CSS}\n${COMPONENTS_CSS}`;

  /**
   * Idempotentная инъекция стилей в Document или ShadowRoot.
   * Стиль вставляется ПЕРВЫМ, чтобы локальные правила компонента могли
   * переопределить базовые правила без !important.
   */
  function injectUiStyles(target = document) {
    if (!target) return;
    // Document, ShadowRoot или элемент внутри любого из них — сводим к корню.
    const root = typeof target.getRootNode === "function" ? target.getRootNode() : target;
    if (!root || typeof root.querySelector !== "function") return;
    if (root.querySelector("#" + UI_STYLE_ID)) return;
    const owner = root.ownerDocument || (typeof document !== "undefined" ? document : null);
    if (!owner || typeof owner.createElement !== "function") return;
    const style = owner.createElement("style");
    style.id = UI_STYLE_ID;
    style.textContent = UI_CSS;
    const parent = root.head || root.documentElement || root;
    if (parent.insertBefore) parent.insertBefore(style, parent.firstChild);
    else parent.appendChild(style);
  }

  GLOBAL.__cfUi = { UI_CSS, injectUiStyles };
})();
