// CFMod — настройки внутри самой CRM.
//
// Вместо нативного плавающего виджета «Чат поддержки» CrmFix в правом нижнем
// углу появляется круглая кнопка с шестерёнкой. Она открывает модальное окно
// только с настройками CFMod: связки поставщиков, удержание сессий, общие
// параметры сверки и правила для незнакомой номенклатуры. Родные настройки
// CrmFix не дублируются — они остаются в нативном меню пользователя.
//
// Скрипт — обычный content script (как content/orders.js): IIFE, без import,
// идемпотентный guard, устойчивый к перерисовке страницы (MutationObserver +
// страховочный интервал). Все тексты и подписи — на русском.
(() => {
  "use strict";

  if (window.__cfmodSettings) return;
  window.__cfmodSettings = true;

  const HOST_ID = "crmfix-settings-widget";
  const MODAL_ID = "crmfix-settings-modal";
  const STYLE_ID = "crmfix-settings-style";
  // Слой выше нативного чата и уведомлений; открытое окно перекрывает кнопку.
  const BUTTON_Z = 2147483005;
  const MODAL_Z = 2147483004;
  const REQUEST_TIMEOUT_MS = 15000;

  // Флаг публикует content/crmfix.js. До входа в CRM шестерёнка не нужна:
  // иначе настройки и каталог поставщиков открываются с формы логина.
  function isAuthed() {
    const flag = window.__cfCrmfixAuth;
    if (flag && typeof flag.loggedIn === "boolean") return flag.loggedIn;
    const root = document.documentElement;
    if (root && root.dataset) {
      if (root.dataset.cfCrmfixAuth === "out") return false;
      if (root.dataset.cfCrmfixAuth === "in") return true;
    }
    try {
      if (!localStorage.getItem("access_token")) return false;
    } catch (_) { /* storage недоступен — не блокируем */ }
    return true;
  }

  function removeUi() {
    const host = document.getElementById(HOST_ID);
    if (host && host.parentNode) host.parentNode.removeChild(host);
    const modal = document.getElementById(MODAL_ID);
    if (modal && modal.parentNode) modal.parentNode.removeChild(modal);
  }

  const state = {
    settings: null,
    parsers: [],
    warehouses: [],
    crmSuppliers: [],
    // Динамический реестр: только реальные парсеры сайтов. CRM-справочник
    // читается отдельно и используется в поле связки карточки.
    catalog: [],
    catalogQuery: "",
    // Статус обновления приходит из service worker конвертом {ok,data}.
    // Модалка никогда не делает сетевых запросов и не распаковывает архив.
    update: null,
    // QR веб-клиента: только публичная ссылка и срок действия из background.
    webLogin: null,
    webLoginTimer: null,
    webLoginPollTimer: null,
    webLoginTickTimer: null,
    // Активный раздел настроек: переживает перерисовку после сохранения поля.
    settingsTab: "suppliers",
    // Черновик настроек цены КП: правки копятся здесь и уходят на сервер
    // только по кнопке «Сохранить», а не на каждый change поля.
    kpDraft: null,
    loaded: false,
    loading: false
  };

  // ---------- утилиты ----------

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  const escapeHtml = window.__cfUiDom.escapeHtml;

  function num(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }

  function normName(value) {
    return String(value || "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase()
      .replace(/ё/g, "е");
  }

  function normOrigin(value) {
    return String(value || "").replace(/\/+$/, "").trim().toLowerCase();
  }

  function parserInfo(key) {
    return state.parsers.find((p) => p && p.key === key) || null;
  }

  /**
   * Ключ реального парсера для карточки реестра. Источник — LIST_PARSERS:
   * CRM-имя и адрес сайта из справочника служат только для сопоставления.
   * Именно этот ключ уходит в SET_SUPPLIER_ENABLED, чтобы чекбокс выключал
   * парсер, а не случайную строку справочника с тем же названием.
   */
  function parserKeyFor(supplier) {
    if (!supplier) return "";
    const crmName = normName(supplier.crmfixName || supplier.name);
    const origin = normOrigin(supplier.origin);
    for (const p of state.parsers) {
      if (!p || !p.key) continue;
      if (supplier.parser === p.key || supplier.key === p.key || supplier.id === p.key) return p.key;
      if (crmName && p.crmfixName && crmName === normName(p.crmfixName)) return p.key;
      if (crmName && p.label && crmName === normName(p.label)) return p.key;
      if (origin && p.origin && origin === normOrigin(p.origin)) return p.key;
    }
    return "";
  }

  function findWarehouse(link) {
    if (!link) return null;
    return state.warehouses.find((w) => w && w.parser === link.parser
        && (!w.origin || !link.origin || w.origin === link.origin))
      || state.warehouses.find((w) => w && w.parser === link.parser)
      || null;
  }

  /** Тихое сообщение в service worker через общий мост (таймаут + текст). */
  const { send } = window.__cfBridge.createBridge({
    timeoutMs: REQUEST_TIMEOUT_MS,
    retry: false,
    timeoutText: "Нет ответа от расширения. Обновите страницу.",
    brokenText: "Связь с расширением прервалась. Обновите страницу."
  });

  // ---------- стили ----------
  // Единые токены/компоненты публикует branding.js (window.__cfUi). Если он ещё
  // не загрузился — подождём и повторим: injectUiStyles идемпотентен.
  function ensureUiStyles() {
    if (window.__cfUi && typeof window.__cfUi.injectUiStyles === "function") {
      window.__cfUi.injectUiStyles(document);
      return true;
    }
    return false;
  }

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      .crmfix-settings-overlay {
        position: fixed; inset: 0; z-index: ${MODAL_Z};
        display: flex; align-items: center; justify-content: center; padding: 24px;
        background: var(--cf-overlay);
        font: var(--cf-font-size) / var(--cf-line-height) var(--cf-font);
      }
      .crmfix-settings-overlay[hidden] { display: none !important; }
      .crmfix-settings-dialog {
        display: flex; flex-direction: column;
        width: min(940px, 100%); max-height: min(88vh, 920px);
        background: var(--cf-white); color: var(--cf-text);
        border: 1px solid var(--cf-border); border-radius: var(--cf-radius-lg);
        box-shadow: var(--cf-shadow-4); overflow: hidden;
      }
      .crmfix-settings-dialog * { box-sizing: border-box; }
      .crmfix-settings-head {
        display: flex; align-items: center; gap: var(--cf-space-3);
        padding: 14px 16px 12px;
        border-bottom: 1px solid var(--cf-border-soft);
        background: linear-gradient(180deg, var(--cf-soft), var(--cf-white));
      }
      .crmfix-settings-mark {
        display: inline-flex; align-items: center; justify-content: center;
        width: 30px; height: 30px; border-radius: var(--cf-radius); flex: 0 0 auto;
        background: var(--cf-primary); color: var(--cf-white); font-size: 12px; font-weight: 700;
      }
      .crmfix-settings-headtext { min-width: 0; }
      .crmfix-settings-title { margin: 0; font-size: 15px; font-weight: 700; }
      .crmfix-settings-sub { display: block; color: var(--cf-muted); font-size: 12px; }
      .crmfix-settings-close {
        width: 28px; height: 28px; flex: 0 0 auto; margin-left: auto; display: grid; place-items: center;
        border: 1px solid var(--cf-border); border-radius: var(--cf-radius-sm);
        background: var(--cf-white); color: var(--cf-muted-2);
        font-size: 14px; line-height: 1; cursor: pointer; padding: 0;
      }
      .crmfix-settings-close:hover { border-color: var(--cf-primary); color: var(--cf-primary); }
      .crmfix-settings-body {
        flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain;
        padding: 14px 16px 16px; background: var(--cf-soft-2);
      }
      .crmfix-settings-foot {
        flex: 0 0 auto; display: flex; flex-wrap: wrap; align-items: center; gap: var(--cf-space-2);
        padding: 11px 16px 13px; border-top: 1px solid var(--cf-border); background: var(--cf-white);
      }
      .crmfix-settings-status {
        flex: 1 1 160px; min-width: 0; color: var(--cf-muted); font-size: 12px;
        overflow-wrap: anywhere;
      }
      .crmfix-settings-status.is-error { color: var(--cf-err); }
      .crmfix-settings-actions { display: flex; flex-wrap: wrap; gap: var(--cf-space-2); margin-left: auto; }
      .crmfix-settings-tabs {
        display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 14px;
        position: sticky; top: 0; z-index: 2; padding: 2px 0 8px;
        background: var(--cf-soft-2);
      }
      .crmfix-settings-tab {
        height: 30px; padding: 0 12px; cursor: pointer;
        border: 1px solid var(--cf-border); border-radius: 999px;
        background: var(--cf-white); color: var(--cf-text-2);
        font: inherit; font-size: 12.5px; font-weight: 600;
      }
      .crmfix-settings-tab:hover { border-color: var(--cf-primary); color: var(--cf-primary); }
      .crmfix-settings-tab.is-active {
        border-color: var(--cf-primary); background: var(--cf-primary); color: var(--cf-white);
      }
      .crmfix-settings-section { margin-bottom: var(--cf-space-5); }
      .crmfix-settings-section:last-child { margin-bottom: 0; }
      .crmfix-settings-section > h3 { margin: 0 0 4px; font-size: 14px; font-weight: 700; }
      .crmfix-settings-section h4 { margin: 14px 0 6px; font-size: 13px; font-weight: 700; }
      .kp-field { display: flex; flex-direction: column; gap: 4px; margin: 10px 0; font-size: 13px; font-weight: 600; }
      .kp-field input { max-width: 160px; padding: 6px 8px; border: 1px solid var(--cf-border); border-radius: 6px; font-weight: 400; }
      .kp-field small { color: var(--cf-muted); font-weight: 400; }
      .kp-tiers { margin: 8px 0; }
      .kp-tiers input { width: 90px; padding: 5px 6px; border: 1px solid var(--cf-border); border-radius: 6px; }
      .kp-tier-muted { color: var(--cf-muted); font-size: 12px; }
      /* Кнопка Сохранить всегда на виду: правки КП больше не уходят сами. */
      .kp-savebar {
        position: sticky; top: 0; z-index: 3; display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
        margin: 8px 0 10px; padding: 8px 0; background: var(--cf-card, #fff);
        border-bottom: 1px solid var(--cf-border);
      }
      .kp-savebar__state { font-size: 12px; color: var(--cf-muted); }
      .kp-savebar__state--dirty { color: var(--cf-warn, #b54708); font-weight: 600; }
      .kp-actions { display: flex; flex-wrap: wrap; gap: 8px; margin: 10px 0; }
      .crmfix-settings-hint { margin: 0 0 10px; color: var(--cf-text-2); font-size: 12px; }
      .crmfix-settings-grid {
        display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
        gap: 12px 16px;
      }
      .crmfix-settings-field { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
      .crmfix-settings-field > label { color: var(--cf-text-2); font-size: 12px; }
      .crmfix-settings-row { display: flex; align-items: center; gap: 8px; }
      .crmfix-settings-row > label { display: flex; align-items: center; gap: 8px; cursor: pointer; }
      .crmfix-settings-supplier { padding: 12px; }
      .crmfix-settings-supplier + .crmfix-settings-supplier { margin-top: 10px; }
      .crmfix-settings-supplier-head {
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
        margin-bottom: 10px;
      }
      .crmfix-settings-supplier-head .cf-card__title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .crmfix-settings-supplier-actions { display: flex; align-items: center; gap: 10px; flex: 0 0 auto; }
      .crmfix-settings-table { width: 100%; border-collapse: collapse; }
      .crmfix-settings-table th,
      .crmfix-settings-table td {
        padding: 8px 10px; text-align: left; font-size: 12.5px;
        border-bottom: 1px solid var(--cf-border-soft);
        overflow-wrap: anywhere;
      }
      .crmfix-settings-table th { color: var(--cf-text-2); font-weight: 600; }
      .crmfix-settings-table tr:last-child td { border-bottom: 0; }
      .crmfix-settings-table .cf-btn { height: 26px; padding: 0 10px; font-size: 12px; }
      .crmfix-settings-toolbar { display: flex; flex-wrap: wrap; gap: var(--cf-space-2); margin: 10px 0 0; }
      .crmfix-settings-toolbar [data-act='catalog-search'] { flex: 1 1 240px; min-width: 180px; }
      .crmfix-settings-muted { color: var(--cf-muted); font-size: 11.5px; }
      /* QR веб-клиента: мобильная ширина — кнопки и картинка в одну колонку. */
      .crmfix-settings-qr-area {
        display: flex; align-items: center; justify-content: center;
        min-height: 24px; margin: 10px 0 8px;
      }
      .crmfix-settings-qr {
        display: inline-flex; padding: 10px; background: var(--cf-white);
        border: 1px solid var(--cf-border); border-radius: var(--cf-radius);
        box-shadow: var(--cf-shadow-1);
      }
      .crmfix-settings-qr__img {
        display: block; width: min(220px, 100%); height: auto;
        image-rendering: pixelated;
      }
      .crmfix-settings-weblogin [data-role='web-login-status'] { margin: 0 0 10px; }
      .crmfix-settings-weblogin [data-role='web-login-status'].is-error { color: var(--cf-err); }
      @media (max-width: 600px) {
        .crmfix-settings-overlay { padding: 10px; }
        .crmfix-settings-weblogin .crmfix-settings-toolbar > .cf-btn { flex: 1 1 160px; }
      }
      /* Связка и склад скрыты под одним раскрывающимся блоком карточки. */
      .crmfix-settings-supplier details { margin-top: 10px; }
      .crmfix-settings-supplier summary { cursor: pointer; color: var(--cf-text-2); font-size: 12px; }

      @media (prefers-reduced-motion: reduce) {
        .crmfix-settings-overlay, .crmfix-settings-dialog { animation: none !important; transition: none !important; }
      }
    `;
    document.head.appendChild(style);
  }

  // ---------- скрытие нативного чата поддержки ----------
  // Надёжного стабильного селектора у виджета CrmFix в этом сеансе нет (часто
  // это сторонний скрипт с хэшированными классами). Поэтому ищем плавающий
  // элемент в правом нижнем углу по названию/атрибутам и скрываем его через
  // display:none. Наши элементы (кнопка и окно) исключены явно.
  const CHAT_SELECTORS = [
    "#jivo_container", "#jivoiframecontainer", "#jivo_top-widget",
    "#talkme-widget", "#tawk-bubble", ".intercom-lightweight-app",
    "[class*='chat-widget']", "[class*='support-chat']", "[class*='chat-support']",
    "[class*='support-widget']", "[id*='supportChat']", "[id*='chatSupport']",
    "[title*='Чат поддержки' i]", "[aria-label*='Чат поддержки' i]",
    "[title*='Поддержк' i]", "[aria-label*='Поддержк' i]"
  ];
  const CHAT_WORD_RE = /чат|поддерж|support|chat|jivo|talkme|tawk|intercom/i;

  function isOwnElement(el) {
    return Boolean(el && (
      el.id === HOST_ID || el.id === MODAL_ID ||
      (typeof el.closest === "function" && (el.closest("#" + HOST_ID) || el.closest("#" + MODAL_ID)))
    ));
  }

  function hideNativeSupportChat() {
    const seen = new Set();
    function hide(el) {
      if (!el || seen.has(el) || isOwnElement(el)) return;
      seen.add(el);
      const cs = typeof getComputedStyle === "function" ? getComputedStyle(el) : null;
      const rect = typeof el.getBoundingClientRect === "function" ? el.getBoundingClientRect() : null;
      if (!cs || !rect || !rect.width || !rect.height) return;
      // Только плавающий виджет в правом нижнем углу — не обычный контент CRM.
      const floating = cs.position === "fixed" || cs.position === "absolute";
      const corner = rect.right > window.innerWidth - 360 && rect.bottom > window.innerHeight - 360;
      if (!floating || !corner) return;
      el.dataset.cfmodChatHidden = "1";
      el.style.setProperty("display", "none", "important");
    }
    for (const selector of CHAT_SELECTORS) {
      try { $$(selector).forEach(hide); } catch (_) { /* селектор не поддержан — пропускаем */ }
    }
    for (const el of $$("div, section, aside, iframe, button")) {
      if (isOwnElement(el)) continue;
      const attrs = Array.from(el.attributes || []).map((a) => a.name + "=" + a.value).join(" ");
      const text = (el.textContent || "").trim().slice(0, 80);
      if (CHAT_WORD_RE.test(attrs) || CHAT_WORD_RE.test(text)) hide(el);
    }
  }

  // ---------- плавающая кнопка на месте чата поддержки ----------

  function ensureHost() {
    let host = document.getElementById(HOST_ID);
    if (host && host.__cfSettingsRoot) return host;
    if (!host) {
      host = document.createElement("span");
      host.id = HOST_ID;
      document.documentElement.appendChild(host);
    }
    const root = host.attachShadow ? host.attachShadow({ mode: "open" }) : host;
    host.__cfSettingsRoot = root;
    root.innerHTML = `
      <style>
        :host {
          all: initial;
          position: fixed; right: 20px; bottom: 20px; z-index: ${BUTTON_Z};
          display: block; font: var(--cf-font-size) / var(--cf-line-height) var(--cf-font);
          color: var(--cf-text);
        }
        :host([hidden]) { display: none !important; }
        /* Right drawer (comments/movements) и Todo выезжают поверх CRM.
           Класс ставит общий механизм сдвига плавающих виджетов. */
        :host(.crmfix-widget-shifted) {
          transform: translateX(var(--cf-widget-shift));
          transition: transform var(--cf-motion-fast) var(--cf-ease-out);
        }
        @media (prefers-reduced-motion: reduce) {
          :host(.crmfix-widget-shifted) { transition: none !important; }
        }
        * { box-sizing: border-box; }
        .trigger {
          display: inline-flex; align-items: center; justify-content: center;
          width: 48px; height: 48px; padding: 0; border-radius: 50%; cursor: pointer;
          border: 1px solid var(--cf-btn-border); background: var(--cf-btn-bg);
          color: var(--cf-btn-text); box-shadow: var(--cf-shadow-3);
          transition: border-color var(--cf-motion-fast), background var(--cf-motion-fast), color var(--cf-motion-fast);
        }
        .trigger:hover, .trigger[data-open="true"] {
          border-color: var(--cf-btn-hover-border); color: var(--cf-btn-hover-text);
          background: var(--cf-btn-hover-bg);
        }
        .trigger:active {
          border-color: var(--cf-btn-active-border); color: var(--cf-btn-active-text);
          background: var(--cf-btn-active-bg); box-shadow: none;
        }
        .trigger:focus-visible {
          outline: var(--cf-btn-focus-width) solid var(--cf-btn-focus-border);
          outline-offset: var(--cf-btn-focus-offset);
          box-shadow: var(--cf-btn-focus-shadow);
        }
        .trigger svg { width: 22px; height: 22px; display: block; }
      </style>
      <button type="button" class="trigger" aria-label="Настройки CFMod" title="Настройки CFMod"
              aria-haspopup="dialog" aria-expanded="false" data-open="false">
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"
             stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="3"></circle>
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path>
        </svg>
      </button>
    `;
    ensureUiStyles();
    if (window.__cfUi && typeof window.__cfUi.injectUiStyles === "function") {
      window.__cfUi.injectUiStyles(root);
    }
    const trigger = root.querySelector(".trigger");
    if (trigger) trigger.addEventListener("click", () => toggleModal());
    return host;
  }

  function setButtonOpen(open) {
    const host = document.getElementById(HOST_ID);
    if (host) {
      if (open) host.setAttribute("hidden", "");
      else host.removeAttribute("hidden");
    }
    const trigger = host && host.__cfSettingsRoot && host.__cfSettingsRoot.querySelector(".trigger");
    if (!trigger) return;
    trigger.setAttribute("data-open", open ? "true" : "false");
    trigger.setAttribute("aria-expanded", open ? "true" : "false");
  }

  // ---------- модальное окно ----------

  let modalEl = null;

  function fullSettingsUrl() {
    try {
      return chrome.runtime.getURL("options.html");
    } catch (_) {
      return "options.html";
    }
  }

  const replayOpenAnim = window.__cfUiDom.replayOpenAnim;

  function ensureModal() {
    if (modalEl && document.documentElement.contains(modalEl)) return modalEl;
    injectStyle();
    ensureUiStyles();
    modalEl = document.createElement("div");
    modalEl.id = MODAL_ID;
    modalEl.className = "crmfix-settings-overlay";
    modalEl.setAttribute("hidden", "");
    modalEl.innerHTML = `
      <div class="crmfix-settings-dialog cf-panel cf-anim-pop" role="dialog" aria-modal="true" aria-label="Настройки CFMod">
        <div class="crmfix-settings-head">
          <span class="crmfix-settings-mark">CF</span>
          <div class="crmfix-settings-headtext">
            <h2 class="crmfix-settings-title">Настройки CFMod</h2>
            <span class="crmfix-settings-sub">Поставщики, сессии и параметры проверки</span>
          </div>
          <button type="button" class="crmfix-settings-close cf-panel__close" data-act="close" aria-label="Закрыть настройки">✕</button>
        </div>
        <div class="crmfix-settings-body cf-body" data-role="body" aria-live="polite"></div>
        <div class="crmfix-settings-foot cf-footer">
          <div class="crmfix-settings-status" data-role="status" role="status" aria-live="polite"></div>
          <div class="crmfix-settings-actions">
            <button type="button" class="cf-btn cf-btn--ghost" data-act="refresh">Обновить</button>
            <button type="button" class="cf-btn cf-btn--primary" data-act="close">Готово</button>
          </div>
        </div>
      </div>
    `;
    document.documentElement.appendChild(modalEl);
    modalEl.addEventListener("click", onModalClick);
    modalEl.addEventListener("change", onModalChange);
    document.addEventListener("keydown", onModalKeydown);
    return modalEl;
  }

  function isModalOpen() {
    return Boolean(modalEl && !modalEl.hasAttribute("hidden"));
  }

  function setStatus(text, isError) {
    if (!modalEl) return;
    const el = $("[data-role='status']", modalEl);
    if (!el) return;
    el.textContent = text || "";
    el.classList.toggle("is-error", Boolean(isError));
  }

  const spinnerNode = window.__cfUiDom.spinnerNode;

  function toggleModal() {
    if (isModalOpen()) closeModal();
    else openModal();
  }

  async function openModal() {
    ensureUiStyles();
    hideNativeSupportChat();
    const el = ensureModal();
    if (!el) return;
    el.removeAttribute("hidden");
    replayOpenAnim(el, "cf-anim-fade");
    const dialog = $(".crmfix-settings-dialog", el);
    replayOpenAnim(dialog, "cf-anim-pop");
    setButtonOpen(true);
    renderBody();
    const closeBtn = $(".crmfix-settings-close", el);
    if (closeBtn) {
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => closeBtn.focus());
      else closeBtn.focus();
    }
    await ensureData();
  }

  function closeModal() {
    if (!modalEl) return;
    stopWebLoginTimers();
    modalEl.setAttribute("hidden", "");
    modalEl.classList.remove("cf-anim-fade");
    const dialog = $(".crmfix-settings-dialog", modalEl);
    if (dialog) dialog.classList.remove("cf-anim-pop");
    setButtonOpen(false);
    const host = document.getElementById(HOST_ID);
    const trigger = host && host.__cfSettingsRoot && host.__cfSettingsRoot.querySelector(".trigger");
    if (trigger && typeof trigger.focus === "function") trigger.focus();
  }

  function onModalKeydown(e) {
    if (e.key === "Escape" && isModalOpen()) {
      e.stopPropagation();
      closeModal();
    }
  }

  function onModalClick(e) {
    const actEl = e.target.closest("[data-act]");
    if (!actEl || !modalEl.contains(actEl)) {
      if (e.target === modalEl) closeModal();
      return;
    }
    // Поля формы сохраняются по change, а не по клику: иначе клик по <select>
    // перерисует список и «съест» ещё не открытый выпадающий список.
    const tag = actEl.tagName;
    if (tag === "SELECT" || tag === "INPUT" || tag === "TEXTAREA") return;
    const act = actEl.dataset.act;
    if (act === "close") { closeModal(); return; }
    if (act === "settings-tab") {
      state.settingsTab = String(actEl.dataset.tab || "suppliers");
      renderBody();
      return;
    }
    if (act === "full-settings") { openFullSettings(e); return; }
    if (act === "refresh") { loadAll(true); return; }
    if (act === "catalog-refresh") { loadCatalog(true).then(() => renderBody()); return; }
    if (act === "keepalive-open") { openSupplierTabs(); return; }
    if (act === "courier-sync" || act === "courier-process") {
      courierAction(act === "courier-sync" ? "COURIER_DIRECTORY_SYNC" : "COURIER_PROCESS");
      return;
    }
    if (act === "del-mapping") { deleteMapping(actEl.dataset.key); return; }
    if (act === "kp-tier-add") { kpAddTier(); return; }
    if (act === "kp-tier-remove") { kpRemoveTier(actEl.dataset.index); return; }
    if (act === "kp-cond-add") { kpAddCondition(actEl.dataset.scope); return; }
    if (act === "kp-cond-add-range") { kpAddCostRangeCondition(actEl.dataset.scope); return; }
    if (act === "kp-cond-remove") { kpRemoveCondition(actEl.dataset.scope, actEl.dataset.index); return; }
    if (act === "kp-pricing-reset") { kpResetPricing(); return; }
    if (act === "kp-save") { void kpSaveDraft(); return; }
    if (act === "kp-discard") { kpDiscardDraft(); return; }
    if (act === "update-check") { checkUpdate(); return; }
    if (act === "update-apply") { applyUpdate(); return; }
    if (act === "check-now") { checkNow(actEl); return; }
    if (act === "web-login-start" || act === "web-login-new") { startWebLogin(); return; }
    if (act === "web-login-copy") { copyWebLoginLink(); return; }
    if (act === "web-login-open") { openWebLoginLink(); return; }
  }

  function onModalChange(e) {
    const el = e.target.closest("[data-act]");
    if (!el || !modalEl.contains(el)) return;
    const act = el.dataset.act;
    if (act === "catalog-link-field") saveCatalogLinkField(el);
    else if (act === "setting") saveSetting(el);
    else if (act === "kp-margin") kpSetMargin(el);
    else if (act === "kp-tier-field") kpSetTierField(el);
    else if (act === "kp-pricing-mode") kpSetPricingMode(el);
    else if (act === "kp-line-rule") kpSetLineRule(el);
    else if (act === "kp-flag-mul") kpSetFlagMultiplier(el);
    else if (act === "kp-cond-field") kpSetConditionField(el);
    else if (act === "kp-rule-scope") {
      state.kpRuleScope = String(el.value || "_default");
      renderBody();
    }
    else if (act === "catalog-search") {
      state.catalogQuery = String(el.value || "");
      loadCatalog(false).then(() => renderBody());
    } else if (act === "catalog-enabled") {
      setCatalogEnabled(el.dataset.key, Boolean(el.checked));
    }
  }

  /**
   * Ссылка «Полные настройки» ведёт на chrome.runtime.getURL("options.html").
   * В content-скрипте openOptionsPage может быть недоступен: тогда не глушим
   * событие и даём сработать обычной навигации по <a href>.
   */
  function openFullSettings(event) {
    try {
      if (chrome.runtime && typeof chrome.runtime.openOptionsPage === "function") {
        if (event && typeof event.preventDefault === "function") event.preventDefault();
        chrome.runtime.openOptionsPage();
      }
    } catch (_) {
      /* ниже — обычная навигация по ссылке */
    }
  }

  // ---------- данные ----------

  async function ensureData() {
    if (!state.loaded) {
      await loadAll(true);
      return;
    }
    const res = await send({ type: "GET_STATE" });
    if (res && res.ok) {
      state.settings = res.settings || state.settings;
      renderBody();
    }
  }

  async function loadAll(full) {
    if (state.loading) return;
    state.loading = true;
    if (!state.loaded) setStatus("Загружаю настройки…");
    try {
      const res = await send({ type: "GET_STATE" });
      if (!res || !res.ok) throw new Error((res && res.error) || "Не удалось загрузить настройки");
      state.settings = res.settings || {};
      // Сервер — источник истины для КП. Локальные настройки — только fallback/offline.
      try {
        const kp = await send({ type: "KP_PRICING_GET" });
        if (kp && kp.ok && kp.kpPricing && typeof kp.kpPricing === "object") {
          state.settings = { ...state.settings, kpPricing: kp.kpPricing };
        }
      } catch (_) { /* offline: остаёмся на локальном kpPricing */ }
      state.loaded = true;
      renderBody();

      // Справочники — по возможности: часть из них требует токена CrmFix.
      const tasks = [
        send({ type: "LIST_PARSERS" }).then((r) => {
          if (r && r.ok && Array.isArray(r.parsers)) state.parsers = r.parsers;
        }),
        send({ type: "LIST_WAREHOUSES" }).then((r) => {
          if (r && r.ok && Array.isArray(r.suppliers)) state.warehouses = r.suppliers;
        }),
        send({ type: "CRM_SUPPLIERS" }).then((r) => {
          if (r && r.ok && Array.isArray(r.suppliers)) state.crmSuppliers = r.suppliers;
        }),
        loadUpdateStatus(),
        loadCatalog()
      ];
      await Promise.all(tasks);
      renderBody();
      setStatus(full ? "Настройки обновлены" : "");
    } catch (err) {
      setStatus(String((err && err.message) || err), true);
      renderBody();
    } finally {
      state.loading = false;
    }
  }

  /** Селектор поля, чтобы вернуть фокус после перерисовки списка. */
  function fieldSelector(el) {
    if (!el || !el.dataset) return null;
    const parts = [];
    if (el.dataset.act) parts.push(`[data-act='${el.dataset.act}']`);
    if (el.dataset.field) parts.push(`[data-field='${el.dataset.field}']`);
    if (el.dataset.key !== undefined) parts.push(`[data-key='${el.dataset.key}']`);
    return parts.length ? parts.join("") : null;
  }

  async function save(patch, okLabel) {
    setStatus("Сохраняю…");
    const active = document.activeElement;
    const focusSel = modalEl && modalEl.contains(active) ? fieldSelector(active) : null;
    const res = await send({ type: "SAVE_SETTINGS", settings: patch });
    if (!res || !res.ok) {
      setStatus((res && res.error) || "Не удалось сохранить настройки", true);
      return false;
    }
    state.settings = res.settings || state.settings;
    renderBody();
    if (focusSel) {
      const next = $(focusSel, modalEl);
      if (next && typeof next.focus === "function") next.focus();
    }
    setStatus(okLabel || "Сохранено");
    return true;
  }

  // ---------- сохранение полей ----------

  function linkValue(el) {
    if (el.type === "checkbox") return el.checked;
    return el.value;
  }

  /** Все признаки поставщика — для сопоставления карточки реестра и связки. */
  function identityValues(supplier) {
    const values = new Set();
    for (const value of [
      supplier && supplier.id,
      supplier && supplier.key,
      supplier && supplier.parser,
      supplier && supplier.name,
      supplier && supplier.crmfixName,
      supplier && supplier.origin
    ]) {
      const item = normName(value);
      if (item) values.add(item);
    }
    // Псевдонимы реального парсера: старая связка может хранить CRM-имя, а
    // карточка реестра — ключ парсера (и наоборот).
    const parser = parserInfo(parserKeyFor(supplier));
    if (parser) {
      for (const value of [parser.key, parser.crmfixName, parser.label, parser.origin]) {
        const item = normName(value);
        if (item) values.add(item);
      }
    }
    return values;
  }

  /** Стабильный ключ карточки: ключ реального парсера важнее CRM Id. */
  function catalogKey(supplier) {
    const parser = parserKeyFor(supplier);
    return String(
      parser || (supplier && (supplier.id || supplier.key || supplier.parser || supplier.name)) || ""
    );
  }

  function findCatalogSupplier(key) {
    const target = normName(key);
    return state.catalog.find((s) => identityValues(s).has(target)) || null;
  }

  /** Индекс связки по ключу карточки; старые индексы массива больше не используются. */
  function findLinkIndex(links, supplier, key) {
    const values = identityValues(supplier);
    const target = normName(key);
    if (target) values.add(target);
    for (let i = 0; i < links.length; i += 1) {
      if (!links[i]) continue;
      for (const value of identityValues(links[i])) {
        if (values.has(value)) return i;
      }
    }
    return -1;
  }

  /** Заготовка связки для поставщика, у которого её ещё нет в настройках. */
  function linkFromSupplier(supplier, key) {
    const s = supplier || { key };
    const parserKey = parserKeyFor(s) || s.key || s.parser || "";
    return {
      id: s.id || "",
      key: parserKey,
      name: s.label || s.name || s.crmfixName || key,
      parser: parserKey,
      origin: s.origin || "",
      enabled: s.enabled !== false,
      fulfillment: "",
      payment: "",
      warehouseId: "",
      warehouseName: ""
    };
  }

  /** Сохранить поле «Связка и склад» по ключу каталога, а не по индексу. */
  async function saveCatalogLinkField(el) {
    if (!state.settings) return;
    const key = el.dataset.key;
    const field = el.dataset.field;
    if (!key || !field) return;
    const supplier = findCatalogSupplier(key);
    const links = linksCopy();
    let index = findLinkIndex(links, supplier, key);
    if (index < 0) {
      links.push(linkFromSupplier(supplier, key));
      index = links.length - 1;
    }
    const link = { ...links[index] };
    const value = linkValue(el);

    if (field === "parser") {
      link.parser = String(value || "");
      const parser = parserInfo(link.parser);
      if (parser && !link.origin) link.origin = parser.origin || "";
      link.warehouseId = "";
      link.warehouseName = "";
    } else if (field === "warehouseId") {
      link.warehouseId = String(value || "");
      const info = findWarehouse(link);
      const selected = info && Array.isArray(info.warehouses)
        ? info.warehouses.find((w) => String(w && (w.id || w.Id) || "") === link.warehouseId)
        : null;
      link.warehouseName = selected ? String(selected.name || selected.Name || "") : "";
    } else if (field === "id") {
      link.id = String(value || "");
      const crm = state.crmSuppliers.find((s) => String(s.id) === link.id);
      if (crm) link.name = crm.name;
    } else {
      link[field] = String(value || "");
    }

    links[index] = link;
    await save({ supplierLinks: links }, "Связка сохранена");
  }

  /** Границы числовых настроек — как в popup/options, чтобы значения не «уезжали». */
  const NUMBER_LIMITS = {
    daysBack: [1, 365, 14],
    autoCheckMinutes: [5, 1440, 10],
    sumTolerancePercent: [0, 20, 3],
    windowBeforeDays: [0, 60, 1],
    windowAfterDays: [0, 60, 21],
    supplierKeepAliveMinutes: [1, 1440, 10]
  };

  async function saveSetting(el) {
    const field = el.dataset.field;
    if (!field) return;
    let value;
    if (el.type === "checkbox") {
      value = el.checked;
    } else if (el.type === "number") {
      const limits = NUMBER_LIMITS[field];
      const parsed = Number(el.value);
      if (limits) {
        const base = Number.isFinite(parsed) ? parsed : limits[2];
        value = Math.min(Math.max(Math.round(base), limits[0]), limits[1]);
      } else {
        value = Number.isFinite(parsed) ? parsed : 0;
      }
    } else {
      value = el.value;
    }
    const patch = {};
    patch[field] = value;
    await save(patch, "Настройка сохранена");
  }

  function linksCopy() {
    return Array.isArray(state.settings && state.settings.supplierLinks)
      ? state.settings.supplierLinks.map((l) => ({ ...l }))
      : [];
  }

  async function courierAction(type) {
    setStatus(type === "COURIER_DIRECTORY_SYNC"
      ? "Обновляю справочник курьера из CrmFix…"
      : "Выполняю команды прихода…");
    const res = await send({ type });
    if (!res || !res.ok) {
      setStatus((res && res.error) || "Курьер недоступен. Откройте CrmFix и повторите.", true);
      return;
    }
    if (type === "COURIER_DIRECTORY_SYNC") {
      setStatus(`Справочник сохранён: СЦ ${(res.serviceCenters || []).length}, сотрудников ${(res.employees || []).length}.`);
    } else {
      setStatus(`Команд выполнено: ${res.done || 0}.`);
    }
  }

  async function openSupplierTabs() {
    setStatus("Открываю и группирую вкладки поставщиков…");
    const res = await send({ type: "SUPPLIER_TABS_KEEPALIVE" });
    if (res && res.ok) {
      setStatus(`Готово. Открыто: ${res.opened || 0}, закрыто дублей: ${res.closed || 0}, в группе: ${res.grouped || 0}, обновлено: ${res.reloaded || 0}.`);
    } else {
      setStatus((res && res.error) || "Не удалось открыть вкладки поставщиков.", true);
    }
  }

  /** Подтянуть динамический реестр; query уходит в background (поиск ё→е). */
  async function loadCatalog(refresh) {
    // Отключённые записи нужны в реестре, чтобы их можно было снова включить.
    const message = {
      type: refresh ? "REFRESH_SUPPLIERS" : "LIST_SUPPLIERS",
      includeDisabled: true
    };
    if (state.catalogQuery) message.query = state.catalogQuery;
    const res = await send(message);
    if (res && res.ok && Array.isArray(res.suppliers)) {
      state.catalog = res.suppliers;
    } else if (res && !res.ok) {
      setStatus((res && res.error) || "Не удалось загрузить реестр поставщиков.", true);
    }
    return state.catalog;
  }

  async function setCatalogEnabled(key, enabled) {
    const res = await send({ type: "SET_SUPPLIER_ENABLED", key, enabled });
    if (!res || !res.ok) {
      setStatus((res && res.error) || "Не удалось изменить поставщика.", true);
      return;
    }
    // Оповещаем остальные панели этой вкладки: склады и поиск перечитают
    // состояние без перезагрузки страницы. Service worker не может сделать
    // dispatch сам — window есть только у контент-скрипта.
    window.dispatchEvent(new CustomEvent("cf-suppliers-changed", {
      detail: { key: res.key || key, enabled: Boolean(res.enabled) }
    }));
    await loadCatalog(true);
    renderBody();
    setStatus(enabled ? "Поставщик включён" : "Поставщик отключён");
  }

  async function deleteMapping(key) {
    if (!state.settings || !key) return;
    const next = { ...(state.settings.partMappings || {}) };
    delete next[key];
    await save({ partMappings: next }, "Правило удалено");
  }

  // ---------- обновление расширения (Q3) ----------

  function applyUpdateResponse(res) {
    if (!res || !res.ok || !res.data) {
      setStatus((res && res.error) || "Не удалось получить статус обновления.", true);
      return null;
    }
    state.update = res.data;
    renderBody();
    return state.update;
  }

  async function loadUpdateStatus() {
    return applyUpdateResponse(await send({ type: "UPDATE_STATUS" }));
  }

  async function checkUpdate() {
    setStatus("Проверяю обновление…");
    const res = await send({ type: "UPDATE_CHECK" });
    const update = applyUpdateResponse(res);
    if (!update) return;
    if (update.phase === "verified" && update.pendingConfirm) {
      setStatus(`Версия ${update.availableVersion} проверена. Подтвердите распаковку.`);
    } else if (update.lastError) {
      setStatus(update.lastError, true);
    } else if (update.phase === "idle") {
      setStatus("Обновлений нет.");
    } else {
      setStatus("");
    }
  }

  async function applyUpdate() {
    const update = state.update;
    if (!update || !update.pendingConfirm) {
      setStatus("Сначала проверьте обновление.", true);
      return;
    }
    // Явное подтверждение пользователя: без него service worker не распакует
    // архив и не покажет приглашение перезагрузить расширение («↻»).
    if (typeof window.confirm === "function") {
      const ok = window.confirm(
        `Распаковать проверенную версию ${update.availableVersion}? ` +
        "После этого в chrome://extensions нужно вручную нажать «↻»."
      );
      if (!ok) return;
    }
    setStatus("Распаковываю обновление…");
    const res = await send({ type: "UPDATE_APPLY", confirm: true });
    const next = applyUpdateResponse(res);
    if (!next) return;
    setStatus("Архив распакован. Нажмите «↻» в chrome://extensions, чтобы применить.");
  }

  /** Принудительная сверка заказов вне таймера авто-проверки. */
  async function checkNow(button) {
    if (!button || button.disabled) return;
    button.disabled = true;
    button.setAttribute("aria-label", "Проверяю");
    button.replaceChildren(spinnerNode());
    const res = await send({ type: "CHECK" });
    button.disabled = false;
    button.removeAttribute("aria-label");
    button.textContent = "Проверить сейчас";
    if (res && res.ok) {
      const issues = Number(res.issues) || 0;
      setStatus(issues ? `Проверка: расхождений ${issues}.` : "Проверка: расхождений нет.");
    } else {
      setStatus((res && res.error) || "Не удалось проверить заказы.", true);
    }
  }

  // ---------- авторизация веб-клиента ----------
  // Модалка не делает сетевых запросов: вся работа с локальным API и конфигом
  // живёт в background. Здесь только команда, офлайн-QR и отображение статуса.

  function webLoginQrImage(qrUrl) {
    try {
      if (window.__cfMessengerQr && typeof window.__cfMessengerQr.renderQrDataUrl === "function") {
        return window.__cfMessengerQr.renderQrDataUrl(qrUrl, { size: 220 }) || "";
      }
    } catch (_) {
      /* офлайн-энкодер недоступен — покажем понятную ошибку ниже */
    }
    return "";
  }

  // Локальный API отдаёт expiresAt строкой ISO (см. shared/web-login.js).
  // Number("2026-...Z") === NaN, из-за чего код немедленно считался истёкшим.
  function webLoginExpiresAt(value) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    const parsed = typeof value === "string" ? Date.parse(value) : NaN;
    return Number.isFinite(parsed) ? parsed : NaN;
  }

  function webLoginExpired() {
    const login = state.webLogin;
    if (!login || !login.qrUrl) return false;
    const expires = webLoginExpiresAt(login.expiresAt);
    return Number.isFinite(expires) && expires <= Date.now();
  }

  function stopWebLoginTimers() {
    if (state.webLoginTimer) {
      clearTimeout(state.webLoginTimer);
      state.webLoginTimer = null;
    }
    if (state.webLoginPollTimer) {
      clearInterval(state.webLoginPollTimer);
      state.webLoginPollTimer = null;
    }
    if (state.webLoginTickTimer) {
      clearInterval(state.webLoginTickTimer);
      state.webLoginTickTimer = null;
    }
  }

  function webLoginCountdown() {
    const expires = webLoginExpiresAt(state.webLogin && state.webLogin.expiresAt);
    if (!Number.isFinite(expires)) return "";
    const left = Math.max(0, expires - Date.now());
    const total = Math.floor(left / 1000);
    return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
  }

  function webLoginStatusText() {
    const login = state.webLogin || {};
    if (login.loading) return "Создаю код…";
    if (login.error) return login.error;
    if (webLoginExpired()) return "Срок действия кода истёк. Создайте новый код.";
    if (login.status === "used") return "Вход выполнен. Можно закрыть окно.";
    if (login.status === "link_required") {
      return "Код подтверждён. В веб-клиенте введите код приглашения сотрудника или войдите по логину и паролю.";
    }
    if (login.qrUrl) {
      const left = webLoginCountdown();
      return left ? `Ожидаю вход. Код действует ещё ${left}.` : "Ожидаю вход.";
    }
    return "Отсканируйте код в веб-клиенте. Он одноразовый и действует 5 минут.";
  }

  /** Обновляет только строку статуса: QR и поле ввода не перерисовываются. */
  function refreshWebLoginStatus() {
    if (!modalEl) return;
    const el = $("[data-role='web-login-status']", modalEl);
    if (!el) return;
    el.textContent = webLoginStatusText();
    el.classList.toggle("is-error", Boolean(
      (state.webLogin && state.webLogin.error) || webLoginExpired()
    ));
  }

  async function pollWebLoginStatus() {
    const login = state.webLogin;
    if (!login || login.loading || !login.sessionId || !login.claimToken) return;
    if (webLoginExpired() || login.status === "used") return;
    const res = await send({
      type: "WEB_LOGIN_STATUS",
      sessionId: login.sessionId,
      claimToken: login.claimToken
    });
    // Пока шёл запрос, пользователь мог создать новый код.
    if (state.webLogin !== login) return;
    if (res && res.ok) login.status = String(res.status || "");
    if (login.status === "used") {
      stopWebLoginTimers();
      renderBody();
      return;
    }
    refreshWebLoginStatus();
  }

  function scheduleWebLoginExpiry() {
    stopWebLoginTimers();
    const expires = webLoginExpiresAt(state.webLogin && state.webLogin.expiresAt);
    if (!Number.isFinite(expires)) return;
    if (typeof setInterval === "function") {
      state.webLoginTickTimer = setInterval(() => {
        if (webLoginExpired()) {
          stopWebLoginTimers();
          renderBody();
          return;
        }
        refreshWebLoginStatus();
      }, 1000);
      state.webLoginPollTimer = setInterval(() => { void pollWebLoginStatus(); }, 2000);
    }
    const delay = Math.min(Math.max(0, expires - Date.now()) + 250, 300_250);
    state.webLoginTimer = setTimeout(() => {
      state.webLoginTimer = null;
      if (!webLoginExpired()) return;
      stopWebLoginTimers();
      renderBody();
    }, delay);
  }

  async function startWebLogin() {
    if (state.webLogin && state.webLogin.loading) return;
    stopWebLoginTimers();
    state.webLogin = { loading: true, error: "", qrUrl: "", expiresAt: null, status: "" };
    renderBody();
    setStatus("Создаю код для веб-клиента…");
    const res = await send({ type: "WEB_LOGIN_START" });
    if (!res || !res.ok) {
      const error = (res && res.error) || "Не удалось создать код. Попробуйте ещё раз.";
      state.webLogin = { loading: false, error, qrUrl: "", expiresAt: null, status: "" };
      renderBody();
      setStatus(error, true);
      return;
    }
    state.webLogin = {
      loading: false,
      error: "",
      qrUrl: String(res.qrUrl || ""),
      sessionId: String(res.sessionId || ""),
      claimToken: String(res.claimToken || ""),
      status: "",
      expiresAt: res.expiresAt || null
    };
    scheduleWebLoginExpiry();
    renderBody();
    setStatus("");
  }

  async function copyWebLoginLink() {
    const url = String((state.webLogin && state.webLogin.qrUrl) || "");
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setStatus("Ссылка скопирована.");
    } catch (_) {
      const input = modalEl && $("[data-role='web-login-url']", modalEl);
      if (input) {
        input.focus();
        if (typeof input.select === "function") input.select();
      }
      setStatus("Скопируйте ссылку из поля вручную.", true);
    }
  }

  function openWebLoginLink() {
    const url = String((state.webLogin && state.webLogin.qrUrl) || "");
    if (!url) return;
    try {
      window.open(url, "_blank", "noopener,noreferrer");
    } catch (_) {
      /* браузер заблокировал окно — остаётся поле со ссылкой */
    }
  }

  // ---------- отрисовка ----------

  function renderBody() {
    if (!modalEl) return;
    const body = $("[data-role='body']", modalEl);
    if (!body) return;
    if (!state.settings) {
      body.innerHTML = `<div class="cf-empty">Загружаю настройки…</div>`;
      return;
    }
    body.innerHTML = settingsHtml();
  }

  function fulfillmentOptions(current) {
    const own = current || "";
    return [
      `<option value="" ${own === "" ? "selected" : ""}>— наследовать —</option>`,
      `<option value="pickup" ${own === "pickup" ? "selected" : ""}>Самовывоз</option>`,
      `<option value="delivery" ${own === "delivery" ? "selected" : ""}>Доставка</option>`
    ].join("");
  }

  function paymentOptions(current) {
    const own = current || "";
    return [
      `<option value="" ${own === "" ? "selected" : ""}>— наследовать —</option>`,
      `<option value="cash" ${own === "cash" ? "selected" : ""}>Наличные</option>`,
      `<option value="card" ${own === "card" ? "selected" : ""}>Карта</option>`,
      `<option value="invoice" ${own === "invoice" ? "selected" : ""}>Безнал</option>`
    ].join("");
  }

  function parserSelectOptions(current) {
    const options = state.parsers.map((p) =>
      `<option value="${escapeHtml(p.key)}" ${p.key === current ? "selected" : ""}>${escapeHtml(p.label || p.key)} (${escapeHtml(p.crmfixName || "")})</option>`
    );
    if (current && !state.parsers.some((p) => p.key === current)) {
      options.unshift(`<option value="${escapeHtml(current)}" selected>${escapeHtml(current)}</option>`);
    }
    if (!options.length) options.push(`<option value="">— нет данных —</option>`);
    return options.join("");
  }

  function crmSupplierOptions(current) {
    const options = [`<option value="">— не выбран —</option>`];
    for (const s of state.crmSuppliers) {
      options.push(`<option value="${escapeHtml(s.id)}" ${String(s.id) === String(current || "") ? "selected" : ""}>${escapeHtml(s.name)}</option>`);
    }
    if (current && !state.crmSuppliers.some((s) => String(s.id) === String(current))) {
      options.push(`<option value="${escapeHtml(current)}" selected>${escapeHtml(current)}</option>`);
    }
    return options.join("");
  }

  function warehouseOptions(link) {
    const info = findWarehouse(link);
    const current = String(link.warehouseId || "");
    const list = info && Array.isArray(info.warehouses) ? info.warehouses : [];
    const options = [`<option value="">— не выбран —</option>`];
    for (const w of list) {
      const id = String((w && (w.id || w.Id)) || "");
      if (!id) continue;
      const name = String((w && (w.name || w.Name)) || id);
      options.push(`<option value="${escapeHtml(id)}" ${id === current ? "selected" : ""}>${escapeHtml(name)}</option>`);
    }
    if (current && !list.some((w) => String((w && (w.id || w.Id)) || "") === current)) {
      options.push(`<option value="${escapeHtml(current)}" selected>${escapeHtml(link.warehouseName || current)}</option>`);
    }
    return options.join("");
  }

  function mappingsTableHtml() {
    const map = (state.settings && state.settings.partMappings) || {};
    const keys = Object.keys(map);
    if (!keys.length) {
      return `<div class="cf-empty">Правил пока нет — они появятся, когда вы классифицируете незнакомую номенклатуру.</div>`;
    }
    const rows = keys.map((key) => {
      const m = map[key] || {};
      const works = Array.isArray(m.works) ? m.works.map((w) => w && w.name).filter(Boolean) : [];
      return `
        <tr>
          <td>${escapeHtml(m.name || key)}</td>
          <td>${escapeHtml(m.folderName || "Склад")}</td>
          <td>${escapeHtml(m.typeId || "")}</td>
          <td>${escapeHtml(m.deviceModel || "")}</td>
          <td>${escapeHtml(works.join(", "))}</td>
          <td><button type="button" class="cf-btn cf-btn--ghost" data-act="del-mapping" data-key="${escapeHtml(key)}">Удалить</button></td>
        </tr>
      `;
    }).join("");
    return `
      <table class="crmfix-settings-table">
        <thead><tr><th>Название</th><th>Группа</th><th>Тип</th><th>Модель</th><th>Услуги</th><th></th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    `;
  }

  /** Одна карточка реестра: включатель и раскрывающаяся связка со складом. */
  function catalogCardHtml(supplier) {
    const key = catalogKey(supplier);
    const links = Array.isArray(state.settings && state.settings.supplierLinks)
      ? state.settings.supplierLinks
      : [];
    const index = findLinkIndex(links, supplier, key);
    const link = index >= 0 ? links[index] : linkFromSupplier(supplier, key);
    const info = findWarehouse(link);
    const parser = parserInfo(link.parser);
    const tags = [];
    if (supplier.marketplace) tags.push("маркетплейс");
    if (supplier.internal) tags.push("внутренний");
    // Ярлык ставим только по подлинному парсерному ключу: устаревшие
    // CRM-строки с parser/key не должны выглядеть как парсеры сайта.
    if (supplier.source === "parser" && (supplier.parser || supplier.key)) {
      tags.push("парсер сайта");
    }
    return `
      <div class="crmfix-settings-supplier cf-card">
        <div class="crmfix-settings-supplier-head">
          <span class="cf-card__title">${escapeHtml(supplier.name || supplier.label || key)}</span>
          <div class="crmfix-settings-supplier-actions">
            <label class="crmfix-settings-row">
              <input class="cf-checkbox" type="checkbox" data-act="catalog-enabled" data-key="${escapeHtml(key)}"
                     ${supplier.enabled !== false ? "checked" : ""} />
              Использовать
            </label>
          </div>
        </div>
        <div class="crmfix-settings-muted">
          ${escapeHtml(tags.join(" · "))}${supplier.origin ? ` · ${escapeHtml(supplier.origin)}` : ""}
        </div>
        <details class="cf-details">
          <summary>Связка и склад</summary>
          <div class="crmfix-settings-grid">
            <div class="crmfix-settings-field">
              <label>Поставщик в CrmFix</label>
              <select class="cf-select" data-act="catalog-link-field" data-key="${escapeHtml(key)}" data-field="id">${crmSupplierOptions(link.id)}</select>
            </div>
            <div class="crmfix-settings-field">
              <label>Парсер сайта</label>
              <select class="cf-select" data-act="catalog-link-field" data-key="${escapeHtml(key)}" data-field="parser">${parserSelectOptions(link.parser)}</select>
            </div>
            <div class="crmfix-settings-field">
              <label>Название связки</label>
              <input class="cf-input" type="text" data-act="catalog-link-field" data-key="${escapeHtml(key)}" data-field="name"
                     value="${escapeHtml(link.name || "")}" placeholder="${escapeHtml((parser && parser.crmfixName) || "")}" />
            </div>
            <div class="crmfix-settings-field">
              <label>Адрес сайта (origin)</label>
              <input class="cf-input" type="url" data-act="catalog-link-field" data-key="${escapeHtml(key)}" data-field="origin"
                     value="${escapeHtml(link.origin || "")}" placeholder="${escapeHtml((parser && parser.origin) || "https://…")}" />
            </div>
            <div class="crmfix-settings-field">
              <label>Самовывоз / Доставка</label>
              <select class="cf-select" data-act="catalog-link-field" data-key="${escapeHtml(key)}" data-field="fulfillment">${fulfillmentOptions(link.fulfillment)}</select>
            </div>
            <div class="crmfix-settings-field">
              <label>Оплата</label>
              <select class="cf-select" data-act="catalog-link-field" data-key="${escapeHtml(key)}" data-field="payment">${paymentOptions(link.payment)}</select>
            </div>
            <div class="crmfix-settings-field">
              <label>Склад по умолчанию</label>
              <select class="cf-select" data-act="catalog-link-field" data-key="${escapeHtml(key)}" data-field="warehouseId">${warehouseOptions(link)}</select>
              ${info && info.error ? `<span class="crmfix-settings-muted">Склады недоступны: ${escapeHtml(info.error)}</span>` : ""}
            </div>
          </div>
        </details>
      </div>
    `;
  }

  function catalogListHtml() {
    if (!state.catalog.length) {
      return `<div class="cf-empty">Поставщики пока не найдены. Нажмите «Обновить реестр».</div>`;
    }
    return state.catalog.map((supplier) => catalogCardHtml(supplier)).join("");
  }

  function updateStatusHtml() {
    const u = state.update || {};
    const phaseText = {
      idle: "Актуальная версия",
      available: "Доступна новая версия",
      downloading: "Скачивание архива",
      verified: "Архив проверен (SHA-256)",
      applying: "Распаковка",
      applied: "Распаковано — требуется «↻»",
      error: "Ошибка обновления"
    }[u.phase] || "Статус неизвестен";
    const version = u.availableVersion
      ? `${escapeHtml(u.currentVersion)} → ${escapeHtml(u.availableVersion)}`
      : escapeHtml(u.currentVersion);
    const hint = u.pendingConfirm
      ? "Архив уже скачан и SHA-256 проверен. Распаковка начнётся только после вашего подтверждения; замену файлов расширение не делает само."
      : "Проверка релиза и SHA-256 выполняются автоматически. Тихая замена файлов запрещена.";
    return `
      <section class="crmfix-settings-section">
        <h3>Обновление расширения</h3>
        <p class="crmfix-settings-hint">${hint}</p>
        <div class="crmfix-settings-grid">
          <div class="crmfix-settings-field">
            <label>Состояние</label>
            <span class="crmfix-settings-muted">${escapeHtml(phaseText)}</span>
          </div>
          <div class="crmfix-settings-field">
            <label>Версия</label>
            <span class="crmfix-settings-muted">${version}</span>
          </div>
        </div>
        ${u.lastError ? `<p class="crmfix-settings-hint is-error">${escapeHtml(u.lastError)}</p>` : ""}
        ${u.notes ? `<p class="crmfix-settings-hint">${escapeHtml(u.notes)}</p>` : ""}
        <div class="crmfix-settings-toolbar">
          <button type="button" class="cf-btn" data-act="update-check">Проверить обновление</button>
          ${u.pendingConfirm
            ? `<button type="button" class="cf-btn cf-btn--primary" data-act="update-apply">Подтвердить и распаковать</button>`
            : ""}
        </div>
      </section>
    `;
  }

  function webLoginHtml() {
    const login = state.webLogin || {};
    const expired = webLoginExpired();
    const busy = Boolean(login.loading);
    const showNew = Boolean(login.qrUrl || login.error);
    const showLink = Boolean(login.qrUrl && !expired && !login.error && login.status !== "used");
    const statusText = webLoginStatusText();

    let qrHtml = "";
    if (showLink) {
      const image = webLoginQrImage(login.qrUrl);
      qrHtml = image
        ? `<div class="crmfix-settings-qr"><img class="crmfix-settings-qr__img" src="${escapeHtml(image)}" alt="QR-код для входа в веб-клиент" width="220" height="220" /></div>`
        : `<div class="cf-empty">Не удалось нарисовать QR-код. Обновите расширение.</div>`;
    }

    return `
      <section class="crmfix-settings-section crmfix-settings-weblogin">
        <h3>Авторизация веб-клиента</h3>
        <p class="crmfix-settings-hint">
          Код создаётся локально и действует 5 минут. В QR-коде только адрес веб-клиента
          и одноразовый код; данные CrmFix никуда не отправляются.
        </p>
        <div class="crmfix-settings-qr-area" data-role="web-login-qr">${qrHtml}</div>
        <p class="crmfix-settings-muted${login.error || expired ? " is-error" : ""}"
           data-role="web-login-status" role="status" aria-live="polite">${escapeHtml(statusText)}</p>
        ${showLink ? `<input class="cf-input" type="text" readonly data-role="web-login-url"
          value="${escapeHtml(login.qrUrl)}" aria-label="Ссылка для входа в веб-клиент" />` : ""}
        <div class="crmfix-settings-toolbar">
          <button type="button" class="cf-btn cf-btn--primary" data-act="web-login-start"
            ${busy ? "disabled aria-label=\"Создаю код\"" : ""}>${busy ? `<span class="cf-spinner" aria-hidden="true"></span>` : "Авторизовать веб-клиент"}</button>
          ${showLink ? `<button type="button" class="cf-btn" data-act="web-login-copy">Скопировать ссылку</button>
          <button type="button" class="cf-btn" data-act="web-login-open">Открыть ссылку</button>` : ""}
          ${showNew ? `<button type="button" class="cf-btn" data-act="web-login-new" ${busy ? "disabled" : ""}>Создать новый код</button>` : ""}
        </div>
      </section>
    `;
  }

  function settingsTabsHtml() {
    const tabs = [
      ["suppliers", "Поставщики"],
      ["check", "Проверка"],
      ["nomenclature", "Номенклатуры"],
      ["pricing", "Коммерч. предложение"],
      ["weblogin", "Веб-клиент"],
      ["update", "Обновление"]
    ];
    const active = state.settingsTab || "suppliers";
    return `
      <div class="crmfix-settings-tabs" role="tablist">
        ${tabs.map(([id, label]) => `
          <button type="button" role="tab" class="crmfix-settings-tab${active === id ? " is-active" : ""}"
                  data-act="settings-tab" data-tab="${id}" aria-selected="${active === id}">${label}</button>
        `).join("")}
      </div>
    `;
  }

  function suppliersSectionHtml() {
    const s = state.settings || {};
    return `
      <section class="crmfix-settings-section">
        <h3>Реестр поставщиков</h3>
        <p class="crmfix-settings-hint">
          Реестр содержит только реальные парсеры сайтов. Поставщик из справочника CrmFix
          выбирается отдельным полем «Поставщик в CrmFix» внутри карточки — это и есть связка
          CRM-данных с парсером. Смена или отключение CRM-строки не выключает парсер и не ломает маркет.
          Чекбокс «Использовать» включает сам парсер в поиске, сверке, складах и удержании сессий.
        </p>
        <div class="crmfix-settings-toolbar">
          <input class="cf-input" type="search" data-act="catalog-search" data-field="catalogQuery"
                 value="${escapeHtml(state.catalogQuery)}" placeholder="Поиск поставщика: название, сайт, парсер" />
          <button type="button" class="cf-btn" data-act="catalog-refresh">Обновить реестр</button>
        </div>
        <div style="margin-top:12px;">${catalogListHtml()}</div>
      </section>

      <section class="crmfix-settings-section">
        <h3>Основной склад</h3>
        <p class="crmfix-settings-hint">
          Собственный склад CrmFix участвует в поиске «Маркета» как внутренний поставщик:
          позиции в наличии показываются первыми, до предложений сайтов.
        </p>
        <label class="crmfix-settings-row">
          <input class="cf-checkbox" type="checkbox" data-act="setting" data-field="mainWarehouse" ${s.mainWarehouse !== false ? "checked" : ""} />
          Показывать основной склад в поиске «Маркета»
        </label>
      </section>

      <section class="crmfix-settings-section">
        <h3>Сессии поставщиков (удержание вкладок)</h3>
        <p class="crmfix-settings-hint">
          Вкладки поставщиков держатся открытыми в свёрнутой группе Chrome и периодически
          перезагружаются (только неактивные), чтобы сессии не протухали. Дубли закрываются
          автоматически. Вход — вручную: расширение не логинится само.
        </p>
        <div class="crmfix-settings-grid">
          <div class="crmfix-settings-field">
            <label class="crmfix-settings-row">
              <input class="cf-checkbox" type="checkbox" data-act="setting" data-field="supplierKeepAlive" ${s.supplierKeepAlive !== false ? "checked" : ""} />
              Держать вкладки поставщиков открытыми
            </label>
          </div>
          <div class="crmfix-settings-field">
            <label>Обновлять сессии каждые, минут (1–1440)</label>
            <input class="cf-input" type="number" min="1" max="1440" data-act="setting" data-field="supplierKeepAliveMinutes" value="${num(s.supplierKeepAliveMinutes, 10)}" />
            <span class="crmfix-settings-muted">Перезагружаются только неактивные вкладки; активную расширение не трогает.</span>
          </div>
        </div>
        <div class="crmfix-settings-toolbar">
          <button type="button" class="cf-btn" data-act="keepalive-open">Открыть и сгруппировать вкладки</button>
        </div>
      </section>

      <section class="crmfix-settings-section">
        <h3>Курьер</h3>
        <p class="crmfix-settings-hint">
          Справочник филиалов и сотрудников для веб-клиента и выполнение команд прихода.
          Приход в склад делает расширение: веб-клиент только меняет статус задания.
        </p>
        <div class="crmfix-settings-toolbar">
          <button type="button" class="cf-btn" data-act="courier-sync">Обновить справочник курьера</button>
          <button type="button" class="cf-btn" data-act="courier-process">Выполнить команды прихода</button>
        </div>
      </section>
    `;
  }

  function checkSectionHtml() {
    const s = state.settings || {};
    return `
      <section class="crmfix-settings-section">
        <h3>Общие параметры проверки</h3>
        <p class="crmfix-settings-hint">
          Период и допуски, по которым заказы сверяются с закупками, а также автопроверка по расписанию.
        </p>
        <div class="crmfix-settings-grid">
          <div class="crmfix-settings-field">
            <label>Дней назад (период сверки)</label>
            <input class="cf-input" type="number" min="1" max="365" data-act="setting" data-field="daysBack" value="${num(s.daysBack, 14)}" />
            <span class="crmfix-settings-muted">Заказы за этот период сверяются с закупками.</span>
          </div>
          <div class="crmfix-settings-field">
            <label>Окно до заказа, дней</label>
            <input class="cf-input" type="number" min="0" max="60" data-act="setting" data-field="windowBeforeDays" value="${num(s.windowBeforeDays, 1)}" />
            <span class="crmfix-settings-muted">Закупка могла быть создана за N дней до заказа.</span>
          </div>
          <div class="crmfix-settings-field">
            <label>Окно после заказа, дней</label>
            <input class="cf-input" type="number" min="0" max="60" data-act="setting" data-field="windowAfterDays" value="${num(s.windowAfterDays, 21)}" />
            <span class="crmfix-settings-muted">Закупка могла быть создана через N дней после заказа.</span>
          </div>
          <div class="crmfix-settings-field">
            <label class="crmfix-settings-row">
              <input class="cf-checkbox" type="checkbox" data-act="setting" data-field="useSumMatch" ${s.useSumMatch !== false ? "checked" : ""} />
              Сверять по сумме
            </label>
            <span class="crmfix-settings-muted">Дополнительно сопоставлять закупку и заказ по сумме.</span>
          </div>
          <div class="crmfix-settings-field">
            <label>Допуск по сумме, %</label>
            <input class="cf-input" type="number" min="0" max="20" step="0.5" data-act="setting" data-field="sumTolerancePercent" value="${num(s.sumTolerancePercent, 3)}" />
            <span class="crmfix-settings-muted">Закупка совпала, если сумма в пределах ±N%.</span>
          </div>
          <div class="crmfix-settings-field">
            <label class="crmfix-settings-row">
              <input class="cf-checkbox" type="checkbox" data-act="setting" data-field="autoCheck" ${s.autoCheck !== false ? "checked" : ""} />
              Проверять автоматически
            </label>
            <span class="crmfix-settings-muted">Фоновая сверка по расписанию, без открытой вкладки.</span>
          </div>
          <div class="crmfix-settings-field">
            <label>Режим автосверки (обязательно)</label>
            <select class="cf-select" data-act="setting" data-field="checkMode">
              <option value="courier" ${(s.checkMode || "courier") === "courier" ? "selected" : ""}>С курьером</option>
              <option value="autonomous" ${s.checkMode === "autonomous" ? "selected" : ""}>Автономно</option>
            </select>
            <span class="crmfix-settings-muted">
              <b>С курьером</b> — сверка только создаёт задания; приход делает курьер.
              <b>Автономно</b> — сверка сразу проводит приход в склад.
            </span>
          </div>
          <div class="crmfix-settings-field">
            <label>Проверка вне таймера</label>
            <button type="button" class="cf-btn" data-act="check-now">Проверить сейчас</button>
            <span class="crmfix-settings-muted">Запустить сверку заказов немедленно, не дожидаясь интервала.</span>
          </div>
          <div class="crmfix-settings-field">
            <label>Интервал автопроверки, минут</label>
            <input class="cf-input" type="number" min="5" max="1440" data-act="setting" data-field="autoCheckMinutes" value="${num(s.autoCheckMinutes, 10)}" />
            <span class="crmfix-settings-muted">Как часто запускать автоматическую проверку.</span>
          </div>
        </div>
      </section>
    `;
  }

  function nomenclatureSectionHtml() {
    return `
      <section class="crmfix-settings-section">
        <h3>Правила номенклатуры</h3>
        <p class="crmfix-settings-hint">
          Когда сверка находит запчасть, которой нет в CrmFix, позиция не создаётся вслепую — применяется правило
          «название → группа, тип, модель и услуги». Новые правила добавляются при классификации незнакомой позиции;
          здесь можно проверить и удалить устаревшие.
        </p>
        <div style="overflow-x:auto;">${mappingsTableHtml()}</div>
      </section>
    `;
  }

  function updateSectionHtml() {
    return `
      ${updateStatusHtml()}
      <section class="crmfix-settings-section">
        <div class="crmfix-settings-toolbar">
          <a class="cf-btn" data-act="full-settings" href="${escapeHtml(fullSettingsUrl())}"
             target="_blank" rel="noopener noreferrer">Полные настройки</a>
        </div>
        <p class="crmfix-settings-hint" style="margin-top:8px;">
          Открывает полную страницу настроек CFMod: связки поставщиков, склады, оформление заказа и прочее.
        </p>
      </section>
    `;
  }

  function settingsHtml() {
    const tab = state.settingsTab || "suppliers";
    const section = tab === "check" ? checkSectionHtml()
      : tab === "nomenclature" ? nomenclatureSectionHtml()
      : tab === "pricing" ? pricingSectionHtml()
      : tab === "weblogin" ? webLoginHtml()
      : tab === "update" ? updateSectionHtml()
      : suppliersSectionHtml();
    return `${settingsTabsHtml()}${section}`;
  }

  // ---------- Коммерческое предложение: конструктор скидок и маржи ----------

  const KP_LINE_DEFAULT = { multiplier: 2, markup: 0, add: 590, rounding: "hundred-up", min: 0, max: null };
  const KP_WORK_KEYS = ["Дисплей", "Аккумулятор", "Шлейф плата", "outsource", "apple"];
  const KP_ROUNDING = [
    { value: "hundred-up", label: "вверх до 100 ₽" },
    { value: "hundred", label: "до 100 ₽" },
    { value: "ten", label: "до 10 ₽" },
    { value: "integer", label: "до 1 ₽" },
    { value: "none", label: "без округления" },
    { value: "end-90", label: "вверх до …90" }
  ];
  const KP_COND_FIELDS = [
    { value: "type", label: "тип работы" },
    { value: "kind", label: "вид" },
    { value: "cost", label: "себестоимость" },
    { value: "partCost", label: "цена ЗЧ" },
    { value: "part_cost", label: "цена ЗЧ (part_cost)" },
    { value: "price", label: "цена" }
  ];
  const KP_COND_OPS = [">", ">=", "<", "<=", "=", "!=", "contains", "starts", "between"];
  // Подсказки для необязательного matchType (тип работы/запчасти).
  // Совпадение регистронезависимое, пробелы по краям обрезаются.
  const KP_MATCH_TYPE_SUGGESTIONS = [
    "Дисплей",
    "Аккумулятор",
    "Шлейф плата",
    "Шлейф",
    "Камера",
    "Коннектор",
    "Разъём",
    "Динамик",
    "Микрофон",
    "Кнопка",
    "Датчик",
    "Плата",
    "Зарядная плата",
    "Антенна",
    "Корпус",
    "Задняя крышка",
    "Стекло",
    "Скотч",
    "Клей",
    "Болты",
    "Вибромотор",
    "Матрица",
    "Сенсор",
    "Проклейка"
  ];
  const KP_DEFAULT = {
    minMargin: 0.25,
    pricingMode: "smart",
    lineRules: { _default: { ...KP_LINE_DEFAULT }, workRules: {} },
    discountTiers: [
      { minItems: 2, discount: 0.03 },
      { minItems: 3, discount: 0.05 },
      { minItems: 4, discount: 0.08 },
      { minItems: 5, discount: 0.1 }
    ]
  };

  function clone(obj) {
    try { return JSON.parse(JSON.stringify(obj)); } catch (_) { return obj && typeof obj === "object" ? { ...obj } : obj; }
  }

  function kpPricing() {
    const s = (state.kpDraft && typeof state.kpDraft === "object")
      ? state.kpDraft
      : (state.settings && state.settings.kpPricing);
    if (!s || typeof s !== "object") return clone(KP_DEFAULT);
    const tiers = Array.isArray(s.discountTiers) && s.discountTiers.length
      ? s.discountTiers.map((t) => ({ minItems: Math.max(1, Math.floor(Number(t && t.minItems) || 0)), discount: Math.min(Math.max(Number(t && t.discount) || 0, 0), 0.95) })).sort((a, b) => a.minItems - b.minItems)
      : KP_DEFAULT.discountTiers.map((t) => ({ ...t }));
    const mm = Number(s.minMargin);
    const lr = s.lineRules && typeof s.lineRules === "object" ? clone(s.lineRules) : {};
    const _default = { ...KP_LINE_DEFAULT, ...((lr && lr._default) || {}) };
    const workRules = (lr && lr.workRules && typeof lr.workRules === "object") ? lr.workRules : {};
    return {
      minMargin: Number.isFinite(mm) ? Math.min(Math.max(mm, 0), 0.95) : KP_DEFAULT.minMargin,
      discountTiers: tiers,
      pricingMode: s.pricingMode === "legacy" ? "legacy" : "smart",
      lineRules: { ...lr, _default, workRules }
    };
  }

  function kpRuleScopes(p) {
    const lr = p.lineRules || {};
    const scopes = ["_default", ...KP_WORK_KEYS];
    for (const k of Object.keys(lr.workRules || {})) if (!scopes.includes(k)) scopes.push(k);
    for (const k of Object.keys(lr)) {
      if (k === "_default" || k === "workRules") continue;
      if (lr[k] && typeof lr[k] === "object" && !Array.isArray(lr[k]) && !scopes.includes(k)) scopes.push(k);
    }
    return scopes;
  }

  function kpGetRule(lineRules, scope) {
    const lr = lineRules || { _default: { ...KP_LINE_DEFAULT }, workRules: {} };
    if (scope === "_default") return { ...(lr._default || {}) };
    if (lr.workRules && lr.workRules[scope]) return { ...lr.workRules[scope] };
    if (lr[scope] && typeof lr[scope] === "object" && !Array.isArray(lr[scope])) return { ...lr[scope] };
    return {};
  }

  function kpSetRule(lineRules, scope, rule) {
    const lr = { ...(lineRules || {}) };
    lr._default = { ...(lr._default || {}) };
    lr.workRules = { ...(lr.workRules || {}) };
    const cleaned = { ...(rule || {}) };
    for (const k of Object.keys(cleaned)) if (cleaned[k] === undefined) delete cleaned[k];
    if (scope === "_default") {
      lr._default = { ...KP_LINE_DEFAULT, ...lr._default, ...cleaned };
    } else if (lr[scope] && typeof lr[scope] === "object" && !Array.isArray(lr[scope]) && !lr.workRules[scope]) {
      lr[scope] = { ...lr[scope], ...cleaned };
    } else {
      lr.workRules[scope] = { ...(lr.workRules[scope] || {}), ...cleaned };
    }
    return lr;
  }

  async function saveKpPricing(next, label) {
    setStatus("Сохраняю…");
    // Сервер — источник истины. Не молчим об ошибке: иначе cart (читает сервер) игнорирует правки.
    const server = await send({ type: "KP_PRICING_SAVE", kpPricing: next });
    if (!server || !server.ok) {
      setStatus((server && server.error) || "Не удалось сохранить настройки КП на сервере", true);
      return false;
    }
    const saved = (server.kpPricing && typeof server.kpPricing === "object") ? server.kpPricing : next;
    // Зеркалим в локальные настройки для offline fallback.
    const local = await send({ type: "SAVE_SETTINGS", settings: { kpPricing: saved } });
    if (!local || !local.ok) {
      state.settings = { ...(state.settings || {}), kpPricing: saved };
      renderBody();
      setStatus((local && local.error) || "КП сохранён на сервере, но локальный кэш не обновлён", true);
      return false;
    }
    state.settings = local.settings || { ...(state.settings || {}), kpPricing: saved };
    renderBody();
    setStatus(label || "Сохранено");
    return true;
  }

  function kpSetMargin(el) {
    const p = kpPricing();
    const parsed = Number(el.value);
    const minMargin = Math.min(Math.max(Number.isFinite(parsed) ? parsed / 100 : p.minMargin, 0), 0.95);
    kpEdit({ ...p, minMargin }, "Минимальная маржа");
  }

  function kpSetTierField(el) {
    const p = kpPricing();
    const index = Number(el.dataset.index);
    const key = el.dataset.key;
    if (!Number.isInteger(index) || index < 0 || index >= p.discountTiers.length) return;
    const tiers = p.discountTiers.map((t) => ({ ...t }));
    if (key === "minItems") tiers[index].minItems = Math.max(1, Math.floor(Number(el.value) || 1));
    else if (key === "discount") tiers[index].discount = Math.min(Math.max((Number(el.value) || 0) / 100, 0), 0.95);
    else return;
    tiers.sort((a, b) => a.minItems - b.minItems);
    let max = 0;
    for (const tier of tiers) { if (tier.discount < max) tier.discount = max; max = tier.discount; }
    kpEdit({ ...p, discountTiers: tiers }, "Скидки");
  }

  function kpAddTier() {
    const p = kpPricing();
    const tiers = p.discountTiers.map((t) => ({ ...t }));
    const maxMin = tiers.reduce((acc, t) => Math.max(acc, t.minItems), 0);
    const maxDisc = tiers.reduce((acc, t) => Math.max(acc, t.discount), 0);
    tiers.push({ minItems: maxMin + 1, discount: maxDisc });
    tiers.sort((a, b) => a.minItems - b.minItems);
    kpEdit({ ...p, discountTiers: tiers }, "Порог скидки");
  }

  function kpRemoveTier(indexRaw) {
    const p = kpPricing();
    const index = Number(indexRaw);
    if (!Number.isInteger(index) || index < 0 || index >= p.discountTiers.length) return;
    const tiers = p.discountTiers.filter((_, i) => i !== index).map((t) => ({ ...t }));
    kpEdit({ ...p, discountTiers: tiers }, "Порог скидки");
  }

  function kpSetPricingMode(el) {
    const p = kpPricing();
    kpEdit({ ...p, pricingMode: el.value === "legacy" ? "legacy" : "smart" }, "Режим цены");
  }

  function kpSetLineRule(el) {
    const p = kpPricing();
    const scope = el.dataset.scope || "_default";
    const key = el.dataset.key;
    if (!key) return;
    const rule = kpGetRule(p.lineRules, scope);
    if (key === "rounding") {
      const v = String(el.value || "");
      if (!v && scope !== "_default") delete rule.rounding;
      else if (v) rule.rounding = v;
    } else {
      const raw = String(el.value ?? "").trim();
      if (raw === "") {
        if (scope !== "_default") delete rule[key]; // пусто = наследовать общий (UI подписывает это явно)
        else if (key === "add") rule.add = 0; // blank add для _default = add removed, not old operation surcharge
        else if (key === "markup") rule.markup = 0;
        else rule[key] = KP_LINE_DEFAULT[key] ?? 0;
      } else {
        const parsed = Number(raw);
        if (!Number.isFinite(parsed)) return;
        if (key === "max") rule.max = Math.max(0, parsed);
        else if (key === "multiplier" || key === "min") rule[key] = Math.max(0, parsed);
        else if (key === "add" || key === "markup") rule[key] = parsed; // add=0/markup=0; add может быть отрицательным; ничего не заставляет положительным
        else rule[key] = parsed;
      }
    }
    const lineRules = kpSetRule(p.lineRules, scope, rule);
    kpEdit({ ...p, lineRules }, "Правило цены");
  }

  function kpSetFlagMultiplier(el) {
    const p = kpPricing();
    const scope = el.dataset.scope || "_default";
    const flag = el.dataset.flag;
    if (!flag) return;
    const rule = kpGetRule(p.lineRules, scope);
    const fm = { ...((rule.flagMultipliers && typeof rule.flagMultipliers === "object") ? rule.flagMultipliers : {}) };
    const raw = String(el.value ?? "").trim();
    if (raw === "") delete fm[flag];
    else {
      const parsed = Number(raw);
      if (!Number.isFinite(parsed)) return;
      fm[flag] = Math.max(0, parsed);
    }
    if (Object.keys(fm).length) rule.flagMultipliers = fm;
    else delete rule.flagMultipliers;
    const lineRules = kpSetRule(p.lineRules, scope, rule);
    kpEdit({ ...p, lineRules }, "Флаг цены");
  }

  function kpAddCondition(scopeRaw) {
    const p = kpPricing();
    const scope = scopeRaw || "_default";
    const rule = kpGetRule(p.lineRules, scope);
    const conditions = Array.isArray(rule.conditions) ? rule.conditions.map((c) => ({ ...(c || {}), then: { ...((c && c.then) || {}) } })) : [];
    conditions.push({ field: "cost", op: ">", value: 0, then: { multiplier: 2 } });
    rule.conditions = conditions;
    const lineRules = kpSetRule(p.lineRules, scope, rule);
    kpEdit({ ...p, lineRules }, "Условие");
  }

  /** Простое построение ценового диапазона: cost value..valueTo → then.multiplier. */
  function kpAddCostRangeCondition(scopeRaw) {
    const p = kpPricing();
    const scope = scopeRaw || "_default";
    const rule = kpGetRule(p.lineRules, scope);
    const conditions = Array.isArray(rule.conditions) ? rule.conditions.map((c) => ({ ...(c || {}), then: { ...((c && c.then) || {}) } })) : [];
    // matchType не задаём: правило уже ограничено выбранным scope (общее — все
    // работы, тип — свой тип). Иначе диапазон молча срабатывал только для
    // одного типа работ (раньше здесь был жёсткий «Дисплей»).
    conditions.push({
      field: "cost",
      op: "between",
      value: 0,
      valueTo: 5000, // верхняя граница диапазона; можно менять в поле «до»
      then: { multiplier: 1.5 } // множитель внутри диапазона; можно менять
    });
    rule.conditions = conditions;
    const lineRules = kpSetRule(p.lineRules, scope, rule);
    kpEdit({ ...p, lineRules }, "Диапазон по цене");
  }

  function kpRemoveCondition(scopeRaw, indexRaw) {
    const p = kpPricing();
    const scope = scopeRaw || "_default";
    const index = Number(indexRaw);
    const rule = kpGetRule(p.lineRules, scope);
    const conditions = Array.isArray(rule.conditions) ? rule.conditions.filter((_, i) => i !== index) : [];
    rule.conditions = conditions;
    const lineRules = kpSetRule(p.lineRules, scope, rule);
    kpEdit({ ...p, lineRules }, "Условие");
  }

  function kpSetConditionField(el) {
    const p = kpPricing();
    const scope = el.dataset.scope || "_default";
    const index = Number(el.dataset.index);
    const key = el.dataset.key;
    const rule = kpGetRule(p.lineRules, scope);
    const conditions = Array.isArray(rule.conditions) ? rule.conditions.map((c) => ({ ...(c || {}), then: { ...((c && c.then) || {}) } })) : [];
    if (!Number.isInteger(index) || index < 0 || index >= conditions.length) return;
    const cond = conditions[index];
    if (key === "field" || key === "op") {
      cond[key] = String(el.value || "");
      // alias range→between; canonical op для диапазона — between
      if (key === "op" && cond[key] === "range") cond[key] = "between";
    } else if (key === "matchType") {
      const matchType = String(el.value ?? "").trim();
      if (matchType) cond.matchType = matchType;
      else delete cond.matchType; // необязательный per-type фильтр
    } else if (key === "value") {
      const raw = String(el.value ?? "").trim();
      const n = Number(raw);
      cond.value = raw !== "" && Number.isFinite(n) ? n : raw;
    } else if (key === "valueTo") {
      const raw = String(el.value ?? "").trim();
      if (raw === "") delete cond.valueTo; // пусто = не менять/наследовать не нужно: valueTo только для диапазона
      else {
        const n = Number(raw);
        cond.valueTo = raw !== "" && Number.isFinite(n) ? n : raw;
      }
    } else if (key && key.startsWith("then")) {
      const thenKeyMap = { thenMultiplier: "multiplier", thenAdd: "add", thenMarkup: "markup", thenMin: "min", thenMax: "max" };
      const thenKey = thenKeyMap[key];
      if (!thenKey) return;
      const raw = String(el.value ?? "").trim();
      if (raw === "") delete cond.then[thenKey];
      else {
        const n = Number(raw);
        if (!Number.isFinite(n)) return;
        cond.then[thenKey] = n;
      }
    }
    rule.conditions = conditions;
    const lineRules = kpSetRule(p.lineRules, scope, rule);
    kpEdit({ ...p, lineRules }, "Условие");
  }

  /**
   * Правка КП попадает в черновик: сервер получает её только по кнопке
   * «Сохранить». Раньше каждое изменение поля уходило на сервер отдельным
   * запросом — при 403 правки молча терялись, а кнопки сохранения не было.
   */
  function kpEdit(next, label) {
    state.kpDraft = next;
    renderBody();
    setStatus((label || "Настройки цены") + " — изменения не сохранены.");
  }

  async function kpSaveDraft() {
    const draft = state.kpDraft;
    if (!draft || typeof draft !== "object") {
      setStatus("Нет изменений для сохранения.");
      return;
    }
    const saved = await saveKpPricing(draft, "Настройки цены сохранены на сервере");
    if (saved) {
      state.kpDraft = null;
      renderBody();
    }
  }

  function kpDiscardDraft() {
    state.kpDraft = null;
    renderBody();
    setStatus("Изменения настроек цены отменены.");
  }

  function kpResetPricing() {
    kpEdit(clone(KP_DEFAULT), "Сброс к значениям по умолчанию");
  }

  function kpRenderRuleEditor(p, scope) {
    const r = kpGetRule(p.lineRules, scope);
    const d = (p.lineRules && p.lineRules._default) || KP_LINE_DEFAULT;
    const isDefault = scope === "_default";
    const ph = (k) => isDefault ? String(d[k] ?? "") : ("как общий (" + (d[k] ?? "") + ")");
    const val = (k) => (r[k] == null ? "" : r[k]);
    const fm = (r.flagMultipliers && typeof r.flagMultipliers === "object") ? r.flagMultipliers : {};
    const conds = Array.isArray(r.conditions) ? r.conditions : [];
    const roundingOptions = KP_ROUNDING.map((o) => '<option value="' + o.value + '" ' + ((r.rounding || (isDefault ? d.rounding : "")) === o.value ? "selected" : "") + '>' + o.label + '</option>').join("");
    const condRows = conds.map((c, i) => {
      const then = (c && c.then) || {};
      const condOp = c.op === "range" ? "between" : (c.op || "=");
      return '<tr>' +
        '<td><select data-act="kp-cond-field" data-scope="' + escapeHtml(scope) + '" data-index="' + i + '" data-key="field">' + KP_COND_FIELDS.map((f) => '<option value="' + f.value + '" ' + (c.field === f.value ? "selected" : "") + '>' + f.label + '</option>').join("") + '</select></td>' +
        '<td><input type="text" list="kp-cond-type-suggestions" value="' + escapeHtml(String(c.matchType ?? "")) + '" data-act="kp-cond-field" data-scope="' + escapeHtml(scope) + '" data-index="' + i + '" data-key="matchType" style="width:110px" placeholder="Дисплей (необязательно)"></td>' +
        '<td><select data-act="kp-cond-field" data-scope="' + escapeHtml(scope) + '" data-index="' + i + '" data-key="op">' + KP_COND_OPS.map((op) => '<option value="' + op + '" ' + (condOp === op ? "selected" : "") + '>' + escapeHtml(op) + '</option>').join("") + '</select></td>' +
        '<td><input type="text" value="' + escapeHtml(String(c.value ?? "")) + '" data-act="kp-cond-field" data-scope="' + escapeHtml(scope) + '" data-index="' + i + '" data-key="value" style="width:90px"></td>' +
        '<td><input type="number" step="any" value="' + escapeHtml(String(c.valueTo ?? "")) + '" data-act="kp-cond-field" data-scope="' + escapeHtml(scope) + '" data-index="' + i + '" data-key="valueTo" style="width:90px" placeholder="до (valueTo)"></td>' +
        '<td><input type="number" step="0.05" value="' + (then.multiplier ?? "") + '" data-act="kp-cond-field" data-scope="' + escapeHtml(scope) + '" data-index="' + i + '" data-key="thenMultiplier" style="width:72px" placeholder="×"></td>' +
        '<td><input type="number" step="10" value="' + (then.add ?? "") + '" data-act="kp-cond-field" data-scope="' + escapeHtml(scope) + '" data-index="' + i + '" data-key="thenAdd" style="width:72px" placeholder="+"></td>' +
        '<td><input type="number" step="10" value="' + (then.markup ?? "") + '" data-act="kp-cond-field" data-scope="' + escapeHtml(scope) + '" data-index="' + i + '" data-key="thenMarkup" style="width:72px" placeholder="нац."></td>' +
        '<td><button type="button" class="cf-btn cf-btn--danger" data-act="kp-cond-remove" data-scope="' + escapeHtml(scope) + '" data-index="' + i + '">×</button></td>' +
      '</tr>';
    }).join("");
    const matchTypeSuggestions = KP_MATCH_TYPE_SUGGESTIONS.slice();
    for (const typeName of kpRuleScopes(p)) {
      if (typeName && typeName !== "_default" && typeName !== "workRules" && typeName !== "outsource" && typeName !== "apple" && !matchTypeSuggestions.includes(typeName)) matchTypeSuggestions.push(typeName);
    }
    for (const c of conds) {
      if (c && c.matchType && !matchTypeSuggestions.includes(c.matchType)) matchTypeSuggestions.push(c.matchType);
    }
    const matchTypeOptions = matchTypeSuggestions.map((t) => '<option value="' + escapeHtml(t) + '"></option>').join("");

    return '' +
      '<div class="crmfix-settings-grid" style="margin-top:8px;">' +
        '<div class="crmfix-settings-field"><label>Множитель ×</label><input class="cf-input" type="number" min="0" step="0.05" value="' + val("multiplier") + '" placeholder="' + escapeHtml(ph("multiplier")) + '" data-act="kp-line-rule" data-scope="' + escapeHtml(scope) + '" data-key="multiplier"></div>' +
        '<div class="crmfix-settings-field"><label>Надбавка +, ₽ (можно убрать / 0)</label><input class="cf-input" type="number" step="10" value="' + val("add") + '" placeholder="' + escapeHtml(isDefault ? "0" : ph("add") + "; пусто = как общий") + '" data-act="kp-line-rule" data-scope="' + escapeHtml(scope) + '" data-key="add"><span class="crmfix-settings-muted">' + (isDefault ? "Пусто = add 0; 0 = без надбавки; отрицательное допустимо." : "Пусто = наследовать общий; 0 = убрать надбавку.") + '</span></div>' +
        '<div class="crmfix-settings-field"><label>Наценка markup, ₽ (можно убрать / 0)</label><input class="cf-input" type="number" step="10" value="' + val("markup") + '" placeholder="' + escapeHtml(isDefault ? "0" : ph("markup") + "; пусто = как общий") + '" data-act="kp-line-rule" data-scope="' + escapeHtml(scope) + '" data-key="markup"><span class="crmfix-settings-muted">' + (isDefault ? "0 = без наценки; пусто = 0." : "Пусто = наследовать общий; 0 = убрать наценку.") + '</span></div>' +
        '<div class="crmfix-settings-field"><label>Округление</label><select class="cf-select" data-act="kp-line-rule" data-scope="' + escapeHtml(scope) + '" data-key="rounding"><option value="" ' + (!isDefault && r.rounding == null ? "selected" : "") + '>' + (isDefault ? "(по умолчанию)" : "как общий") + '</option>' + roundingOptions + '</select></div>' +
        '<div class="crmfix-settings-field"><label>Мин. цена, ₽</label><input class="cf-input" type="number" min="0" step="10" value="' + val("min") + '" placeholder="' + escapeHtml(ph("min")) + '" data-act="kp-line-rule" data-scope="' + escapeHtml(scope) + '" data-key="min"></div>' +
        '<div class="crmfix-settings-field"><label>Макс. цена, ₽</label><input class="cf-input" type="number" min="0" step="10" value="' + val("max") + '" placeholder="' + (isDefault ? "нет" : "как общий") + '" data-act="kp-line-rule" data-scope="' + escapeHtml(scope) + '" data-key="max"></div>' +
      '</div>' +
      '<div class="crmfix-settings-grid" style="margin-top:8px;">' +
        '<div class="crmfix-settings-field"><label>Флаг «Сложность» ×</label><input class="cf-input" type="number" min="0" step="0.05" value="' + (fm.complexity ?? "") + '" placeholder="напр. 1.2" data-act="kp-flag-mul" data-scope="' + escapeHtml(scope) + '" data-flag="complexity"><span class="crmfix-settings-muted">Пусто = не менять.</span></div>' +
        '<div class="crmfix-settings-field"><label>Флаг «Риски» ×</label><input class="cf-input" type="number" min="0" step="0.05" value="' + (fm.risks ?? "") + '" placeholder="напр. 1.15" data-act="kp-flag-mul" data-scope="' + escapeHtml(scope) + '" data-flag="risks"><span class="crmfix-settings-muted">Пусто = не менять.</span></div>' +
        '<div class="crmfix-settings-field"><label>Флаг «Оригинальная ЗЧ» ×</label><input class="cf-input" type="number" min="0" step="0.05" value="' + (fm.original ?? "") + '" placeholder="напр. 1.25" data-act="kp-flag-mul" data-scope="' + escapeHtml(scope) + '" data-flag="original"><span class="crmfix-settings-muted">Пусто = не менять.</span></div>' +
      '</div>' +
      '<div style="margin-top:10px;">' +
        '<div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;flex-wrap:wrap;"><strong style="font-size:12px;">Условия (conditions)</strong><button type="button" class="cf-btn" data-act="kp-cond-add" data-scope="' + escapeHtml(scope) + '">+ Условие</button><button type="button" class="cf-btn" data-act="kp-cond-add-range" data-scope="' + escapeHtml(scope) + '">Добавить диапазон по цене</button></div>' +
        '<div style="overflow-x:auto;">' +
          '<datalist id="kp-cond-type-suggestions">' + matchTypeOptions + '</datalist>' +
          '<table class="crmfix-settings-table kp-tiers" style="min-width:1000px;">' +
            '<thead><tr><th>Поле</th><th>matchType</th><th>Опер.</th><th>Значение / от</th><th>До (valueTo)</th><th>then ×</th><th>then +</th><th>then markup</th><th></th></tr></thead>' +
            '<tbody>' + (condRows || '<tr><td colspan="9" class="cf-empty">Нет условий. Для простых правил достаточно множителя/надбавки выше. «Добавить диапазон по цене» создаёт cost between value..valueTo → multiplier в выбранном правиле (общее правило — для всех работ).</td></tr>') + '</tbody>' +
          '</table>' +
        '</div>' +
        '<p class="crmfix-settings-hint">matchType необязателен; совпадение по типу — без учёта регистра и пробелов по краям. op <b>between</b> (alias range) для числовых полей: value=min, valueTo=max, границы включительно. Поле type + любой порог; поля cost/price/partCost/part_cost + пороги. В then можно задать multiplier/add/markup/min/max/rounding/flagMultipliers (пусто = не менять). Если заданы min/max, они применяются после округления и могут сдвинуть цену; потолок Apple применяется последним и тоже может перекрыть итог.</p>' +
      '</div>';
  }

  function pricingSectionHtml() {
    const p = kpPricing();
    const marginPct = Math.round(p.minMargin * 100);
    const rows = p.discountTiers.map((tier, index) => `
      <tr>
        <td><input type="number" min="1" step="1" value="${tier.minItems}" data-act="kp-tier-field" data-index="${index}" data-key="minItems" aria-label="С какого количества позиций"></td>
        <td><input type="number" min="0" max="95" step="0.5" value="${Math.round(tier.discount * 1000) / 10}" data-act="kp-tier-field" data-index="${index}" data-key="discount" aria-label="Скидка, %"></td>
        <td class="kp-tier-muted">${tier.minItems === 1 ? "с 1-й позиции" : `с ${tier.minItems}-й позиции`} → скидка ${Math.round(tier.discount * 1000) / 10}%</td>
        <td><button type="button" class="cf-btn cf-btn--danger" data-act="kp-tier-remove" data-index="${index}" title="Удалить порог">Удалить</button></td>
      </tr>`).join("");

    const scopes = kpRuleScopes(p);
    const selectedScope = (state.kpRuleScope && scopes.includes(state.kpRuleScope)) ? state.kpRuleScope : "_default";
    state.kpRuleScope = selectedScope;
    const scopeOptions = scopes.map((k) => '<option value="' + escapeHtml(k) + '" ' + (k === selectedScope ? "selected" : "") + '>' + (k === "_default" ? "Общий (_default)" : escapeHtml(k)) + '</option>').join("");

    return `
      <section class="crmfix-settings-section">
        <h3>Коммерческое предложение · скидки и маржа</h3>
        <div class="kp-savebar">
          <button type="button" class="cf-btn cf-btn--primary" data-act="kp-save" ${state.kpDraft ? "" : "disabled"}>Сохранить настройки цены</button>
          ${state.kpDraft ? '<button type="button" class="cf-btn cf-btn--ghost" data-act="kp-discard">Отменить</button>' : ""}
          <span class="kp-savebar__state${state.kpDraft ? " kp-savebar__state--dirty" : ""}">${state.kpDraft ? "Есть несохранённые изменения" : "Все изменения сохранены на сервере"}</span>
        </div>
        <p class="crmfix-settings-sub">
          Применяется в режиме «КП» «Маркета». Скидка за комплекс зависит от количества позиций;
          итог никогда не ниже минимальной маржи и не выше суммы без скидки.
        </p>

        <label class="kp-field">
          Минимальная маржа, %
          <input type="number" min="0" max="95" step="1" value="${marginPct}" data-act="kp-margin" aria-label="Минимальная маржа, %">
          <small>Минимальный итог = себестоимость ÷ (1 − маржа). Сейчас: ${marginPct}%.</small>
        </label>

        <label class="kp-field">
          Режим формирования цены позиции
          <select data-act="kp-pricing-mode" aria-label="Режим формирования цены">
            <option value="smart" ${p.pricingMode === "legacy" ? "" : "selected"}>Гибкий движок КП (множители/условия)</option>
            <option value="legacy" ${p.pricingMode === "legacy" ? "selected" : ""}>Legacy: зашитая таблица «Калькулятор» Android</option>
          </select>
          <small>Smart использует lineRules. Legacy оставлен для совместимости. Сохранение — на сервер (источник истины).</small>
        </label>

        <h4>Правила цены (lineRules)</h4>
        <p class="crmfix-settings-sub">Выберите тип работы/правило. Пустое поле в переопределении = наследовать _default. Неизвестные поля lineRules сохраняются.</p>
        <label class="kp-field" style="max-width:320px;">
          Редактируемое правило
          <select data-act="kp-rule-scope">${scopeOptions}</select>
        </label>
        ${kpRenderRuleEditor(p, selectedScope)}

        <h4 style="margin-top:16px;">Конструктор скидок за комплекс</h4>
        <table class="crmfix-settings-table kp-tiers">
          <thead><tr><th>От скольких позиций</th><th>Скидка, %</th><th>Что получится</th><th></th></tr></thead>
          <tbody>${rows || `<tr><td colspan="4" class="cf-empty">Нет порогов — скидки нет. Добавьте порог.</td></tr>`}</tbody>
        </table>
        <div class="kp-actions">
          <button type="button" class="cf-btn" data-act="kp-tier-add">+ Добавить порог</button>
          <button type="button" class="cf-btn cf-btn--ghost" data-act="kp-pricing-reset">Сбросить по умолчанию</button>
        </div>
        <p class="crmfix-settings-sub">
          По умолчанию: 2→3%, 3→5%, 4→8%, 5→10%; мин. маржа 25%. Пороги сортируются по количеству;
          скидка не должна уменьшаться с ростом количества.
        </p>
      </section>`;
  }

  // ---------- монтирование и устойчивость к перерисовке страницы ----------

  function ensureMounted() {
    if (!isAuthed()) {
      removeUi();
      return;
    }
    ensureUiStyles();
    try {
      ensureHost();
      ensureModal();
      hideNativeSupportChat();
    } catch (_) {
      /* настройки не должны ломать интерфейс CrmFix */
    }
  }

  // Троттлинг: CrmFix — SPA и мутирует DOM постоянно. MutationObserver и
  // страховочный интервал сходятся в один отложенный вызов — не чаще, чем раз
  // в MOUNT_THROTTLE_MS, — чтобы перепроверка виджета не грузила страницу.
  const MOUNT_THROTTLE_MS = 400;
  let scheduled = false;
  let lastMountAt = 0;
  function scheduleMount() {
    if (scheduled) return;
    scheduled = true;
    const delay = Math.max(0, MOUNT_THROTTLE_MS - (Date.now() - lastMountAt));
    setTimeout(() => {
      scheduled = false;
      lastMountAt = Date.now();
      ensureMounted();
    }, delay);
  }

  try {
    const observer = new MutationObserver(scheduleMount);
    observer.observe(document.documentElement || document, { childList: true, subtree: true });
  } catch (_) {
    /* MutationObserver есть во всех поддерживаемых Chrome — интервал ниже страхует */
  }

  document.addEventListener("DOMContentLoaded", scheduleMount, { once: true });
  window.addEventListener("load", scheduleMount, { once: true });
  ensureMounted();
  [0, 400, 1200, 2500, 5000].forEach((delay) => setTimeout(scheduleMount, delay));
  setInterval(scheduleMount, 2000);
})();
