// Offscreen-документ: здесь есть DOMParser и доступ к сети с cookies поставщиков.
//
// Единый протокол — PARSER_CALL:
//   { type: "PARSER_CALL", parser, path, ctx, args } -> callParser(...) -> envelope
//
// Все селекторы, endpoints и site-специфика живут в modules/suppliers/*.js.
// Ниже — только маршрутизация + компактная совместимость со старыми типами
// сообщений (COLLECT/AUTH/…), чтобы не ломать за-aged вызовы.

import { callParser } from "./modules/suppliers/index.js";

function errorText(err) {
  return String((err && err.message) || err || "Неизвестная ошибка парсера");
}

function sendEnvelope(promise, sendResponse) {
  promise
    .then((env) => sendResponse(env && typeof env === "object" ? env : { ok: false, error: "Парсер вернул пустой ответ" }))
    .catch((err) => sendResponse({ ok: false, error: errorText(err), code: "OFFSCREEN_ERROR" }));
}

// --- совместимость: старый тип сообщения -> путь парсера и формат ответа ---
const LEGACY = {
  COLLECT: {
    path: "orders.list",
    ctx: (m) => ({ daysBack: m.daysBack, key: m.key, origin: m.origin, label: m.label }),
    shape: (env) => ({
      ok: env.ok,
      error: env.error,
      orders: (env.data && env.data.orders) || [],
      skipped: (env.data && env.data.skipped) || []
    })
  },
  AUTH: {
    path: "auth.isAuthorized",
    ctx: (m) => ({ key: m.key, origin: m.origin, label: m.label }),
    shape: (env) => ({ ok: env.ok, error: env.error, auth: env.data })
  },
  LOGIN: {
    path: "auth.login",
    ctx: (m) => ({ origin: m.origin, label: m.label }),
    args: (m) => ({ login: m.login, password: m.password }),
    shape: (env) => ({ ok: env.ok, error: env.error, result: env.data })
  },
  PRICE_OPTIONS: {
    path: "offers.search",
    ctx: (m) => ({ origin: m.origin, query: m.query }),
    args: (m) => ({ query: m.query }),
    shape: (env) => ({ ok: env.ok, error: env.error, offers: env.data || [] })
  },
  CART_ADD: {
    path: "cart.add",
    ctx: (m) => ({ origin: m.origin }),
    args: (m) => ({ offer: m.offer || {} }),
    shape: (env) => ({ ok: env.ok, error: env.error, result: env.data })
  },
  CART_REMOVE: {
    path: "cart.remove",
    ctx: (m) => ({ origin: m.origin }),
    args: (m) => ({ offer: m.offer || {} }),
    shape: (env) => ({ ok: env.ok, error: env.error, result: env.data })
  },
  CART_QTY: {
    path: "cart.setQty",
    ctx: (m) => ({ origin: m.origin }),
    args: (m) => ({ offer: m.offer || {}, qty: m.qty }),
    shape: (env) => ({ ok: env.ok, error: env.error, result: env.data })
  },
  WAREHOUSES: {
    path: "warehouses.list",
    ctx: (m) => ({ origin: m.origin }),
    shape: (env) => ({ ok: env.ok, error: env.error, ...(env.data || {}) })
  },
  SET_WAREHOUSE: {
    path: "warehouses.set",
    ctx: (m) => ({ origin: m.origin }),
    args: (m) => ({ warehouseId: m.warehouseId, warehouseName: m.warehouseName }),
    shape: (env) => ({ ok: env.ok, error: env.error, result: env.data })
  },
  PLACE_ORDER: {
    path: "checkout.place",
    ctx: (m) => ({ origin: m.origin }),
    args: (m) => ({ options: m.options || {}, context: m.context || {} }),
    shape: (env) => ({ ok: env.ok, error: env.error, result: env.data })
  }
};

function handleOffscreenMessage(msg, _sender, sendResponse) {
  if (!msg || msg.target !== "offscreen") return;

  // Готовность: background ждёт этого ответа перед PARSER_CALL, чтобы не
  // отправлять запросы в документ, чей module-скрипт ещё не повесил слушатель.
  if (msg.type === "OFFSCREEN_PING") {
    sendResponse({ ok: true });
    return true;
  }

  // Основной универсальный путь.
  if (msg.type === "PARSER_CALL") {
    sendEnvelope(callParser(msg.parser, msg.path, msg.ctx, msg.args), sendResponse);
    return true;
  }

  // Агрегированная корзина: общий проход по поставщикам без site-специфики.
  if (msg.type === "CART_ALL") {
    const job = Promise.all(
      (msg.suppliers || []).map(async (s) => {
        try {
          const env = await callParser(s.parser, "cart.get", { origin: s.origin, label: s.label });
          if (!env.ok) throw new Error(env.error || "корзина недоступна");
          return {
            parser: s.parser,
            label: s.label,
            origin: s.origin,
            warehouseId: s.warehouseId || "",
            warehouseName: s.warehouseName || "",
            items: (env.data && env.data.items) || [],
            error: null
          };
        } catch (err) {
          return {
            parser: s.parser,
            label: s.label,
            origin: s.origin,
            warehouseId: s.warehouseId || "",
            warehouseName: s.warehouseName || "",
            items: [],
            error: errorText(err)
          };
        }
      })
    ).then((parts) => ({ ok: true, parts }));
    sendEnvelope(job, sendResponse);
    return true;
  }

  // Узкий слой совместимости со старыми типами.
  const legacy = LEGACY[msg.type];
  if (legacy) {
    const job = callParser(msg.parser, legacy.path, legacy.ctx ? legacy.ctx(msg) : msg, legacy.args ? legacy.args(msg) : {})
      .then((env) => legacy.shape(env));
    sendEnvelope(job, sendResponse);
    return true;
  }

  sendResponse({ ok: false, error: `Неизвестная команда offscreen: ${msg.type}` });
  return true;
}

// В браузере слушатель регистрируется сразу при вычислении модуля. В Node
// (импорт для тестов/проверок) chrome отсутствует — модуль должен импортироваться
// без ошибок, не выполняя регистрацию.
if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
  chrome.runtime.onMessage.addListener(handleOffscreenMessage);
}

export { handleOffscreenMessage };
