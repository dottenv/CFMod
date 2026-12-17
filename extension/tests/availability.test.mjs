// Регрессионные тесты честного наличия/остатка в корзине.
// Запуск: node --test crmfix-extension/tests/availability.test.mjs
//
// Сеть подменяется целиком: chrome API и реальные поставщики не используются.

import test from "node:test";
import assert from "node:assert/strict";

import { callParser } from "../modules/suppliers/index.js";
import { normalizeOffer, normalizeCart, normalizeCartItem } from "../modules/suppliers/contracts.js";
import { flagOf, numOrNull } from "../modules/suppliers/helpers.js";

const ORIGIN = "https://novosibirsk.moba.ru";

function withFetch(stub, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = stub;
  return Promise.resolve().then(fn).finally(() => {
    globalThis.fetch = original;
  });
}

function fakeJson(url, body) {
  return {
    ok: true,
    status: 200,
    url,
    text: async () => JSON.stringify(body)
  };
}

function cartResponse(items) {
  return (url) => {
    if (String(url).includes("/api/cart")) return fakeJson(url, { cartProducts: items });
    throw new Error(`неожиданный адрес: ${url}`);
  };
}

async function mobaCart(items) {
  return await withFetch(cartResponse(items), async () => {
    const env = await callParser("moba", "cart.get", { origin: ORIGIN, label: "Moba" });
    assert.equal(env.ok, true, env.error);
    assert.equal(env.data.items.length, 1);
    return env.data.items[0];
  });
}

test("Moba: реальный in_stock из basket даёт available/stock/maxQty и сохраняет id строки", async () => {
  const item = await mobaCart([{
    title: "Матрица MNF601BS1-1",
    quantity: 1,
    price: 4150,
    productId: 701,
    basketItemId: 90012,
    canBeOrdered: true,
    basket: JSON.stringify({ current: 1, max: 50, in_stock: 2 })
  }]);

  assert.equal(item.available, true);
  assert.equal(item.stock, 2);
  assert.equal(item.maxQty, 2); // минимум из max=50 и in_stock=2, а не 50 и не 99
  assert.equal(item.cartItemId, 90012);
  assert.equal(item.basketItemId, 90012);
  assert.equal(item.productId, 701);
  assert.equal(item.canBeOrdered, true);
});

test("Moba: без данных об остатке available не true и maxQty — null", async () => {
  const item = await mobaCart([{
    title: "Товар без остатка",
    quantity: 1,
    price: 100,
    productId: 702,
    basketItemId: 90013
  }]);

  assert.notEqual(item.available, true);
  assert.equal(item.available, null); // источник не знает — не выдумываем true/false
  assert.equal(item.stock, null);
  assert.equal(item.maxQty, null); // UI покажет «остаток уточняется», а не «99 шт.»
});

test("Moba: явный available:false уважается даже при наличии остатка", async () => {
  const item = await mobaCart([{
    title: "Отложенный товар",
    quantity: 1,
    price: 250,
    productId: 703,
    basketItemId: 90014,
    available: false,
    basket: JSON.stringify({ max: 50, in_stock: 4 })
  }]);

  assert.equal(item.available, false);
  assert.equal(item.stock, 4);
  assert.equal(item.maxQty, 4);
});

test("normalizeOffer уважает явный available:false и не подставляет 99", () => {
  const explicit = normalizeOffer({
    productId: 12,
    name: "Товар",
    price: 100,
    available: false,
    stock: 5,
    maxQty: 3
  });
  assert.equal(explicit.available, false);
  assert.equal(explicit.stock, 5);
  assert.equal(explicit.maxQty, 3);

  const unknown = normalizeOffer({ productId: 13, name: "Без остатка", price: 100 });
  assert.equal(unknown.available, null);
  assert.equal(unknown.stock, null);
  assert.equal(unknown.maxQty, null); // 99 — только fallback счётчика в UI

  const derived = normalizeOffer({ productId: 14, name: "По остатку", price: 100, in_stock: "2" });
  assert.equal(derived.available, true);
  assert.equal(derived.stock, 2);

  const byCanOrder = normalizeOffer({ productId: 15, name: "По флагу", price: 100, canBeOrdered: true });
  assert.equal(byCanOrder.available, true);
});

test("normalizeCart сохраняет items и total и не портит канонические поля", () => {
  const item = normalizeCartItem({
    cartItemId: "row-1",
    name: "Товар",
    price: 150,
    qty: 2,
    available: true,
    stock: 2,
    maxQty: 2
  });
  assert.equal(item.available, true);
  assert.equal(item.stock, 2);
  assert.equal(item.maxQty, 2);
  assert.equal(item.cartItemId, "row-1");

  const cart = normalizeCart({
    items: [item],
    total: 300,
    context: { selectedWarehouse: "msk" }
  });
  assert.equal(cart.items.length, 1);
  assert.equal(cart.total, 300);
  assert.equal(cart.items[0].available, true);
  assert.deepEqual(cart.context, { selectedWarehouse: "msk" });
});

test("локальные helper-функции не превращают отсутствующие данные в флаги", () => {
  assert.equal(numOrNull(undefined), null);
  assert.equal(numOrNull(true), null);
  assert.equal(numOrNull("4"), 4);
  assert.equal(flagOf("false"), false);
  assert.equal(flagOf(0), false);
  assert.equal(flagOf("мусор"), null);
});
