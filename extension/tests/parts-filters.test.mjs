// Тесты чистых хелперов боковых фильтров поиска запчастей CFMod.
// Запуск: node --test tests/parts-filters.test.mjs
//
// Классический скрипт грузится через vm в пустой sandbox: chrome API,
// DOM и сеть не нужны.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const HERE = dirname(fileURLToPath(import.meta.url));
const SOURCE = resolve(HERE, "../shared/parts-filters.js");
const CODE = readFileSync(SOURCE, "utf8");

function loadFilters(sandbox = {}) {
  const context = vm.createContext(sandbox);
  vm.runInContext(CODE, context, { filename: "shared/parts-filters.js" });
  return { context, api: context.__cfPartsFilters };
}

const { api } = loadFilters();

// Объекты из vm живут в другом realm: сериализуем их для strict-сравнения.
function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

const filters = {
  categoryItems: (...args) => plain(api.categoryItems(...args)),
  warehouseOptions: (...args) => plain(api.warehouseOptions(...args)),
  supplierItems: (...args) => plain(api.supplierItems(...args)),
  sectionState: (...args) => plain(api.sectionState(...args))
};

test("API: ровно пять функций в пустом sandbox", () => {
  assert.deepEqual(Object.keys(api).sort(), [
    "categoryItems",
    "sectionState",
    "supplierItems",
    "supplierLabel",
    "warehouseOptions"
  ]);
  for (const name of Object.keys(api)) assert.equal(typeof api[name], "function");
});

test("supplierLabel: приоритет полей и обрезка пробелов", () => {
  const full = {
    label: "  Ярлык  ",
    name: "Имя",
    crmfixName: "CRM",
    parser: "p",
    key: "k",
    id: "1"
  };
  assert.equal(api.supplierLabel(full), "Ярлык");
  assert.equal(api.supplierLabel({ ...full, label: "   " }), "Имя");
  assert.equal(api.supplierLabel({ ...full, label: "", name: "  " }), "CRM");
  assert.equal(api.supplierLabel({ crmfixName: "CRM", parser: "p", key: "k", id: "1" }), "CRM");
  assert.equal(api.supplierLabel({ parser: "p", key: "k", id: "1" }), "p");
  assert.equal(api.supplierLabel({ key: "k", id: "1" }), "k");
  assert.equal(api.supplierLabel({ id: 42 }), "42");
});

test("supplierLabel: пустые значения дают пустую строку", () => {
  const empty = [null, undefined, "", "   ", {}, [], { label: null, name: "" }];
  for (const value of empty) assert.equal(api.supplierLabel(value), "");
});

test("categoryItems: группировка, пропуск пустых и сортировка по частоте", () => {
  const offers = [
    { category: "Фильтры" },
    { category: "Масло" },
    { category: "Фильтры" },
    { category: "" },
    { category: "   " },
    { category: "Аксессуары" },
    { category: "Масло" },
    { category: "Фильтры" }
  ];
  assert.deepEqual(filters.categoryItems(offers, (offer) => offer.category), [
    { name: "Фильтры", count: 3 },
    { name: "Масло", count: 2 },
    { name: "Аксессуары", count: 1 }
  ]);
});

test("categoryItems: равные счётчики сортируются через localeCompare('ru')", () => {
  const simple = ["Втулка", "Болт", "Арматура"].map((name) => ({ name }));
  assert.deepEqual(filters.categoryItems(simple, (offer) => offer.name), [
    { name: "Арматура", count: 1 },
    { name: "Болт", count: 1 },
    { name: "Втулка", count: 1 }
  ]);

  // Частота важнее алфавита: «Якорь» выше «Арматуры».
  const mixed = [{ name: "Арматура" }, { name: "Якорь" }, { name: "Якорь" }];
  assert.deepEqual(filters.categoryItems(mixed, (offer) => offer.name), [
    { name: "Якорь", count: 2 },
    { name: "Арматура", count: 1 }
  ]);
});

test("categoryItems: пустые данные", () => {
  assert.deepEqual(filters.categoryItems([], () => "x"), []);
  assert.deepEqual(filters.categoryItems(null, () => "x"), []);
  assert.deepEqual(filters.categoryItems([{ category: "x" }], null), []);
  assert.deepEqual(filters.categoryItems([{ category: "x" }], () => "  "), []);
});

test("warehouseOptions: подписи и дедупликация по parser|id", () => {
  const warehouses = [
    {
      parser: "p1",
      label: " Поставщик 1 ",
      origin: "https://example.test",
      warehouses: [
        { id: 10, name: "Центральный" },
        { id: 20, name: "" },
        { id: 10, name: "Дубль" }
      ]
    },
    {
      parser: "p1",
      name: "Второй источник",
      warehouses: [{ id: 20, name: "Другой склад" }]
    },
    {
      origin: "https://no-parser.test",
      warehouses: [{ id: 30, name: "Без парсера" }]
    },
    {
      parser: "p2",
      name: "Поставщик 2",
      warehouses: [{ id: "5", name: "Северный" }]
    }
  ];

  assert.deepEqual(filters.warehouseOptions(warehouses), [
    {
      value: "p1|10",
      label: "Поставщик 1: Центральный",
      parser: "p1",
      id: "10",
      name: "Центральный"
    },
    { value: "p1|20", label: "Поставщик 1: склад", parser: "p1", id: "20", name: "" },
    {
      value: "p2|5",
      label: "Поставщик 2: Северный",
      parser: "p2",
      id: "5",
      name: "Северный"
    }
  ]);
});

test("warehouseOptions: пустые данные", () => {
  assert.deepEqual(filters.warehouseOptions([]), []);
  assert.deepEqual(filters.warehouseOptions(null), []);
  assert.deepEqual(filters.warehouseOptions([{}, { parser: "p" }, { parser: " ", warehouses: null }]), []);
});

test("supplierItems: дедуп по parser, порядок первого появления и счётчики", () => {
  const suppliers = [
    { parser: "p1", label: "Первый" },
    { parser: "p2", name: "Второй" },
    { parser: "p1", label: "Дубль" },
    { parser: "  ", label: "Пустой" },
    {},
    { parser: "p3", key: "p3" }
  ];
  const counts = { p1: 3.9, p2: "7", p3: -5 };

  assert.deepEqual(filters.supplierItems(suppliers, (parser) => counts[parser]), [
    { parser: "p1", label: "Первый", count: 3 },
    { parser: "p2", label: "Второй", count: 7 },
    { parser: "p3", label: "p3", count: 0 }
  ]);
});

test("supplierItems: безопасные счётчики и пустые данные", () => {
  const suppliers = [{ parser: "a" }, { parser: "b" }, { parser: "c" }, { parser: "d" }];
  const raw = { a: Number.NaN, b: null, c: Infinity, d: "12" };

  assert.deepEqual(filters.supplierItems(suppliers, (parser) => raw[parser]), [
    { parser: "a", label: "a", count: 0 },
    { parser: "b", label: "b", count: 0 },
    { parser: "c", label: "c", count: 0 },
    { parser: "d", label: "d", count: 12 }
  ]);
  assert.deepEqual(filters.supplierItems([], () => 1), []);
  assert.deepEqual(filters.supplierItems(null, () => 1), []);
});

test("sectionState: свёрнуты по умолчанию только категории", () => {
  assert.deepEqual(filters.sectionState("categories"), { collapsed: true });
  assert.deepEqual(filters.sectionState("suppliers"), { collapsed: false });
  assert.deepEqual(filters.sectionState("warehouses"), { collapsed: false });
  assert.deepEqual(filters.sectionState("unknown"), { collapsed: false });
  assert.deepEqual(filters.sectionState("categories", {}), { collapsed: true });
  assert.deepEqual(filters.sectionState("categories", null), { collapsed: true });
});

test("sectionState: явное логическое значение имеет приоритет", () => {
  assert.deepEqual(filters.sectionState("categories", { categories: false }), { collapsed: false });
  assert.deepEqual(filters.sectionState("suppliers", { suppliers: true }), { collapsed: true });
  assert.deepEqual(filters.sectionState("warehouses", { warehouses: true }), { collapsed: true });
  assert.deepEqual(filters.sectionState("unknown", { unknown: true }), { collapsed: true });
  assert.deepEqual(filters.sectionState("unknown", { unknown: false }), { collapsed: false });
  assert.deepEqual(filters.sectionState("categories", { categories: undefined }), { collapsed: true });
});

test("скрипт публикует API в window и безопасен при повторном запуске", () => {
  const sandbox = { window: {} };
  const context = vm.createContext(sandbox);
  const filename = "shared/parts-filters.js";

  vm.runInContext(CODE, context, { filename });
  const published = sandbox.window.__cfPartsFilters;
  assert.ok(published);
  assert.equal(typeof published.supplierLabel, "function");

  vm.runInContext(CODE, context, { filename });
  assert.equal(sandbox.window.__cfPartsFilters, published, "API не пересоздаётся");
  assert.equal(published.supplierLabel({ name: "Имя" }), "Имя");
});
