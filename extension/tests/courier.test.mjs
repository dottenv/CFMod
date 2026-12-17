// Курьер: задания из сверки, справочник и позиции прихода.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  courierDirectory,
  courierJobId,
  jobsFromCheckResults,
  receiptEntries
} from "../shared/courier.js";

const SC = "84aacdc2-1211-11f1-81e7-005056011ef2";

function checkState(overrides = {}) {
  return {
    results: [
      {
        key: "moba",
        label: "Моба",
        ok: true,
        serviceCenterId: SC,
        rows: [
          {
            num: "2644-0001",
            date: "05.12.2026",
            blocked: false,
            missing: [
              { name: "Дисплей iPhone 13", qty: 1, price: 5000 },
              { name: "Аккумулятор iPhone 13", qty: 2, price: 1000 }
            ]
          },
          { num: "2644-0002", blocked: true, missing: [{ name: "Закрытая", qty: 1, price: 1 }] },
          { num: "2644-0003", blocked: false, missing: [] }
        ]
      },
      { key: "bad", label: "Плохой", ok: false, rows: [{ num: "1", missing: [{ name: "X", qty: 1 }] }] },
      ...(overrides.extraResults || [])
    ]
  };
}

test("задания берутся только из недостающих позиций рабочей сверки", () => {
  const jobs = jobsFromCheckResults(checkState().results, {
    crmfixNames: { moba: "Моба" },
    at: "2026-12-05T10:00:00.000Z"
  });
  assert.equal(jobs.length, 1);
  const job = jobs[0];
  assert.equal(job.orderNum, "2644-0001");
  assert.equal(job.supplierLabel, "Моба");
  assert.equal(job.supplierName, "Моба");
  assert.equal(job.serviceCenterId, SC);
  assert.deepEqual(job.items.map((item) => [item.name, item.qty, item.price]), [
    ["Дисплей iPhone 13", 1, 5000],
    ["Аккумулятор iPhone 13", 2, 1000]
  ]);
  assert.equal(job.sourceUpdatedAt, "2026-12-05T10:00:00.000Z");
});

test("id задания стабилен при смене количества и меняется при новом составе", () => {
  const base = courierJobId({
    supplierKey: "moba", orderNum: "1",
    items: [{ name: "Дисплей" }, { name: "Аккумулятор" }]
  });
  const qty = courierJobId({
    supplierKey: "moba", orderNum: "1",
    items: [{ name: "Аккумулятор" }, { name: "Дисплей" }]
  });
  const changed = courierJobId({
    supplierKey: "moba", orderNum: "1",
    items: [{ name: "Дисплей" }]
  });
  assert.equal(base, qty);
  assert.notEqual(base, changed);
});

test("дубли заданий в одном результате не размножаются", () => {
  const job = {
    key: "moba", label: "Моба", ok: true, serviceCenterId: SC,
    rows: [
      { num: "1", missing: [{ name: "Дисплей", qty: 1 }] },
      { num: "1", missing: [{ name: "Дисплей", qty: 1 }] }
    ]
  };
  assert.equal(jobsFromCheckResults([job]).length, 1);
});

test("справочник: СЦ и сотрудники без дублей", () => {
  const directory = courierDirectory({
    serviceCenters: [
      { Id: SC, Name: "Новосибирск", Code: "2644" },
      { Id: SC, Name: "Новосибирск", Code: "2644" },
      { Id: "sc-2", Name: "Томск" }
    ],
    staff: [
      { Id: "s1", UserId: "u1", ServiceCenterId: SC, Position: "Курьер", Person: { Name: "Иван" } },
      { Id: "s2", UserId: "u1", ServiceCenterId: SC, Position: "Менеджер", Person: { Name: "Иван" } },
      { Id: "s3", UserId: "u2", ServiceCenterId: "sc-2", Person: { Name: "Пётр" } }
    ]
  });
  assert.equal(directory.serviceCenters.length, 2);
  assert.equal(directory.employees.length, 2);
  assert.deepEqual(directory.employees[0], {
    id: "u1", name: "Иван", serviceCenterId: SC, position: "Курьер"
  });
});

test("справочник: «Брак»-центры и их сотрудники отбрасываются", () => {
  const directory = courierDirectory({
    serviceCenters: [
      { Id: SC, Name: "6673 - Новосибирск", Code: "6673" },
      { Id: "brak", Name: "6673 - Новосибирск (ИП Ковацкий, ТЦ Континент, брак)", Code: "6673" }
    ],
    staff: [
      { Id: "s1", UserId: "u1", ServiceCenterId: SC, Person: { Name: "Иван" } },
      { Id: "s2", UserId: "u2", ServiceCenterId: "brak", Person: { Name: "Пётр" } }
    ]
  });
  assert.deepEqual(directory.serviceCenters.map((c) => c.id), [SC]);
  assert.deepEqual(directory.employees.map((e) => e.id), ["u1"]);
});

test("позиции прихода разворачиваются по количеству", () => {
  const entries = receiptEntries([
    { name: "Дисплей", qty: 2, price: 5000 },
    { name: "Аккумулятор", qty: 1, price: 1000 },
    { name: "", qty: 5, price: 1 }
  ]);
  assert.deepEqual(entries, [
    { name: "Дисплей", price: 5000 },
    { name: "Дисплей", price: 5000 },
    { name: "Аккумулятор", price: 1000 }
  ]);
});

test("background курьера связан со складом CrmFix", () => {
  const source = readFileSync(new URL("../background/courier.js", import.meta.url), "utf8");
  for (const needle of [
    "syncCourierDirectory",
    "pushCourierJobs",
    "processCourierCommands",
    "receiveCourierJob",
    "createInvoice(",
    "/api/courier/directory",
    "/api/courier/jobs",
    "/api/courier/commands"
  ]) {
    assert.ok(source.includes(needle), `courier.js не содержит ${needle}`);
  }
  const index = readFileSync(new URL("../background/index.js", import.meta.url), "utf8");
  assert.match(index, /COURIER_ALARM/);
  assert.match(index, /processCourierCommands\(\)/);
});
