/**
 * CFMod — UI рекламных уведомлений модуля adverts.
 *
 * Классический content-скрипт. Приглашение в Telegram показывается только
 * внутри вошедшего CRM: запуск повторяется, пока не появятся настоящая
 * авторизация и готовый toast. Кнопка «Подписан» навсегда выключает рекламку
 * через cfAdverts в chrome.storage.local. Только cf-*-токены, локальный
 * QR-энкодер и общий toast API — без сети, CDN и внешних шрифтов.
 */
(() => {
  "use strict";

  if (window.__cfAdvertsMounted) return;
  window.__cfAdvertsMounted = true;

  const STYLE_ID = "cf-adverts-style";
  const RETRY_DELAY_MS = 1500;
  // Признаки формы входа: путь, маркеры разметки и поля учётных данных.
  const LOGIN_PATH_RE = /(?:^|\/)(?:login|log-in|signin|sign-in|auth|authorization|enter|вход)(?:\/|$)/i;
  const LOGIN_MARKER_RE = /(?:^|[-_\s])(?:login|sign-?in|auth|authorization|вход)(?:[-_\s]|$)/i;
  const CREDENTIAL_RE = /(?:login|log|user|email|phone|tel|password|парол|почт)/i;
  let busy = false;
  let retryTimer = null;
  let stopped = false;

  function isVisible(el) {
    if (!el || el.isConnected === false) return false;
    if (typeof el.hasAttribute === "function" && el.hasAttribute("hidden")) return false;
    const rects = typeof el.getClientRects === "function" ? el.getClientRects() : null;
    return Boolean(rects && rects.length);
  }

  function visibleNodes(selector) {
    if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return [];
    let nodes;
    try {
      nodes = document.querySelectorAll(selector);
    } catch (_) {
      return [];
    }
    return Array.prototype.filter.call(nodes, isVisible);
  }

  /**
   * Форма, страница или модальное окно входа определяются по URL, маркерам
   * разметки и полю пароля. Флаг __cfCrmfixAuth может остаться просроченным
   * при SPA-выходе, поэтому одного флага недостаточно.
   */
  function isLoginScreen() {
    if (typeof document === "undefined" || !document.documentElement) return false;
    try {
      const loc = typeof location !== "undefined" ? location : (window && window.location);
      if (loc && LOGIN_PATH_RE.test(String(loc.pathname || ""))) return true;
      const root = document.documentElement;
      const body = document.body || null;
      const markers = [
        root && (root.id || ""),
        root && String(root.className || ""),
        body && (body.id || ""),
        body && String(body.className || ""),
        root && root.dataset && [root.dataset.page, root.dataset.view, root.dataset.cfPage].join(" "),
        body && body.dataset && [body.dataset.page, body.dataset.view, body.dataset.cfPage].join(" ")
      ].filter(Boolean).join(" ");
      if (LOGIN_MARKER_RE.test(markers)) return true;
      if (visibleNodes("input[type='password']").length) return true;

      const zones = visibleNodes(
        "form, [role='form'], .ant-form, .login-form, .auth-form, " +
        "dialog, [role='dialog'], .ant-modal, .modal, [class*='modal']"
      );
      for (const zone of zones) {
        const attrs = [
          zone.id || "",
          String(zone.className || ""),
          String((zone.getAttribute && zone.getAttribute("role")) || ""),
          String((zone.getAttribute && zone.getAttribute("action")) || "")
        ].join(" ");
        if (LOGIN_MARKER_RE.test(attrs)) return true;
        const fields = typeof zone.querySelectorAll === "function"
          ? Array.prototype.filter.call(zone.querySelectorAll("input"), isVisible) : [];
        if (!fields.length) continue;
        const hasCredential = fields.some((input) => {
          const name = String((input.getAttribute && input.getAttribute("name")) || input.name || "");
          const type = String((input.getAttribute && input.getAttribute("type")) || input.type || "").toLowerCase();
          const placeholder = String((input.getAttribute && input.getAttribute("placeholder")) || "");
          const autocomplete = String((input.getAttribute && input.getAttribute("autocomplete")) || "");
          return CREDENTIAL_RE.test(`${name} ${type} ${placeholder} ${autocomplete}`);
        });
        if (hasCredential && /войти|вход|авториз|sign in|log in/i.test(String(zone.textContent || ""))) return true;
      }
    } catch (_) {
      // Минимальный DOM может не иметь части API — решение остаётся за флагом входа.
    }
    return false;
  }

  // Приглашение показываем только внутри вошедшего CRM: на форме логина
  // никаких CFMod-карточек быть не должно, даже если токен в storage остался.
  function isAuthed() {
    if (isLoginScreen()) return false;
    const flag = window.__cfCrmfixAuth;
    if (flag && typeof flag.loggedIn === "boolean") return flag.loggedIn;
    const root = typeof document !== "undefined" ? document.documentElement : null;
    if (root && root.dataset) {
      if (root.dataset.cfCrmfixAuth === "out") return false;
      if (root.dataset.cfCrmfixAuth === "in") return true;
    }
    try {
      if (!localStorage.getItem("access_token")) return false;
    } catch (_) { /* storage недоступен — не блокируем */ }
    return true;
  }

  const STYLES = `
.cf-toast.cf-advert-card {
  position: relative;
  display: grid;
  grid-template-columns: 92px minmax(0, 1fr);
  gap: var(--cf-space-3);
  align-items: start;
  max-width: 100%;
}
.cf-advert-card__qr {
  width: 92px; height: 92px; padding: 6px;
  border: 1px solid var(--cf-border-soft); border-radius: var(--cf-radius-sm);
  background: var(--cf-white);
}
.cf-advert-card__qr img { display: block; width: 100%; height: 100%; }
.cf-advert-card__qr--empty {
  display: grid; place-items: center; color: var(--cf-muted-2); font-size: 11px;
}
.cf-advert-card__title { font-weight: 600; padding-right: var(--cf-space-4); }
.cf-advert-card__text { margin: 4px 0 var(--cf-space-2); color: var(--cf-muted-2); }
.cf-advert-card__actions { display: flex; flex-wrap: wrap; gap: var(--cf-space-2); }
.cf-advert-card__close {
  position: absolute; top: 6px; right: 6px;
  width: 20px; height: 20px; padding: 0;
  border: 0; border-radius: var(--cf-radius-sm);
  background: transparent; color: var(--cf-muted); cursor: pointer;
  font: 600 14px / 1 var(--cf-font);
}
`;

  function core() {
    return window.__cfAdverts;
  }

  function injectStyles() {
    if (!document.head || document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = STYLES;
    document.head.appendChild(style);
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function readState(key, normalize) {
    const api = core();
    const storageKey = key || (api && api.STORAGE_KEY);
    const normalizer = normalize || (api && api.normalizeState);
    if (!storageKey || !normalizer || typeof chrome === "undefined" ||
        !chrome.storage || !chrome.storage.local) {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get({ [storageKey]: {} }, (result) => {
          if (chrome.runtime && chrome.runtime.lastError) {
            resolve(null);
            return;
          }
          resolve(normalizer(result && result[storageKey]));
        });
      } catch (_) {
        resolve(null);
      }
    });
  }

  function saveState(state, key) {
    const api = core();
    const storageKey = key || (api && api.STORAGE_KEY);
    if (!storageKey || typeof chrome === "undefined" ||
        !chrome.storage || !chrome.storage.local) return Promise.resolve(false);
    return new Promise((resolve) => {
      try {
        chrome.storage.local.set({ [storageKey]: state }, () => resolve(true));
      } catch (_) {
        resolve(false);
      }
    });
  }

  function qrDataUrl(url) {
    const encoder = window.__cfQrEncoder;
    if (!encoder || typeof encoder.encode !== "function" ||
        typeof encoder.toSvgDataUrl !== "function") return "";
    try {
      const matrix = encoder.encode(String(url || ""), { ecc: "M" });
      return matrix && matrix.length ? encoder.toSvgDataUrl(matrix, { size: 180, margin: 1 }) : "";
    } catch (_) {
      return "";
    }
  }

  /** Собирает DOM-карточку. Обработчики вешаются после showCard, когда есть handle. */
  function buildCard(advert) {
    injectStyles();
    const card = element("div", "cf-advert-card");

    const qr = element("div", "cf-advert-card__qr");
    const src = advert.qr ? qrDataUrl(advert.url) : "";
    if (src) {
      const img = document.createElement("img");
      img.src = src;
      img.alt = "QR-код группы CFMod";
      qr.appendChild(img);
    } else {
      qr.classList.add("cf-advert-card__qr--empty");
      qr.textContent = "QR";
    }

    const main = element("div", "cf-advert-card__main");
    main.appendChild(element("div", "cf-advert-card__title", advert.title));
    main.appendChild(element("div", "cf-advert-card__text", advert.text));

    const actions = element("div", "cf-advert-card__actions");
    const open = element("a", "cf-btn cf-btn--primary", "Открыть");
    open.href = advert.url;
    open.target = "_blank";
    open.rel = "noopener noreferrer";
    const done = element("button", "cf-btn cf-btn--ghost", "Подписан");
    done.type = "button";
    actions.append(open, done);
    main.appendChild(actions);

    const close = element("button", "cf-advert-card__close", "×");
    close.type = "button";
    close.setAttribute("aria-label", "Закрыть уведомление");

    card.append(qr, main, close);
    return { card, done, close };
  }

  function showAdvert(advert, options = {}) {
    const toast = window.__cfToast;
    if (!toast || typeof toast.showCard !== "function") return false;
    const parts = buildCard(advert);
    // topLayer переоткрывает поповер хоста: карточка оказывается выше footer
    // и любых модалок CRM, даже если они открылись после неё.
    const handle = toast.showCard(parts.card, {
      type: "info", sticky: true, close: false, topLayer: true
    });
    if (!handle) return false;

    parts.close.addEventListener("click", () => handle.dismiss());
    parts.done.addEventListener("click", async () => {
      const api = core();
      if (api) {
        const key = options.remote ? api.REMOTE_STATE_KEY : api.STORAGE_KEY;
        const normalize = options.remote ? api.normalizeRemoteState : api.normalizeState;
        const state = await readState(key, normalize);
        if (state) {
          const next = options.remote
            ? api.markDoneRemote(state, advert, Date.now())
            : api.markDone(state, advert, Date.now());
          await saveState(next, key);
        }
      }
      handle.dismiss();
    });
    return true;
  }

  // Пока авторизация или toast не готовы, попытка не теряется: следующая
  // проверка случится через RETRY_DELAY_MS. После показа или «Подписан»
  // опрос останавливается до новой загрузки страницы.
  function scheduleNext() {
    if (stopped || retryTimer !== null) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (stopped) return;
      maybeShow();
      scheduleNext();
    }, RETRY_DELAY_MS);
  }

  function stopPolling() {
    stopped = true;
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  }

  async function maybeShow() {
    if (stopped) return;
    if (!isAuthed()) return;
    const api = core();
    const toast = window.__cfToast;
    if (!api || busy || !toast || typeof toast.showCard !== "function") return;
    busy = true;
    try {
      const state = await readState();
      if (!state) return;
      const now = Date.now();
      const advert = api.ADVERTS.find((item) => api.shouldShow(item, state, now));
      // Кандидата нет: рекламка уже показана по расписанию или отключена.
      if (!advert) {
        stopPolling();
        return;
      }
      const shown = api.markShown(state, advert, now);
      // Отметку пишем только перед реальным показом: другие вкладки не покажут дубль.
      const saved = await saveState(shown);
      if (!saved) return;
      // Перепроверяем после записи: другая вкладка могла показать карточку раньше.
      const current = await readState();
      if (!current || current[advert.id].done ||
          current[advert.id].lastShownAt !== shown[advert.id].lastShownAt) return;
      showAdvert(advert);
      stopPolling();
    } catch (_) {
      // Storage или DOM могут стать доступны позже — пробуем ещё раз.
    } finally {
      busy = false;
    }
  }

  window.__cfAdvertsUI = {
    isAuthed,
    isLoginScreen,
    maybeShow,
    scheduleNext,
    stopPolling,
    buildCard,
    qrDataUrl,
    /**
     * Явная точка входа для advertising-ветки сервера. Broadcast приходит из
     * background через chrome.runtime message; отсюда нельзя делать запросы
     * ни к серверу, ни к публичному домену. Состояние серверных рекламок
     * хранится отдельно от локального реестра (ровно одна локальная рекламка).
     */
    async showRemoteAdvert(broadcast) {
      const api = core();
      if (!api || !api.normalizeRemoteAdvert || !isAuthed() ||
          !window.__cfToast || typeof window.__cfToast.showCard !== "function") return false;
      const advert = api.normalizeRemoteAdvert(broadcast);
      if (!advert) return false;
      const state = await readState(api.REMOTE_STATE_KEY, api.normalizeRemoteState);
      if (!state) return false;
      const now = Date.now();
      if (!api.shouldShowRemote(advert, state, now)) return false;
      const shown = api.markShownRemote(state, advert, now);
      if (!await saveState(shown, api.REMOTE_STATE_KEY)) return false;
      const current = await readState(api.REMOTE_STATE_KEY, api.normalizeRemoteState);
      if (!current || !current[advert.id] ||
          current[advert.id].lastShownAt !== shown[advert.id].lastShownAt) return false;
      return showAdvert(advert, { remote: true });
    }
  };
  scheduleNext();
})();
