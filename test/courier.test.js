import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { createCourier } from "../src/courier.js";
import { createStore } from "../src/storage.js";
import { tempDir } from "./helpers.js";

const SC = "84aacdc2-1211-11f1-81e7-005056011ef2";

async function setup(t) {
  const dir = await tempDir(t);
  const store = await createStore({ file: path.join(dir, "state.json") });
  let clock = Date.parse("2026-12-05T10:00:00.000Z");
  const now = () => clock;
  const courier = createCourier({ store, now });
  return { store, courier, tick: (ms) => { clock += ms; } };
}

function job(overrides = {}) {
  return {
    id: "courier-1",
    orderNum: "2644-0001",
    orderDate: "05.12.2026",
    supplierKey: "moba",
    supplierLabel: "Моба",
    supplierName: "Моба",
    serviceCenterId: SC,
    serviceCenterName: "Новосибирск",
    items: [
      { id: "item-1", name: "Дисплей iPhone 13", qty: 1, price: 5000 },
      { id: "item-2", name: "Аккумулятор iPhone 13", qty: 2, price: 1000 }
    ],
    ...overrides
  };
}

test("справочник СЦ и сотрудников сохраняется и читается", async (t) => {
  const { courier } = await setup(t);
  const saved = await courier.saveDirectory({
    serviceCenters: [{ id: SC, name: "Новосибирск", code: "2644" }],
    employees: [{ id: "u1", name: "Курьер Курьеров", serviceCenterId: SC, position: "Курьер" }]
  });
  assert.equal(saved.serviceCenters.length, 1);
  assert.equal(saved.employees[0].position, "Курьер");
  const read = await courier.readDirectory();
  assert.equal(read.updatedAt, saved.updatedAt);
});

test("СЦ со словом «Брак» и его сотрудники не отдаются вообще", async (t) => {
  const { store, courier } = await setup(t);
  const saved = await courier.saveDirectory({
    serviceCenters: [
      { id: SC, name: "6673 - Новосибирск", code: "6673" },
      { id: "brak-1", name: "6673 - Новосибирск (ИП Ковацкий, ТЦ Континент, брак)", code: "6673" }
    ],
    employees: [
      { id: "u1", name: "Мастер", serviceCenterId: SC },
      { id: "u2", name: "Приёмщик брака", serviceCenterId: "brak-1" }
    ]
  });
  assert.deepEqual(saved.serviceCenters.map((c) => c.id), [SC]);
  assert.deepEqual(saved.employees.map((e) => e.id), ["u1"]);

  // Старый справочник в state.json тоже не должен всплывать в списках.
  await store.update((draft) => {
    draft.courier.directory = {
      updatedAt: "2026-01-01T00:00:00.000Z",
      serviceCenters: [
        { id: SC, name: "6673 - Новосибирск", code: "6673" },
        { id: "brak-2", name: "Новосибирск — БРАК", code: "6673" }
      ],
      employees: [
        { id: "u1", name: "Мастер", serviceCenterId: SC },
        { id: "u3", name: "Кладовщик брака", serviceCenterId: "brak-2" }
      ]
    };
  });
  const read = await courier.readDirectory();
  assert.deepEqual(read.serviceCenters.map((c) => c.id), [SC]);
  assert.deepEqual(read.employees.map((e) => e.id), ["u1"]);
});

test("задания создаются, а статус курьера не перезаписывается расширением", async (t) => {
  const { courier } = await setup(t);
  assert.equal((await courier.upsertJobs([job()])).saved, 1);
  let list = await courier.listJobs();
  assert.equal(list.jobs[0].status, "new");
  assert.equal(list.jobs[0].items.length, 2);

  await courier.setJobStatus("courier-1", { status: "picked_up", courierName: "Курьер" });
  // Расширение присылает обновлённые позиции, но задание уже в работе.
  await courier.upsertJobs([job({ items: [{ id: "item-9", name: "Новое", qty: 5, price: 1 }] })]);
  list = await courier.listJobs();
  assert.equal(list.jobs[0].status, "picked_up");
  assert.deepEqual(list.jobs[0].items.map((item) => item.id), ["item-1", "item-2"]);
});

test("отгрузил создаёт команду, результат прихода закрывает задание", async (t) => {
  const { courier } = await setup(t);
  await courier.upsertJobs([job()]);
  await courier.setJobStatus("courier-1", { status: "picked_up" });
  const delivered = await courier.setJobStatus("courier-1", { status: "delivered" });
  assert.equal(delivered.job.status, "delivering");

  const taken = await courier.listCommands({ take: true });
  assert.equal(taken.commands.length, 1);
  assert.equal(taken.commands[0].type, "deliver");
  assert.equal(taken.commands[0].items.length, 2);
  // Повторно та же команда не выдаётся, пока не истечёт TTL.
  assert.equal((await courier.listCommands({ take: true })).commands.length, 0);

  await courier.commandResult(taken.commands[0].id, { ok: true, invoiceId: "inv-1" });
  const list = await courier.listJobs();
  assert.equal(list.jobs[0].status, "delivered");
  assert.equal(list.jobs[0].result.invoiceId, "inv-1");
});

test("зависшая команда выдаётся снова через 5 минут", async (t) => {
  const { courier, tick } = await setup(t);
  await courier.upsertJobs([job()]);
  await courier.setJobStatus("courier-1", { status: "delivered" });
  assert.equal((await courier.listCommands({ take: true })).commands.length, 1);
  tick(5 * 60 * 1000 + 1);
  assert.equal((await courier.listCommands({ take: true })).commands.length, 1);
});

test("ошибка прихода переводит задание в failed, retry возвращает в работу", async (t) => {
  const { courier } = await setup(t);
  await courier.upsertJobs([job()]);
  await courier.setJobStatus("courier-1", { status: "picked_up" });
  await courier.setJobStatus("courier-1", { status: "delivered" });
  const command = (await courier.listCommands({ take: true })).commands[0];
  await courier.commandResult(command.id, { ok: false, error: "Нет номенклатуры" });
  assert.equal((await courier.listJobs()).jobs[0].status, "failed");
  await courier.setJobStatus("courier-1", { status: "retry" });
  assert.equal((await courier.listJobs()).jobs[0].status, "picked_up");
});

test("корректировка удаляет позиции, пустое задание отменяется", async (t) => {
  const { courier } = await setup(t);
  await courier.upsertJobs([job()]);
  await courier.setJobStatus("courier-1", { status: "correction", removedItemIds: ["item-1"] });
  assert.deepEqual((await courier.listJobs()).jobs[0].items.map((item) => item.id), ["item-2"]);
  await courier.setJobStatus("courier-1", { status: "correction", removedItemIds: ["item-2"] });
  assert.equal((await courier.listJobs()).jobs[0].status, "cancelled");
});

test("отмена отзывает ещё не выполненную команду", async (t) => {
  const { courier } = await setup(t);
  await courier.upsertJobs([job()]);
  await courier.setJobStatus("courier-1", { status: "delivered" });
  await courier.setJobStatus("courier-1", { status: "cancelled" });
  assert.equal((await courier.listCommands({ take: true })).commands.length, 0);
});
