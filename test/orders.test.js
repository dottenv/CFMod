import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { config as baseConfig } from "../src/config.js";
import { ORDERS_INDEX_MAX } from "../src/schemas.js";
import { createLocalServer } from "../src/server.js";
import { httpRequest, tempDir } from "./helpers.js";

async function setup(t) {
  const dir = await tempDir(t);
  const server = await createLocalServer({
    config: {
      ...baseConfig,
      host: "127.0.0.1",
      port: 0,
      dataFile: path.join(dir, "state.json"),
      extensionApiToken: "",
      mainPollEnabled: false,
      outboxEnabled: false
    }
  });
  await server.start();
  t.after(() => server.stop());
  await server.store.update((draft) => {
    draft.extToken = "orders-token";
  });
  return { server, base: `http://127.0.0.1:${server.server.address().port}` };
}

function post(body) {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  };
}

const sampleOrders = [
  {
    id: "o-1",
    num: "12-345",
    model: "Apple iPhone 15 Pro",
    status: "В работе",
    statusChangedAt: "2026-01-01T00:00:00.000Z",
    лишнее: "не попадёт в индекс"
  },
  { id: "o-2", num: "00123", model: "Samsung Galaxy S24", status: "Готов" },
  { id: "o-3", num: "99", model: "Apple iPhone 13", status: "Новый" }
];

test("orders: индекс уникализуется по id, сохраняется и отдаётся без лишних полей", async (t) => {
  const { server, base } = await setup(t);
  const response = await fetch(`${base}/api/orders/index`, post({
    orders: [...sampleOrders, { ...sampleOrders[0], status: "Готов" }]
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, count: 3 });

  const state = await server.store.read();
  assert.equal(state.cache.orders.length, 3);
  assert.deepEqual(state.cache.orders[0], {
    id: "o-1",
    num: "12-345",
    model: "Apple iPhone 15 Pro",
    status: "В работе",
    statusChangedAt: "2026-01-01T00:00:00.000Z"
  });

  const listed = await (await fetch(`${base}/api/orders`)).json();
  assert.equal(listed.ok, true);
  assert.equal(listed.orders.length, 3);
  assert.equal(listed.orders[0].лишнее, undefined);
});

test("orders: поиск по номеру, модели, статусу и опечаткам", async (t) => {
  const { base } = await setup(t);
  await fetch(`${base}/api/orders/index`, post({ orders: sampleOrders }));

  async function search(q, extra = "") {
    const response = await fetch(`${base}/api/orders?q=${encodeURIComponent(q)}${extra}`);
    assert.equal(response.status, 200);
    return (await response.json()).orders.map((order) => order.id);
  }

  assert.ok((await search("123")).includes("o-1"));
  assert.ok((await search("12 345")).includes("o-1"));
  assert.ok((await search("00123")).includes("o-2"));

  await fetch(`${base}/api/orders/index`, post({
    orders: [...sampleOrders, { id: "o-4", num: "1818", model: "Samsung Galaxy A53", status: "Новый" }]
  }));
  assert.ok((await search("01818")).includes("o-4"), "ведущий ноль в запросе не теряет заказ");
  assert.ok((await search("galaxy a53")).includes("o-4"));
  assert.deepEqual(await search("iphone"), ["o-1", "o-3"]);
  assert.ok((await search("ipone")).includes("o-1"), "опечатка в модели");
  assert.deepEqual(await search("готов"), ["o-2"]);
  assert.deepEqual(await search("в работе"), ["o-1"]);
  assert.deepEqual(await search("совсем другое"), []);
  assert.equal((await search("iphone", "&limit=1")).length, 1);
});

test("orders: пустая дата смены статуса не ломает весь индекс", async (t) => {
  const { server, base } = await setup(t);
  const response = await fetch(`${base}/api/orders/index`, post({
    orders: [
      { id: "o-empty", num: "77", model: "Pixel 8", status: "Новый", statusChangedAt: "" },
      { id: "o-null", num: "78", model: "Pixel 9", status: "Новый", statusChangedAt: null },
      { id: "o-ok", num: "79", model: "Pixel 10", status: "Готов", statusChangedAt: "2026-01-01T00:00:00.000Z" }
    ]
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, count: 3 });
  const state = await server.store.read();
  assert.equal(state.cache.orders.length, 3);
  assert.equal(state.cache.orders.find((order) => order.id === "o-empty").statusChangedAt, null);
  assert.equal(state.cache.orders.find((order) => order.id === "o-null").statusChangedAt, null);
  const found = await (await fetch(`${base}/api/orders?q=77`)).json();
  assert.deepEqual(found.orders.map((order) => order.id), ["o-empty"]);
});

test("orders: валидация индекса не портит сохранённые данные", async (t) => {
  const { server, base } = await setup(t);
  await fetch(`${base}/api/orders/index`, post({ orders: sampleOrders }));

  const invalid = [
    { orders: [{ num: "1", model: "X", status: "Новый" }] },
    { orders: [{ id: "x", num: "1", model: "X", status: "Новый", statusChangedAt: "не дата" }] },
    { orders: Array.from({ length: ORDERS_INDEX_MAX + 1 }, (_, i) => ({ id: `x-${i}`, num: "1", model: "X", status: "Новый" })) },
    { orders: "не массив" }
  ];
  for (const body of invalid) {
    const response = await fetch(`${base}/api/orders/index`, post(body));
    assert.equal(response.status, 400, JSON.stringify(body).slice(0, 60));
    assert.equal((await response.json()).ok, false);
  }
  assert.equal((await server.store.read()).cache.orders.length, 3);
});

test("orders: Bearer и cookie пускают на маршруты индекса, чужой токен — нет", async (t) => {
  const { base } = await setup(t);
  const remote = (route, init = {}) =>
    httpRequest(base, route, { host: "public.example.test", ...init });

  assert.equal((await remote("/api/orders")).status, 401);
  assert.equal((await remote("/api/orders/index", { method: "POST", body: { orders: [] } })).status, 401);
  assert.equal((await remote("/api/orders", { headers: { authorization: "Bearer wrong-token" } })).status, 401);

  const headers = { authorization: "Bearer orders-token" };
  assert.equal((await remote("/api/orders", { headers })).status, 200);
  assert.equal(
    (await remote("/api/orders/index", { method: "POST", headers, body: { orders: sampleOrders } })).status,
    200
  );
  const leaked = await remote("/api/orders", { headers: { authorization: "Bearer wrong-token" } });
  assert.equal(leaked.raw.includes("orders-token"), false);

  const started = await fetch(`${base}/api/auth/qr/start`, post({}));
  const qr = await started.json();
  await fetch(`${base}/api/auth/qr/confirm`, post({ sessionId: qr.sessionId }));
  const approved = await fetch(
    `${base}/api/auth/qr/status?sessionId=${qr.sessionId}&claimToken=${qr.claimToken}`
  );
  const cookie = approved.headers.get("set-cookie").split(";")[0];
  assert.equal((await remote("/api/orders", { headers: { cookie } })).status, 200);
});
