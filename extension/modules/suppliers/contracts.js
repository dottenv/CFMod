// Единый контракт ответов парсеров.
//
// Любой публичный вызов парсера возвращает один из двух envelope:
//   { ok: true,  data, meta? }
//   { ok: false, error, code? }
//
// Нормализаторы НИКОГДА не бросают исключений и гарантируют форму полей,
// даже если сайт вернул мусор. Лишние поля сохраняются (обратная
// совместимость с UI и сверкой), но обязательные всегда присутствуют.

import { idOf } from "./helpers.js";

/**
 * @typedef {Object} EnvelopeOk
 * @property {true} ok
 * @property {*} data
 * @property {Object} [meta]
 *
 * @typedef {Object} EnvelopeFail
 * @property {false} ok
 * @property {string} error
 * @property {string} [code]
 *
 * @typedef {EnvelopeOk|EnvelopeFail} Envelope
 *
 * @typedef {Object} OrderItem
 * @property {string} name
 * @property {number} qty
 * @property {number} price
 *
 * @typedef {Object} Order
 * @property {string|number} id
 * @property {string|number} number
 * @property {string} date dd.MM.yyyy
 * @property {string} status
 * @property {boolean} cancelled
 * @property {OrderItem[]} items
 * @property {{parser:string, origin:string, href:string}} source
 *
 * @typedef {Object} Offer
 * @property {string|number} id
 * @property {string|number} productId
 * @property {string} name
 * @property {string} article
 * @property {number} price
 * @property {string} href
 * @property {string} image
 * @property {boolean} available
 * @property {number|null} stock
 * @property {number|null} maxQty
 * @property {{parser:string, origin:string}} source
 *
 * @typedef {Object} CartItem
 * @property {*} cartItemId
 * @property {number} qty
 * @property {string|number} [warehouseId]
 * @property {string} [warehouseName]
 *
 * @typedef {Object} Cart
 * @property {CartItem[]} items
 * @property {number} total
 * @property {Object} context
 *
 * @typedef {Object} WarehouseList
 * @property {Array<{id:string,name:string,address?:string,current:boolean}>} warehouses
 * @property {string} currentId
 * @property {string} [note]
 *
 * @typedef {Object} Auth
 * @property {boolean} authorized
 * @property {string|null} [error]
 */

function errorMessage(error) {
  if (error && typeof error === "object" && error.message) return String(error.message);
  if (error == null) return "Неизвестная ошибка парсера";
  return String(error);
}

/** Успешный ответ. */
export function ok(data, meta) {
  if (meta === undefined) return { ok: true, data };
  return { ok: true, data, meta };
}

/** Ответ с ошибкой. Никогда не выбрасывает. */
export function fail(error, code) {
  const envelope = { ok: false, error: errorMessage(error) };
  if (code != null && code !== "") envelope.code = String(code);
  return envelope;
}

/** Проверка, что значение — корректный envelope. */
export function isEnvelope(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if (value.ok === true) return Object.prototype.hasOwnProperty.call(value, "data");
  if (value.ok === false) return typeof value.error === "string" && value.error.length > 0;
  return false;
}

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function asString(value) {
  if (value == null) return "";
  return String(value);
}

function asNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function asNullableNumber(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function asBool(value) {
  return Boolean(value);
}

/** Явный логический флаг (boolean, 0/1, строковые true/false). Иначе null. */
function explicitBool(value) {
  if (typeof value === "boolean") return value;
  if (value === 0 || value === 1) return Boolean(value);
  if (typeof value === "string") {
    const s = value.trim().toLowerCase();
    if (s === "false" || s === "0" || s === "no" || s === "нет") return false;
    if (s === "true" || s === "1" || s === "yes" || s === "да") return true;
  }
  return null;
}

/** Конечное число или null; булевы флаги не превращаем в остаток 0/1. */
function stockNumber(value) {
  if (value == null || value === "" || typeof value === "boolean") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Наличие. Явный available (в том числе false) имеет приоритет; если поля нет,
 * выводим его из остатков и canBeOrdered. Явный null означает «источник не
 * знает» и сохраняется как null — не подменяем его догадкой.
 */
function availabilityOf(raw, stock) {
  if (raw.available === null) {
    // Источник явно не знает: остаток — реальный признак, а вот canBeOrdered
    // адаптеры часто выставляют по умолчанию, поэтому его здесь не используем.
    return stock !== null ? stock > 0 : null;
  }
  const explicit = explicitBool(raw.available);
  if (explicit !== null) return explicit;

  for (const key of ["in_stock", "inStock", "stock", "availableStock"]) {
    if (!(key in raw)) continue;
    const value = raw[key];
    const flag = explicitBool(value);
    if (flag !== null) return flag;
    const n = stockNumber(value);
    if (n !== null) return n > 0;
  }
  if (stock !== null) return stock > 0;
  const canOrder = explicitBool(raw.canBeOrdered);
  if (canOrder !== null) return canOrder;
  if (raw.includeInOrder === true) return true;
  return null;
}

function sourceOf(raw, ctx) {
  const rawSource = isObject(raw && raw.source) ? raw.source : {};
  return {
    parser: asString(rawSource.parser || (ctx && ctx.parser) || ""),
    origin: asString(rawSource.origin || (ctx && ctx.origin) || ""),
    href: asString(rawSource.href || (raw && raw.href) || "")
  };
}

/** dd.MM.yyyy из dd.MM.yyyy / ISO / timestamp. Никогда не бросает. */
function asDmy(value) {
  if (typeof value === "string") {
    const s = value.trim();
    if (/^\d{2}\.\d{2}\.\d{4}$/.test(s)) return s;
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[3]}.${m[2]}.${m[1]}`;
  }
  if (typeof value === "number") {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) {
      const p = (n) => String(n).padStart(2, "0");
      return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()}`;
    }
  }
  return "";
}

/** Заказ: гарантирует id/number/date/status/cancelled/items/source. */
export function normalizeOrder(raw, ctx = {}) {
  const r = isObject(raw) ? raw : {};
  const num = r.num ?? r.number ?? r.id ?? "";
  const date = asDmy(r.date || r.created_at || r.createdAt || r.created);
  return {
    ...r,
    id: r.id ?? num,
    number: r.number ?? num,
    // num — легаси-псевдоним, нужен reconcile.js и логам PURCHASE.
    num,
    date,
    status: asString(r.status),
    cancelled: asBool(r.cancelled) || asBool(r.isCancelled),
    items: asArray(r.items).map((item) => normalizeOrderItem(item, ctx)),
    source: sourceOf(r, ctx)
  };
}

function normalizeOrderItem(raw, ctx = {}) {
  const r = isObject(raw) ? raw : { name: asString(raw) };
  return {
    ...r,
    name: asString(r.name || r.product_name || r.title),
    qty: Math.max(0, asNumber(r.qty ?? r.quantity ?? r.count, 0)),
    price: asNumber(r.price ?? r.purchasePrice ?? r.purchase_price, 0)
  };
}

/** Предложение каталога: гарантирует цену, ссылку, наличие и остатки. */
export function normalizeOffer(raw, ctx = {}) {
  const r = isObject(raw) ? raw : {};
  // Раньше здесь появлялась пустая строка: она не nullish, поэтому доходила
  // до cart.add и вызывала «неизвестен id товара». Отсутствие id — это null.
  const productId = idOf([r.productId, r.product_id, r.product?.id, r.offerId, r.id]);
  const id = idOf([r.id, r.productId, r.product_id, r.product?.id, r.offerId]);
  const stock = stockNumber(r.stock ?? r.in_stock ?? r.in_stock_count ?? r.inStock ?? r.availableStock);
  // 99 — fallback только счётчика в UI; в нормализованных данных его нет.
  const maxQty = stockNumber(r.maxQty ?? r.max_qty ?? r.max ?? r.maxQuantity);
  return {
    ...r,
    id,
    productId,
    name: asString(r.name || r.title || r.product_name),
    article: asString(r.article || r.sku || r.code || r.vendorCode),
    price: asNumber(r.price ?? r.discountPrice ?? r.min_price ?? r.currentPrice, 0),
    href: asString(r.href || r.link || r.url || ""),
    image: asString(r.image || r.imageUrl || ""),
    available: availabilityOf(r, stock),
    stock,
    maxQty,
    source: sourceOf(r, ctx)
  };
}

/** Строка корзины = Offer + cartItemId/qty/склад. */
export function normalizeCartItem(raw, ctx = {}) {
  const r = isObject(raw) ? raw : {};
  const offer = normalizeOffer(r, ctx);
  const cartItemId = idOf([r.cartItemId, r.basketItemId, r.basket_id, r.itemId, r.id]);
  const warehouseId = r.warehouseId ?? r.storeId ?? r.storageId ?? null;
  const warehouseName = asString(r.warehouseName ?? r.storeName ?? r.storageName ?? "");
  return {
    ...offer,
    cartItemId,
    qty: Math.max(0, asNumber(r.qty ?? r.quantity ?? r.count, 0)),
    warehouseId,
    warehouseName,
    supplier: asString(r.supplier || (ctx && ctx.parser) || "")
  };
}

/** Корзина: массив строк или {items,total,context}. */
export function normalizeCart(raw, ctx = {}) {
  const r = Array.isArray(raw) ? { items: raw } : isObject(raw) ? raw : {};
  const items = asArray(r.items || r.products || r.cartProducts).map((item) =>
    normalizeCartItem(item, ctx)
  );
  const explicitTotal = asNullableNumber(r.total);
  return {
    ...r,
    items,
    total: explicitTotal != null
      ? explicitTotal
      : items.reduce((sum, item) => sum + item.price * item.qty, 0),
    context: isObject(r.context) ? r.context : {}
  };
}

/** Список складов. */
export function normalizeWarehouseList(raw, ctx = {}) {
  const r = Array.isArray(raw) ? { warehouses: raw } : isObject(raw) ? raw : {};
  const warehouses = asArray(r.warehouses).map((w, index) => {
    const item = isObject(w) ? w : { id: w, name: String(w || "") };
    return {
      ...item,
      id: asString(item.id ?? item.slug ?? ""),
      name: asString(item.name || item.label || item.title || `Склад ${index + 1}`),
      ...(item.address != null ? { address: asString(item.address) } : {}),
      current: asBool(item.current)
    };
  });
  const currentId = asString(
    r.currentId ?? (warehouses.find((w) => w.current) || {}).id ?? ""
  );
  return {
    ...r,
    warehouses,
    currentId,
    ...(r.note != null ? { note: asString(r.note) } : {})
  };
}

/** Результат проверки доступа. error=null означает «сайт ответил, это форма входа». */
export function normalizeAuth(raw, ctx = {}) {
  const r = isObject(raw) ? raw : {};
  return {
    ...r,
    key: asString(r.key || (ctx && ctx.key) || (ctx && ctx.parser) || ""),
    label: asString(r.label || (ctx && ctx.label) || ""),
    origin: asString(r.origin || (ctx && ctx.origin) || ""),
    authorized: asBool(r.authorized),
    error: r.error === undefined ? null : r.error
  };
}

/** Универсальный нормализатор для login / mutation / checkout. */
function normalizeResult(raw, kind, ctx = {}) {
  const r = isObject(raw) ? raw : raw === true ? { ok: true } : {};
  const okFlag = r.ok !== false;
  const result = {
    ...r,
    ok: okFlag
  };
  if (kind === "checkout" && result.message === undefined) {
    result.message = `Операция «${kind}» выполнена.`;
  }
  if (!okFlag && result.error === undefined) {
    result.error = `${kind}: операция не выполнена.`;
  }
  return result;
}

export function normalizeLogin(raw, ctx = {}) {
  return normalizeResult(raw, "login", ctx);
}

export function normalizeMutation(raw, ctx = {}) {
  return normalizeResult(raw, "mutation", ctx);
}

export function normalizeCheckout(raw, ctx = {}) {
  return normalizeResult(raw, "checkout", ctx);
}

/** checkout.url может вернуть строку — приводим к объекту. */
export function normalizeCheckoutUrl(raw, ctx = {}) {
  if (typeof raw === "string" || typeof raw === "number") {
    return { url: asString(raw), ok: true };
  }
  return normalizeResult(raw, "checkout", ctx);
}
