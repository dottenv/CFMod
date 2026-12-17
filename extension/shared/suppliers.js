// @deprecated Совместимая оболочка поверх единого слоя парсеров.
//
// Вся site-специфика перенесена в модуль поставщиков:
// modules/suppliers/parsers/{moba,liberti,partsdirect,mlservice}.js,
// общие утилиты — в modules/suppliers/helpers.js, контракт ответов — в
// modules/suppliers/contracts.js. Новый код должен импортировать напрямую из
// modules/suppliers/index.js.
//
// Этот файл оставлен только ради старых импортов (options.js и внешних вызовов):
// каждая функция здесь просто вызывает callParser() и «разворачивает» envelope
// в тот формат, который был до рефакторинга.

import { getParser, callParser, supplierParsers } from "../modules/suppliers/index.js";
import { firstImageUrl } from "../modules/suppliers/helpers.js";

export { firstImageUrl };

function legacyView(parser) {
  if (!parser) return null;
  const config = parser.config || {};
  return {
    key: parser.key,
    label: parser.label,
    crmfixName: parser.crmfixName,
    origin: parser.origin,
    authUrl: (origin) => `${origin || parser.origin}${config.authPath || "/"}`,
    loginUrl: (origin) => `${origin || parser.origin}${config.loginPath || "/"}`
  };
}

/** @deprecated Используйте PARSERS из ./parsers/index.js. */
export const SUPPLIERS = supplierParsers().map(legacyView);

/** @deprecated Используйте getParser() из ./parsers/index.js. */
export function supplierByKey(key) {
  return legacyView(getParser(key));
}

/** @deprecated Используйте getParser() из ./parsers/index.js. */
export function parserInfo(key) {
  return supplierByKey(key);
}

function unwrap(env, what) {
  if (!env || typeof env !== "object") throw new Error(`${what}: парсер не ответил.`);
  if (!env.ok) throw new Error(env.error || `${what}: ошибка парсера.`);
  return env.data;
}

/** @deprecated Используйте callParser(key, "orders.list", ctx). */
export async function collectOrders(key, opts = {}) {
  const data = unwrap(await callParser(key, "orders.list", opts), "Заказы");
  return { orders: (data && data.orders) || [], skipped: (data && data.skipped) || [] };
}

/** @deprecated Используйте callParser(key, "auth.isAuthorized", ctx). */
export async function checkSupplierAuth(key, opts = {}) {
  return unwrap(await callParser(key, "auth.isAuthorized", opts), "Проверка доступа");
}

/** @deprecated Используйте callParser(key, "auth.login", ctx, args). */
export async function loginSupplier(key, opts = {}) {
  return unwrap(
    await callParser(key, "auth.login", opts, { login: opts.login, password: opts.password }),
    "Вход"
  );
}

/** @deprecated Используйте callParser(key, "offers.search", ctx, args). */
export async function searchSupplierOffers(key, opts = {}) {
  return unwrap(
    await callParser(key, "offers.search", { origin: opts.origin, query: opts.query }, { query: opts.query }),
    "Поиск предложений"
  );
}

/** @deprecated Используйте callParser(key, "cart.get", ctx). */
export async function fetchSupplierCart(key, opts = {}) {
  const data = unwrap(await callParser(key, "cart.get", opts), "Корзина");
  return (data && data.items) || [];
}

/** @deprecated Используйте callParser(key, "cart.add", ctx, args). */
export async function addSupplierCartItem(key, opts = {}) {
  return unwrap(await callParser(key, "cart.add", opts, { offer: opts.offer || {} }), "Добавление в корзину");
}

/** @deprecated Используйте callParser(key, "cart.remove", ctx, args). */
export async function removeSupplierCartItem(key, opts = {}) {
  return unwrap(await callParser(key, "cart.remove", opts, { offer: opts.offer || {} }), "Удаление из корзины");
}

/** @deprecated Используйте callParser(key, "cart.setQty", ctx, args). */
export async function setSupplierCartQty(key, opts = {}) {
  return unwrap(
    await callParser(key, "cart.setQty", opts, { offer: opts.offer || {}, qty: opts.qty }),
    "Изменение количества"
  );
}

/** @deprecated Используйте callParser(key, "warehouses.list", ctx). */
export async function listSupplierWarehouses(key, opts = {}) {
  const data = unwrap(await callParser(key, "warehouses.list", opts), "Склады") || {};
  const parser = getParser(key);
  return {
    parser: key,
    label: (parser && parser.label) || key,
    origin: opts.origin || (parser && parser.origin) || "",
    ...data
  };
}

/** @deprecated Используйте callParser(key, "warehouses.set", ctx, args). */
export async function setSupplierWarehouse(key, opts = {}) {
  return unwrap(
    await callParser(key, "warehouses.set", opts, {
      warehouseId: opts.warehouseId,
      warehouseName: opts.warehouseName
    }),
    "Переключение склада"
  );
}

/** @deprecated Используйте callParser(key, "checkout.place", ctx, args). */
export async function placeSupplierOrder(key, opts = {}) {
  return unwrap(
    await callParser(key, "checkout.place", opts, {
      options: opts.options || {},
      context: opts.context || {}
    }),
    "Оформление заказа"
  );
}

/** @deprecated Используйте callParser(key, "checkout.url", ctx). */
export function supplierCheckoutUrl(key, opts = {}) {
  const parser = getParser(key);
  if (!parser) throw new Error(`Неизвестный парсер: ${key}`);
  const origin = opts.origin || parser.origin;
  const url = parser.checkout && parser.checkout.url;
  return typeof url === "function" ? url({ origin, parser: key }) : `${origin}/cart`;
}

/** @deprecated Используйте callParser("moba", "checkout.prepare", ctx). */
export async function prepareMobaCheckout(opts = {}) {
  return unwrap(await callParser("moba", "checkout.prepare", opts), "Подготовка корзины Moba");
}
