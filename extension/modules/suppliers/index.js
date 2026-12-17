// Единая точка входа в слой парсеров.
//
// callParser / callParserHost ВСЕГДА возвращают envelope и никогда не бросают
// исключений. Все site-специфичные знания изолированы в ./parsers/*.js;
// вызывающая сторона видит только путь вида "orders.list" / "cart.setQty"
// и нормализованные данные. Состав модулей задаёт ./manifest.js, проверку
// контракта и изоляцию ошибок — ./loader.js.

import { PARSER_MODULES } from "./manifest.js";
import { createParserRegistry } from "./loader.js";
import {
  ok, fail, isEnvelope,
  normalizeOrder, normalizeOffer, normalizeCart, normalizeWarehouseList,
  normalizeAuth, normalizeLogin, normalizeMutation,
  normalizeCheckout, normalizeCheckoutUrl
} from "./contracts.js";
import {
  hostCartGet, hostCartMutate, hostWarehouseSet,
  hostCheckoutPlace, hostCheckoutOpen
} from "./host.js";

export { ok, fail, isEnvelope };
export { PARSER_API_VERSION, validateParser, defineParser, createParserRegistry } from "./loader.js";

const loadErrors = [];
const REGISTRY = createParserRegistry(PARSER_MODULES, {
  onError: ({ key, error }) => loadErrors.push(Object.freeze({ key, error }))
});

/** Модули, прошедшие проверку контракта. */
export const PARSERS = Object.freeze(REGISTRY.list());

/** Реестр целиком: list/get/has/failed нужны ядру и диагностике. */
export const parserRegistry = REGISTRY;

/** Ошибки автозагрузки: пустой массив — все модули валидны. */
export const parserLoadErrors = Object.freeze(loadErrors.slice());

/** Поставщики, участвующие в сверке/логине/корзине. */
export function supplierParsers() {
  return PARSERS.slice();
}

/** Найти парсер по ключу. */
export function getParser(key) {
  return REGISTRY.get(key);
}

/** Краткая сводка для UI / LIST_PARSERS. */
export function listParsers() {
  return PARSERS.map((p) => ({
    key: p.key,
    label: p.label,
    crmfixName: p.crmfixName,
    origin: p.origin,
    internal: Boolean(p.internal),
    marketplace: Boolean(p.capabilities && p.capabilities.marketplace),
    capabilities: { ...p.capabilities }
  }));
}

/** @deprecated псевдоним getParser() для старых вызовов. */
export function parserInfo(key) {
  return getParser(key);
}

/** @deprecated псевдоним PARSERS для старых вызовов. */
export const SUPPLIERS = PARSERS;

// ---------- контекст ----------

function prepareContext(parserKey, ctx) {
  const parser = getParser(parserKey);
  const source = ctx && typeof ctx === "object" ? ctx : {};
  const prepared = { ...source };
  prepared.parser = parserKey;
  prepared.origin = prepared.origin || (parser && parser.origin) || "";
  prepared.label = prepared.label || (parser && parser.label) || parserKey;
  if (prepared.key == null) prepared.key = parserKey;

  if (!prepared.cutoffMs) {
    const days = prepared.daysBack == null ? 14 : Number(prepared.daysBack);
    prepared.cutoffMs = Date.now() - (Math.max(Number.isFinite(days) ? days : 14, 1) + 2) * 86400000;
  }

  const config = parser && parser.config;
  if (config) {
    if (config.authPath && !prepared.authUrl) prepared.authUrl = `${prepared.origin}${config.authPath}`;
    if (config.loginPath && !prepared.loginUrl) prepared.loginUrl = `${prepared.origin}${config.loginPath}`;
    if (config.loginEndpoint && !prepared.loginEndpoint) prepared.loginEndpoint = config.loginEndpoint(prepared);
  }
  return prepared;
}

function getAt(obj, path) {
  return String(path || "").split(".").reduce(
    (current, part) => (current && typeof current === "object" ? current[part] : undefined),
    obj
  );
}

/**
 * Протокол вызова: args = { offer, qty }. Парсеры и host-мутаторы ожидают
 * сам offer. Раньше cart.add/remove получали весь args конвертом — отсюда
 * «неизвестен id товара» и «нет variant_id» даже при корректном поиске.
 * Для совместимости принимаем и «голый» offer в качестве args.
 */
function offerArg(args) {
  if (!args || typeof args !== "object") return {};
  return args.offer != null ? args.offer : args;
}

// ---------- нормализация составных результатов ----------

function normalizeOrderList(raw, ctx) {
  const list = Array.isArray(raw)
    ? raw
    : raw && Array.isArray(raw.orders) ? raw.orders : [];
  const all = list.map((item) => normalizeOrder(item, ctx));
  const withItems = all.filter((order) => order.items.length > 0);
  const orders = withItems
    .filter((order) => !order.cancelled)
    .map((order) => ({ ...order, supplier: order.supplier || ctx.parser }));
  const skipped = Array.isArray(raw && raw.skipped)
    ? raw.skipped
    : withItems
        .filter((order) => order.cancelled)
        .map((order) => ({ num: order.num, status: order.status, supplier: ctx.parser }));
  return { orders, skipped };
}

function normalizeOfferList(raw, ctx) {
  const list = Array.isArray(raw) ? raw : [];
  return list.map((item) => ({
    ...normalizeOffer(item, ctx),
    supplier: ctx.parser,
    supplierLabel: ctx.label,
    origin: ctx.origin
  }));
}

// ---------- описания вызываемых методов ----------

const CALL_SPECS = {
  "auth.isAuthorized": {
    normalize: normalizeAuth,
    invoke: (fn, ctx) => fn(ctx)
  },
  "auth.login": {
    normalize: normalizeLogin,
    invoke: (fn, ctx, args) => fn(ctx, args || {})
  },
  "orders.list": {
    normalize: normalizeOrderList,
    invoke: (fn, ctx) => fn(ctx)
  },
  "offers.search": {
    normalize: normalizeOfferList,
    invoke: (fn, ctx, args) => fn(ctx, args || {})
  },
  "cart.get": {
    normalize: normalizeCart,
    invoke: (fn, ctx) => fn(ctx)
  },
  "cart.add": {
    normalize: normalizeMutation,
    invoke: (fn, ctx, args) => fn(ctx, offerArg(args))
  },
  "cart.remove": {
    normalize: normalizeMutation,
    invoke: (fn, ctx, args) => fn(ctx, offerArg(args))
  },
  "cart.setQty": {
    normalize: normalizeMutation,
    invoke: (fn, ctx, args) => fn(ctx, offerArg(args), args && args.qty)
  },
  "warehouses.list": {
    normalize: normalizeWarehouseList,
    invoke: (fn, ctx) => fn(ctx)
  },
  "warehouses.set": {
    normalize: normalizeMutation,
    invoke: (fn, ctx, args) => fn(ctx, args || {})
  },
  "checkout.url": {
    normalize: normalizeCheckoutUrl,
    invoke: (fn, ctx) => fn(ctx)
  },
  "checkout.prepare": {
    normalize: normalizeMutation,
    invoke: (fn, ctx) => fn(ctx)
  },
  "checkout.place": {
    normalize: normalizeCheckout,
    invoke: (fn, ctx, args) => fn(
      ctx,
      (args && args.cart) || {},
      (args && args.options) || {},
      (args && args.context) || {}
    )
  }
};

/**
 * Вызвать обычный (offscreen-совместимый) метод парсера.
 * @returns {Promise<Envelope>}
 */
export async function callParser(parserKey, path, ctx, args) {
  try {
    const parser = getParser(parserKey);
    if (!parser) return fail(`Неизвестный парсер: ${parserKey}`, "UNKNOWN_PARSER");
    const spec = CALL_SPECS[path];
    if (!spec) return fail(`Неизвестный метод парсера: ${path}`, "UNKNOWN_METHOD");

    const fn = getAt(parser, path);
    if (typeof fn !== "function") {
      return fail(`Метод «${path}» не поддерживается «${parser.label}».`, "UNSUPPORTED_METHOD");
    }

    const prepared = prepareContext(parserKey, ctx);
    const raw = await spec.invoke(fn, prepared, args || {});
    let data;
    try {
      data = spec.normalize(raw, prepared);
    } catch (_) {
      // Нормализаторы не должны падать, но на всякий случай отдаём сырой результат.
      data = raw;
    }
    return ok(data, { parser: parserKey, path });
  } catch (err) {
    return fail(err, "PARSER_ERROR");
  }
}

/** Признак того, что метод должен выполняться в background (chrome.* API). */
export function isHostMethod(parserKey, path) {
  const parser = getParser(parserKey);
  if (!parser) return false;
  if (path === "checkout.open") return true;
  if (path === "checkout.place") return Boolean(parser.checkout && parser.checkout.host);
  if (path === "warehouses.set") return Boolean(parser.warehouses && parser.warehouses.hostSet);
  if (path && path.startsWith("cart.")) return Boolean(parser.cart && parser.cart.host);
  return false;
}

const HOST_NORMALIZERS = {
  "cart.get": normalizeCart,
  "cart.add": normalizeMutation,
  "cart.remove": normalizeMutation,
  "cart.setQty": normalizeMutation,
  "warehouses.set": normalizeMutation,
  "checkout.place": normalizeCheckout,
  "checkout.open": normalizeCheckout
};

/**
 * Вызвать привилегированный метод парсера (только в background).
 * @returns {Promise<Envelope>}
 */
export async function callParserHost(parserKey, path, ctx, args) {
  try {
    const parser = getParser(parserKey);
    if (!parser) return fail(`Неизвестный парсер: ${parserKey}`, "UNKNOWN_PARSER");
    if (!isHostMethod(parserKey, path)) {
      return fail(`Метод «${path}» не является host-методом.`, "NOT_A_HOST_METHOD");
    }
    const prepared = prepareContext(parserKey, ctx);
    let data;
    switch (path) {
      case "cart.get":
        data = await hostCartGet(prepared, args || {}, parser);
        break;
      case "cart.add":
        data = await hostCartMutate(prepared, "add", offerArg(args), args && args.qty, parser);
        break;
      case "cart.remove":
        data = await hostCartMutate(prepared, "remove", offerArg(args), args && args.qty, parser);
        break;
      case "cart.setQty":
        data = await hostCartMutate(prepared, "qty", offerArg(args), args && args.qty, parser);
        break;
      case "warehouses.set":
        data = await hostWarehouseSet(prepared, args || {}, parser);
        break;
      case "checkout.place":
        data = await hostCheckoutPlace(
          prepared,
          (args && args.cart) || {},
          (args && args.options) || {},
          parser
        );
        break;
      case "checkout.open":
        data = await hostCheckoutOpen(prepared, args || {}, parser);
        break;
      default:
        return fail(`Неизвестный host-метод: ${path}`, "UNKNOWN_HOST_METHOD");
    }

    const normalize = HOST_NORMALIZERS[path] || ((value) => value);
    let normalized;
    try {
      normalized = normalize(data, prepared);
    } catch (_) {
      normalized = data;
    }
    return ok(normalized, { parser: parserKey, path, host: true });
  } catch (err) {
    return fail(err, "HOST_ERROR");
  }
}
