// Content script на crmfix.ru.
// 1) Отдаёт service worker'у токен доступа и id сервисного центра.
// 2) Кэширует их в chrome.storage, чтобы автопроверка работала без открытой вкладки.
// 3) Обрабатывает UI-уведомления о рассылках.

(() => {
  if (window.__crmfixBridge) return;
  window.__crmfixBridge = true;

  // Load UI notification panel
  const panelScript = document.createElement('script');
  panelScript.src = chrome.runtime.getURL('content/panel.js');
  document.head.appendChild(panelScript);

  const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  // Источник текущего СЦ — САМ CRM. При загрузке любой страницы (в том числе
  // /orders и /outsourcers) CRM запрашивает свой активный СЦ:
  //   GET /odata/servicecenters/<guid>?$expand=City(...),Organization(...)
  // Это надёжнее, чем угадывать по ключам localStorage: у разных сотрудников
  // ключи ORDERS_CONTROL_LAST_OPENING_DAY_* / PHOTOMONITORING_* могут содержать
  // разные СЦ (в том числе от других филиалов), и раньше брался первый попавшийся.
  function serviceCenterIdFromRequests() {
    try {
      const entries = performance.getEntriesByType("resource") || [];
      const found = [];
      for (const entry of entries) {
        const url = String(entry.name || "");
        if (!/\/odata\/servicecenters\//i.test(url)) continue;
        const match = url.match(/\/odata\/servicecenters\/([0-9a-f-]{36})/i);
        if (!match || !GUID_RE.test(match[1])) continue;
        // Полный запрос текущего СЦ от CRM содержит Organization($expand=...).
        // Одиночные запросы других СЦ из селекторов таким expand не обладают.
        found.push({ id: match[1], full: /Organization\s*\(/i.test(url) });
      }
      const full = found.filter((x) => x.full);
      if (full.length) return full[full.length - 1].id;
      if (found.length) return found[found.length - 1].id;
    } catch (_) {
      /* Performance API может быть недоступен */
    }
    return null;
  }

  // Запасной путь — только если CRM ещё не успел сделать запрос СЦ.
  function serviceCenterIdFromStorage() {
    try {
      const keys = Object.keys(localStorage);
      const key =
        keys.find((k) => k.startsWith("ORDERS_CONTROL_LAST_OPENING_DAY_")) ||
        keys.find(
          (k) => k.startsWith("PHOTOMONITORING_") && GUID_RE.test(k.replace("PHOTOMONITORING_", ""))
        );
      if (key) {
        const suffix = key
          .replace("ORDERS_CONTROL_LAST_OPENING_DAY_", "")
          .replace("PHOTOMONITORING_", "");
        if (GUID_RE.test(suffix)) return suffix;
      }
    } catch (_) {
      /* localStorage может быть недоступен — не критично */
    }
    return null;
  }

  function readContext() {
    const token = localStorage.getItem("access_token") || null;
    const serviceCenterId = serviceCenterIdFromRequests() || serviceCenterIdFromStorage();
    return { token, serviceCenterId, url: location.href, host: location.host };
  }

  // Единый флаг для остальных content-скриптов: лаунчеры не должны появляться
  // в форме авторизации, а фон расширения не должен работать на старом токене.
  function setAuthState(loggedIn) {
    try {
      const previous = window.__cfCrmfixAuth;
      const next = Boolean(loggedIn);
      window.__cfCrmfixAuth = { loggedIn: Boolean(loggedIn), at: Date.now() };
      document.documentElement.dataset.cfCrmfixAuth = loggedIn ? "in" : "out";
      // Content-скрипты слушают смену состояния: SPA-вход/выход не должен
      // ждать следующего интервала и не должен кешировать старый guard.
      if ((!previous || previous.loggedIn !== next)
          && typeof document.dispatchEvent === "function"
          && typeof CustomEvent === "function") {
        document.dispatchEvent(new CustomEvent("cf-crmfix-auth", { detail: { loggedIn: next } }));
      }
    } catch (_) {
      /* DOM может быть ещё не готов — следующий вызов поправит */
    }
  }

  function publishContext() {
    const ctx = readContext();
    setAuthState(Boolean(ctx.token));
    if (!ctx.token) {
      // токена нет (форма входа / выход) — удаляем просроченный кэш, иначе
      // service worker продолжит фоновые проверки от имени прошлой сессии.
      try {
        chrome.storage.local.remove("crmfixAuth");
      } catch (_) {
        /* контекст расширения мог обновиться */
      }
      return;
    }
    try {
      chrome.storage.local.set({
        crmfixAuth: { token: ctx.token, serviceCenterId: ctx.serviceCenterId, at: Date.now() }
      });
    } catch (_) {
      /* контекст расширения мог обновиться */
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.type !== "CRMFIX_GET_CONTEXT") return;
    const ctx = readContext();
    setAuthState(Boolean(ctx.token));
    sendResponse({
      ok: Boolean(ctx.token),
      ...ctx,
      error: ctx.token ? null : "В CrmFix нет access_token — обновите страницу или войдите заново."
    });
    return true;
  });

  publishContext();
  setInterval(publishContext, 60000);
  // SPA-авторизация/выход часто не перезагружает вкладку: обновляем флаг
  // сразу на переходе/возврате во вкладку, а не только раз в минуту.
  try {
    window.addEventListener("popstate", publishContext);
    window.addEventListener("focus", publishContext);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) publishContext();
    });
  } catch (_) {
    /* слушатели могут быть недоступны в минимальном окружении */
  }
})();