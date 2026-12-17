// Основной склад в «Маркете»: остатки текущего СЦ из WarehousePartItems.
import test from "node:test";
import assert from "node:assert/strict";
import { searchMainWarehouse, MAIN_WAREHOUSE_PARSER } from "../background/warehouse.js";

const SC = "84aacdc2-1211-11f1-81e7-005056011ef2";
const TOKEN = "test-token";

function item(id, partId, name, extra = {}) {
  return {
    Id: id,
    PartId: partId,
    Part: { Id: partId, Name: name, Code: "A1", SellingPrice: 5000, ...extra }
  };
}

function fakeOdata(pages = []) {
  const calls = [];
  let index = 0;
  const impl = async (token, requestPath) => {
    calls.push(requestPath);
    assert.equal(token, TOKEN);
    assert.match(requestPath, /^\/odata\/WarehousePartItems\?/);
    const page = pages[index] || [];
    index += 1;
    return { value: page };
  };
  return { impl, calls };
}

test("склад ищет остатки текущего СЦ и суммирует дубли", async () => {
  const { impl, calls } = fakeOdata([[
    item("i1", "part-1", "Дисплей iPhone 13"),
    item("i2", "part-1", "Дисплей iPhone 13"),
    item("i3", "part-2", "Аккумулятор iPhone 13", { SellingPrice: 0, PurchasePrice: 1200 })
  ]]);
  const result = await searchMainWarehouse({
    token: TOKEN,
    serviceCenterId: SC,
    query: "iPhone 13",
    odataImpl: impl
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0], /ServiceCenterId%20eq%20/);
  assert.match(calls[0], /IsReserved%20eq%20false/);
  assert.match(calls[0], /IsDefective%20eq%20false/);
  assert.match(calls[0], /contains\(Part%2FName/);
  assert.match(calls[0], /Part\(/);

  assert.equal(result.offers.length, 2);
  const display = result.offers.find((offer) => offer.productId === "part-1");
  assert.equal(display.supplier, MAIN_WAREHOUSE_PARSER);
  assert.equal(display.supplierLabel, "Основной склад");
  assert.equal(display.stock, 2);
  assert.equal(display.maxQty, 2);
  assert.equal(display.price, 5000);
  assert.equal(display.available, true);
  const battery = result.offers.find((offer) => offer.productId === "part-2");
  assert.equal(battery.price, 1200, "нет цены продажи — берём закупочную");
  assert.equal(result.matched, 2);
});

test("склад листает страницы, пока страница полная", async () => {
  const full = Array.from({ length: 100 }, (_, index) => item(`i${index}`, `part-${index}`, `Деталь ${index}`));
  const { impl, calls } = fakeOdata([full, [item("last", "part-x", "Последняя")]]);
  const result = await searchMainWarehouse({
    token: TOKEN,
    serviceCenterId: SC,
    query: "Деталь",
    odataImpl: impl
  });
  assert.equal(calls.length, 2);
  assert.equal(result.matched, 101);
});

test("пустой остаток не попадает в выдачу", async () => {
  const { impl } = fakeOdata([[]]);
  const result = await searchMainWarehouse({
    token: TOKEN,
    serviceCenterId: SC,
    query: "iPhone 13",
    odataImpl: impl
  });
  assert.deepEqual(result.offers, []);
  assert.equal(result.matched, 0);
  assert.equal(result.error, "");
});

test("без токена, СЦ или короткого запроса склад не дёргаем", async () => {
  const { impl, calls } = fakeOdata([]);
  for (const args of [
    { token: "", serviceCenterId: SC, query: "iPhone 13" },
    { token: TOKEN, serviceCenterId: "", query: "iPhone 13" },
    { token: TOKEN, serviceCenterId: SC, query: "iP" }
  ]) {
    const result = await searchMainWarehouse({ ...args, odataImpl: impl });
    assert.deepEqual(result.offers, []);
    assert.equal(result.matched, 0);
  }
  assert.equal(calls.length, 0);
});
