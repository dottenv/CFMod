// Контрактные тесты единого слоя парсеров.
// Запуск: node --test crmfix-extension/tests/parser-contract.test.mjs
//
// Сеть подменяется целиком: site-специфичные парсеры не должны обращаться
// к реальным поставщикам. Проверяем только публичный контракт — envelope,
// нормализованные формы и универсальную маршрутизацию.

import test from "node:test";
import assert from "node:assert/strict";

import {
  PARSERS,
  SUPPLIERS,
  getParser,
  listParsers,
  callParser,
  callParserHost,
  isHostMethod,
  supplierParsers,
  ok,
  fail,
  isEnvelope
} from "../modules/suppliers/index.js";
import {
  normalizeOrder,
  normalizeOffer,
  normalizeCartItem,
  normalizeCart,
  normalizeWarehouseList,
  normalizeAuth,
  normalizeLogin,
  normalizeMutation,
  normalizeCheckout
} from "../modules/suppliers/contracts.js";

const REQUIRED_FIELDS = [
  "key", "label", "crmfixName", "origin", "capabilities",
  "auth", "orders", "offers", "cart", "warehouses", "checkout"
];

function withFetch(stub, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = stub;
  return Promise.resolve().then(fn).finally(() => {
    globalThis.fetch = original;
  });
}

function withChrome(stub, fn) {
  const original = globalThis.chrome;
  globalThis.chrome = stub;
  return Promise.resolve().then(fn).finally(() => {
    globalThis.chrome = original;
  });
}

function fakeResponse(url, body) {
  return {
    ok: true,
    status: 200,
    url,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body))
  };
}

test("реестр парсеров полон и у каждого есть обязательные поля", () => {
  const keys = PARSERS.map((p) => p.key);
  assert.deepEqual(keys, ["moba", "liberti", "partsdirect", "mlservice", "remag"]);
  assert.equal(SUPPLIERS, PARSERS);
  assert.deepEqual(listParsers().map((p) => p.key), keys);
  assert.deepEqual(supplierParsers().map((p) => p.key), keys);

  for (const parser of PARSERS) {
    for (const field of REQUIRED_FIELDS) {
      assert.ok(field in parser, `${parser.key}: нет поля ${field}`);
    }
    assert.equal(getParser(parser.key), parser);
  }
});

test("ok/fail/isEnvelope образуют единый формат ответа", () => {
  assert.deepEqual(ok({ a: 1 }), { ok: true, data: { a: 1 } });
  assert.deepEqual(ok(null, { parser: "moba" }), { ok: true, data: null, meta: { parser: "moba" } });
  assert.deepEqual(fail(new Error("boom"), "X"), { ok: false, error: "boom", code: "X" });
  assert.equal(isEnvelope(ok(1)), true);
  assert.equal(isEnvelope(fail("bad")), true);
  assert.equal(isEnvelope({ ok: true }), false);
  assert.equal(isEnvelope({ ok: false, error: "" }), false);
});

test("callParser никогда не бросает и возвращает envelope на плохом вызове", async () => {
  const unknown = await callParser("no-such-parser", "orders.list");
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, "UNKNOWN_PARSER");
  assert.equal(isEnvelope(unknown), true);

  const unknownPath = await callParser("moba", "orders.drop");
  assert.equal(unknownPath.ok, false);
  assert.equal(unknownPath.code, "UNKNOWN_METHOD");

  const noSetter = await callParser("partsdirect", "warehouses.set", {}, { warehouseId: "1" });
  assert.equal(noSetter.ok, false);
  assert.equal(noSetter.code, "UNSUPPORTED_METHOD");
});

test("callParser сетевую ошибку превращает в fail-envelope", () => {
  return withFetch(async () => {
    throw new Error("offline: no supplier");
  }, async () => {
    const env = await callParser("moba", "auth.isAuthorized", { origin: "https://example.test" });
    assert.equal(env.ok, false);
    assert.equal(env.code, "PARSER_ERROR");
    assert.match(env.error, /offline: no supplier/);
    assert.equal(isEnvelope(env), true);
  });
});

test("callParser нормализует успешный ответ (fetch подменён)", () => {
  return withFetch(async (url) => {
    const u = String(url);
    if (u.includes("/api/warehouses")) {
      return fakeResponse(u, { data: [{ id: 7, slug: "msk", name: "Москва", address: "ул. Тестовая" }] });
    }
    if (u.includes("/api/users/me")) {
      return fakeResponse(u, { data: { id: 1, preferred_warehouse_id: 7 } });
    }
    throw new Error(`неожиданный адрес: ${u}`);
  }, async () => {
    const env = await callParser("mlservice", "warehouses.list", { origin: "https://mlservice.pro" });
    assert.equal(env.ok, true, env.error);
    assert.equal(env.meta.parser, "mlservice");
    assert.equal(env.meta.path, "warehouses.list");
    assert.deepEqual(env.data.warehouses, [{
      id: "msk",
      name: "Москва",
      address: "ул. Тестовая",
      current: true,
      warehouseId: 7
    }]);
    assert.equal(env.data.currentId, "7");
  });
});

test("isHostMethod и callParserHost не содержат site-специфики в вызывающем коде", () => {
  assert.equal(isHostMethod("mlservice", "cart.get"), true);
  assert.equal(isHostMethod("mlservice", "warehouses.set"), true);
  assert.equal(isHostMethod("liberti", "checkout.place"), true);
  assert.equal(isHostMethod("partsdirect", "checkout.open"), true);
  assert.equal(isHostMethod("partsdirect", "cart.get"), false);

  const notHost = { ok: false, code: "NOT_A_HOST_METHOD" };
  return callParserHost("partsdirect", "cart.get", {}).then((env) => {
    assert.equal(env.ok, notHost.ok);
    assert.equal(env.code, notHost.code);
  });
});

test("checkout.open открывает страницу оформления ровно один раз", () => {
  const created = [];
  const chromeStub = {
    tabs: {
      create: async (opts) => {
        created.push(opts);
        return { id: created.length, ...opts };
      }
    }
  };
  return withChrome(chromeStub, async () => {
    const env = await callParserHost("partsdirect", "checkout.open", {
      origin: "https://www.partsdirect.ru",
      label: "PartsDirect"
    });
    assert.equal(env.ok, true, env.error);
    assert.equal(env.data.url, "https://www.partsdirect.ru/order/");
    assert.equal(env.data.manual, true);
    assert.deepEqual(created, [{ url: "https://www.partsdirect.ru/order/", active: true }]);
  });
});

test("нормализаторы гарантируют форму заказа, предложения и корзины", () => {
  const order = normalizeOrder({
    num: "42",
    date: "2024-03-04T12:00:00Z",
    status: "В работе",
    items: [{ name: "Матрица", qty: "2", price: "4150" }],
    href: "https://example.test/orders/42"
  }, { parser: "moba", origin: "https://example.test" });
  assert.equal(order.id, "42");
  assert.equal(order.number, "42");
  assert.equal(order.num, "42"); // легаси-псевдоним для reconcile.js
  assert.equal(order.date, "04.03.2024");
  assert.equal(order.cancelled, false);
  assert.deepEqual(order.items, [{ name: "Матрица", qty: 2, price: 4150 }]);
  assert.deepEqual(order.source, {
    parser: "moba",
    origin: "https://example.test",
    href: "https://example.test/orders/42"
  });

  const offer = normalizeOffer({ productId: 5, title: "Шланга", price: "100", in_stock: 3 });
  assert.equal(offer.productId, 5);
  assert.equal(offer.name, "Шланга");
  assert.equal(offer.price, 100);
  assert.equal(offer.available, true);
  assert.equal(offer.stock, 3);

  const item = normalizeCartItem({ id: "abc", qty: "3", price: 10 });
  assert.equal(item.cartItemId, "abc");
  assert.equal(item.qty, 3);

  const cart = normalizeCart({ items: [item], total: 30, context: { selectedWarehouse: "msk" } });
  assert.equal(cart.items.length, 1);
  assert.equal(cart.total, 30);
  assert.deepEqual(cart.context, { selectedWarehouse: "msk" });
});

test("нормализаторы auth/login/mutation/checkout устойчивы к мусору", () => {
  assert.deepEqual(
    normalizeAuth({ authorized: 1 }, { parser: "moba" }).authorized,
    true
  );
  assert.equal(normalizeLogin(null).ok, true);
  assert.equal(normalizeMutation({ ok: false, error: "нет" }).ok, false);
  const checkout = normalizeCheckout({ ok: true, manual: true, url: "https://example.test/order" });
  assert.equal(checkout.ok, true);
  assert.equal(checkout.manual, true);
  assert.equal(checkout.url, "https://example.test/order");
  assert.equal(typeof checkout.message, "string");
  assert.equal(normalizeWarehouseList([]).warehouses.length, 0);
});

test("deprecated-фасад остаётся импортируемым и делегирует парсерам", async () => {
  const facade = await import("../shared/suppliers.js");
  assert.deepEqual(facade.SUPPLIERS.map((s) => s.key), supplierParsers().map((p) => p.key));
  for (const name of [
    "supplierByKey", "parserInfo", "prepareMobaCheckout", "firstImageUrl",
    "collectOrders", "checkSupplierAuth", "loginSupplier", "searchSupplierOffers",
    "fetchSupplierCart", "addSupplierCartItem", "removeSupplierCartItem",
    "setSupplierCartQty", "listSupplierWarehouses", "setSupplierWarehouse",
    "placeSupplierOrder", "supplierCheckoutUrl"
  ]) {
    assert.equal(typeof facade[name], "function", `нет экспорта ${name}`);
  }
  assert.equal(facade.parserInfo("moba").key, "moba");
  assert.equal(facade.supplierCheckoutUrl("partsdirect", { origin: "https://www.partsdirect.ru" }),
    "https://www.partsdirect.ru/order/");
});
