/**
 * CFMod — выпадающие toast-уведомления (без CDN/Bootstrap).
 *
 * Классический content-скрипт: публикует window.__cfToast с публичным API
 *   __cfToast.show(text, { type, duration }) -> handle { dismiss(), node }
 *   __cfToast.showCard(node, { type, sticky, close }) -> handle (своя DOM-карточка)
 *   __cfToast.dismiss(handle)
 *   __cfToast.clear()
 * и чистыми хелперами normalize/normalizeType/normalizeDuration (тесты без DOM).
 *
 * Стили строятся только на cf-*-токенах из shared/ui/tokens.css; контейнер
 * живёт в document.documentElement, получает класс cf-toast-host (иначе CSS
 * не применяется) и поднимается в top layer через Popover API — так footer,
 * сайдбар и модалки CRM не перекрывают ни карточку, ни обычный toast.
 * Никаких chrome.*, fetch и внешних ресурсов.
 */
(() => {
  "use strict";

  const GLOBAL = typeof window !== "undefined" ? window : globalThis;
  if (GLOBAL.__cfToast && GLOBAL.__cfToast.__cfmod) return;

  const HOST_ID = "cf-toast-host";
  const HOST_CLASS = "cf-toast-host";
  const STYLE_ID = "cf-toast-style";
  const DEFAULT_DURATION = 4200;
  const MIN_DURATION = 1200;
  const MAX_DURATION = 15000;
  const MAX_TEXT = 500;

  const TYPE_MAP = {
    info: "info",
    success: "success",
    ok: "success",
    warn: "warn",
    warning: "warn",
    error: "error",
    err: "error"
  };

  const ICONS = { info: "i", success: "✓", warn: "!", error: "!" };
  const active = [];

  function normalizeType(value) {
    return TYPE_MAP[String(value === null || value === undefined ? "" : value).toLowerCase()] || "info";
  }

  function normalizeText(value) {
    return String(value === null || value === undefined ? "" : value).trim().slice(0, MAX_TEXT);
  }

  /** 0 = «не закрывать автоматически», остальное — ограничено [1200, 15000]. */
  function normalizeDuration(value, fallback = DEFAULT_DURATION) {
    if (value === 0 || value === "0") return 0;
    const num = Number(value);
    if (!Number.isFinite(num) || num < 0) return fallback;
    return Math.min(MAX_DURATION, Math.max(MIN_DURATION, Math.floor(num)));
  }

  function normalize(text, options) {
    const opts = typeof options === "string" ? { type: options } : (options && typeof options === "object" ? options : {});
    const type = normalizeType(opts.type);
    const duration = opts.sticky ? 0 : normalizeDuration(opts.duration, DEFAULT_DURATION);
    return { text: normalizeText(text), type, duration, icon: ICONS[type] };
  }

  const TOAST_CSS = `
.cf-toast-host {
  position: fixed; inset: var(--cf-space-3) var(--cf-space-3) auto auto;
  z-index: 2147483647; display: flex; flex-direction: column; gap: var(--cf-space-2);
  width: min(360px, calc(100vw - 24px)); max-width: none; max-height: none;
  margin: 0; padding: 0; border: 0; background: transparent; color: inherit;
  overflow: visible; pointer-events: none;
  /* Site/SPA не должен превратить слой в обычный поток под footer. */
  transform: none; filter: none; perspective: none; contain: none; will-change: auto;
  backdrop-filter: none;
}
/* Сброс UA-стилей [popover] (fit-content / margin:auto / inset:0). */
.cf-toast-host[popover] {
  inset: var(--cf-space-3) var(--cf-space-3) auto auto;
  margin: 0; padding: 0; border: 0; background: transparent;
  overflow: visible; max-width: none; max-height: none;
}
.cf-toast-host:popover-open { display: flex; }
.cf-toast {
  display: flex; align-items: flex-start; gap: var(--cf-space-2);
  padding: 10px var(--cf-space-3);
  border: 1px solid var(--cf-border); border-left: 3px solid var(--cf-primary);
  border-radius: var(--cf-radius); background: var(--cf-white); color: var(--cf-text);
  box-shadow: var(--cf-shadow-3); pointer-events: auto;
  font: var(--cf-font-size) / var(--cf-line-height) var(--cf-font);
  animation: cf-toast-drop var(--cf-motion-fast) var(--cf-ease-out);
}
.cf-toast__icon {
  flex: 0 0 auto; display: inline-grid; place-items: center;
  width: 18px; height: 18px; border-radius: var(--cf-radius-pill);
  background: var(--cf-primary-soft); color: var(--cf-primary-dark);
  font-size: 11px; font-weight: 700; line-height: 1;
}
.cf-toast__text { flex: 1 1 auto; min-width: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.cf-toast__close {
  flex: 0 0 auto; width: 18px; height: 18px; padding: 0;
  border: 0; border-radius: var(--cf-radius-sm); background: transparent; color: var(--cf-muted);
  font: 600 14px / 1 var(--cf-font); cursor: pointer;
}
.cf-toast__close:hover { background: var(--cf-soft); color: var(--cf-text); }
.cf-toast--card { display: block; padding: 12px 14px; }
.cf-toast--success { border-left-color: var(--cf-ok); }
.cf-toast--success .cf-toast__icon { background: var(--cf-ok-bg); color: var(--cf-ok-fg); }
.cf-toast--warn { border-left-color: var(--cf-warn); }
.cf-toast--warn .cf-toast__icon { background: var(--cf-warn-bg); color: var(--cf-warn); }
.cf-toast--error { border-left-color: var(--cf-err); }
.cf-toast--error .cf-toast__icon { background: var(--cf-err-bg); color: var(--cf-err); }
@keyframes cf-toast-drop {
  from { opacity: 0; transform: translateY(-8px); }
  to { opacity: 1; transform: translateY(0); }
}
@media (prefers-reduced-motion: reduce) { .cf-toast { animation: none !important; } }`;

  function getDocument() {
    return GLOBAL.document || (typeof document !== "undefined" ? document : null);
  }

  function setStyle(style, name, value) {
    if (!style) return;
    if (typeof style.setProperty === "function") style.setProperty(name, value);
    else style[name.replace(/-([a-z])/g, (_, char) => char.toUpperCase())] = value;
  }

  /** Критичные свойства задаём инлайн: CSS сайта не должен уронить слой под footer. */
  function pinHost(host) {
    const style = host && host.style;
    if (!style) return;
    setStyle(style, "position", "fixed");
    setStyle(style, "top", "var(--cf-space-3)");
    setStyle(style, "right", "var(--cf-space-3)");
    setStyle(style, "bottom", "auto");
    setStyle(style, "left", "auto");
    setStyle(style, "z-index", "2147483647");
    setStyle(style, "display", "flex");
    setStyle(style, "flex-direction", "column");
    setStyle(style, "gap", "var(--cf-space-2)");
    setStyle(style, "width", "min(360px, calc(100vw - 24px))");
    setStyle(style, "max-width", "none");
    setStyle(style, "max-height", "none");
    setStyle(style, "margin", "0");
    setStyle(style, "padding", "0");
    setStyle(style, "border", "0");
    setStyle(style, "background", "transparent");
    setStyle(style, "overflow", "visible");
    setStyle(style, "pointer-events", "none");
    setStyle(style, "transform", "none");
    setStyle(style, "filter", "none");
    setStyle(style, "perspective", "none");
    setStyle(style, "contain", "none");
    setStyle(style, "will-change", "auto");
    setStyle(style, "backdrop-filter", "none");
  }

  /**
   * Top layer отрисовывается поверх всего дерева документа независимо от
   * z-index и stacking context предков. force переоткрывает поповер, чтобы
   * карточка оказалась выше других поповеров и липкого footer CRM.
   */
  function promoteHost(host, force) {
    if (!host || typeof host.setAttribute !== "function" ||
        typeof host.showPopover !== "function") return false;
    let open = false;
    try {
      if (!host.hasAttribute("popover")) host.setAttribute("popover", "manual");
      if (typeof host.matches === "function") {
        try { open = host.matches(":popover-open"); } catch (_) { open = false; }
      }
      if (open) {
        if (!force) return true;
        if (typeof host.hidePopover === "function") host.hidePopover();
      }
      host.showPopover();
      return true;
    } catch (_) {
      // Браузер без Popover API оставляет классический fixed-слой.
      if (typeof host.removeAttribute === "function") {
        try { host.removeAttribute("popover"); } catch (_) {}
      }
      return false;
    }
  }

  function ensureHost(doc, forceTopLayer) {
    if (!doc || !doc.documentElement) return null;
    // Токены уже публикует branding.js; на всякий случай инъекция идемпотентна.
    if (GLOBAL.__cfUi && typeof GLOBAL.__cfUi.injectUiStyles === "function") {
      GLOBAL.__cfUi.injectUiStyles(doc);
    }
    let host = doc.getElementById(HOST_ID);
    if (!host) {
      host = doc.createElement("div");
      host.id = HOST_ID;
      host.setAttribute("aria-live", "polite");
    }
    // Ключевая деталь: стили живут на .cf-toast-host (класс), а не на #id.
    if (host.classList && typeof host.classList.add === "function") {
      host.classList.add(HOST_CLASS);
    } else if (typeof host.className === "string" &&
               host.className.split(/\s+/).indexOf(HOST_CLASS) < 0) {
      host.className = `${host.className} ${HOST_CLASS}`.trim();
    }
    // SPA может перемонтировать корень — возвращаем хост под documentElement.
    if (host.parentNode !== doc.documentElement) doc.documentElement.appendChild(host);
    pinHost(host);
    if (!doc.getElementById(STYLE_ID)) {
      const style = doc.createElement("style");
      style.id = STYLE_ID;
      style.textContent = TOAST_CSS;
      if (doc.head) doc.head.appendChild(style);
      else doc.documentElement.appendChild(style);
    }
    promoteHost(host, Boolean(forceTopLayer));
    return host;
  }

  function dismiss(handle) {
    if (!handle) return;
    const index = active.indexOf(handle);
    if (index >= 0) active.splice(index, 1);
    if (handle.timer) clearTimeout(handle.timer);
    handle.timer = null;
    if (handle.node && handle.node.parentNode) handle.node.parentNode.removeChild(handle.node);
  }

  function arm(handle) {
    if (handle.timer) clearTimeout(handle.timer);
    handle.timer = null;
    if (handle.spec.duration > 0) {
      handle.timer = setTimeout(() => dismiss(handle), handle.spec.duration);
    }
  }

  function show(text, options) {
    const spec = normalize(text, options);
    if (!spec.text) return null;
    const doc = getDocument();
    const host = ensureHost(doc);
    if (!host) return null;

    const node = doc.createElement("div");
    node.className = `cf-toast cf-toast--${spec.type}`;
    node.setAttribute("role", spec.type === "error" || spec.type === "warn" ? "alert" : "status");

    const icon = doc.createElement("span");
    icon.className = "cf-toast__icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = spec.icon;

    const body = doc.createElement("span");
    body.className = "cf-toast__text";
    body.textContent = spec.text;

    const close = doc.createElement("button");
    close.type = "button";
    close.className = "cf-toast__close";
    close.setAttribute("aria-label", "Закрыть уведомление");
    close.textContent = "×";

    node.append(icon, body, close);
    host.appendChild(node);

    const handle = { node, spec, timer: null, dismiss: () => dismiss(handle) };
    active.push(handle);
    close.addEventListener("click", () => dismiss(handle));
    node.addEventListener("mouseenter", () => {
      if (handle.timer) clearTimeout(handle.timer);
      handle.timer = null;
    });
    node.addEventListener("mouseleave", () => arm(handle));
    arm(handle);
    return handle;
  }

  /**
   * Показывает готовую DOM-карточку. Содержимое и кнопки создаёт вызывающий
   * модуль, toast отвечает только за контейнер, анимацию и закрытие.
   */
  function showCard(node, options) {
    if (!node || node.nodeType !== 1) return null;
    const opts = options && typeof options === "object" ? options : {};
    const doc = getDocument();
    const host = ensureHost(doc, opts.topLayer === true);
    if (!host) return null;

    const spec = normalize("", opts);
    // Рекламные карточки липкие по умолчанию: их закрывает пользователь.
    if (opts.sticky !== false) spec.duration = 0;

    node.classList.add("cf-toast", `cf-toast--${spec.type}`, "cf-toast--card");
    node.setAttribute("role", spec.type === "error" || spec.type === "warn" ? "alert" : "status");
    host.appendChild(node);

    const handle = { node, spec, timer: null, dismiss: () => dismiss(handle) };
    active.push(handle);

    if (opts.close !== false) {
      const close = doc.createElement("button");
      close.type = "button";
      close.className = "cf-toast__close";
      close.setAttribute("aria-label", "Закрыть уведомление");
      close.textContent = "×";
      node.appendChild(close);
      close.addEventListener("click", () => dismiss(handle));
    }

    node.addEventListener("mouseenter", () => {
      if (handle.timer) clearTimeout(handle.timer);
      handle.timer = null;
    });
    node.addEventListener("mouseleave", () => arm(handle));
    arm(handle);
    return handle;
  }

  function clear() {
    for (const handle of [...active]) dismiss(handle);
  }

  const api = {
    __cfmod: true,
    DEFAULT_DURATION,
    show,
    showCard,
    dismiss,
    clear,
    normalize,
    normalizeType,
    normalizeText,
    normalizeDuration
  };

  GLOBAL.__cfToast = api;
  if (typeof module !== "undefined" && module && module.exports) module.exports = api;
})();
