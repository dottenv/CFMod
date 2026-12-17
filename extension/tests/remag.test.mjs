// Парсер Remag (remag-opt.ru, Webasyst Shop-Script).
// Контракт модуля, адреса каталога/корзины/оформления, форма POST корзины.
// Сеть и DOM не нужны — проверяем чистую часть + тело POST через подмену fetch.
import test from "node:test";
import assert from "node:assert/strict";
import remag from "../modules/suppliers/parsers/remag.js";
import { validateParser } from "../modules/suppliers/loader.js";
import { callParser } from "../modules/suppliers/index.js";

test("remag: валидный модуль поставщика", () => {
  const report = validateParser(remag);
  assert.equal(report.ok, true, report.errors.join("; "));
  assert.equal(remag.key, "remag");
  assert.equal(remag.origin, "https://remag-opt.ru");
  assert.equal(remag.crmfixName, "Remag");
  assert.equal(typeof remag.auth.isAuthorized, "function");
  assert.equal(typeof remag.orders.list, "function");
  assert.equal(typeof remag.offers.search, "function");
  assert.equal(typeof remag.cart.get, "function");
  assert.equal(typeof remag.cart.add, "function");
  assert.equal(typeof remag.cart.setQty, "function");
  assert.equal(typeof remag.cart.remove, "function");
  assert.equal(typeof remag.warehouses.list, "function");
});

test("remag: автооформление выключено, открываем стандартную /shop/checkout", async () => {
  assert.equal(remag.capabilities.autoPlaceOrder, false);
  const url = await callParser("remag", "checkout.url", { origin: remag.origin, label: remag.label }, {});
  assert.equal(url.ok, true);
  assert.equal(url.data.url, "https://remag-opt.ru/shop/checkout");
});

test("remag: cart.add отправляет Webasyst mode=add на /shop/basket", async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: String(init?.body || ""), method: init?.method || "GET" });
    return { ok: true, status: 200, text: async () => "", json: async () => ({}) };
  };
  try {
    const res = await callParser(
      "remag",
      "cart.add",
      { origin: remag.origin, label: remag.label },
      { offer: { productId: "4127", name: "Дисплей", price: 8900, qty: 2 } }
    );
    assert.equal(res.ok, true, JSON.stringify(res));
    const post = calls.find((c) => c.method === "POST");
    assert.ok(post, "должен быть POST");
    assert.equal(post.url, "https://remag-opt.ru/shop/basket");
    const params = new URLSearchParams(post.body);
    assert.equal(params.get("mode"), "add");
    assert.equal(params.get("id"), "4127");
    assert.equal(params.get("pref"), "id");
    assert.equal(params.get("cnt"), "2");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("remag: cart.remove шлёт mode=del; warehouses возвращает один свой склад", async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: String(init?.body || ""), method: init?.method || "GET" });
    return { ok: true, status: 200, text: async () => "", json: async () => ({}) };
  };
  try {
    const del = await callParser(
      "remag",
      "cart.remove",
      { origin: remag.origin, label: remag.label },
      { offer: { basketItemId: "999", productId: "4127" } }
    );
    assert.equal(del.ok, true, JSON.stringify(del));
    const post = calls.find((c) => c.method === "POST");
    const params = new URLSearchParams(post.body);
    assert.equal(params.get("mode"), "del");
    assert.equal(params.get("id"), "999");

    const wh = await callParser("remag", "warehouses.list", { origin: remag.origin, label: remag.label }, {});
    assert.equal(wh.ok, true);
    assert.equal(wh.data.warehouses.length, 1);
    assert.equal(wh.data.warehouses[0].current, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
