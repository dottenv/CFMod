// Офлайн-тесты динамического реестра поставщиков.
// Запуск: node --test tests/supplier-catalog.test.mjs
//
// Модуль чистый: chrome API, сеть и реальные парсеры не нужны.
// 'internal-mp' здесь — тестовый пример внутреннего маркетплейса.

import test from "node:test";
import assert from "node:assert/strict";

import { isValidSupplierCatalogCache } from "../background/suppliers.js";
import {
  normalizeSupplier,
  mergeSuppliers,
  filterSuppliers,
  setSupplierEnabled,
  supplierKey,
  supplierIdentityKeys,
  isSupplierEnabled,
  enabledSupplierKeys,
  fromCrmFix,
  fromParsers
} from "../shared/supplier-catalog.js";
import { listParsers } from "../modules/suppliers/index.js";

const internalInfo = {
  key: "internal-mp",
  label: "Внутренний маркетплейс",
  crmfixName: "Внутренний маркетплейс",
  origin: "https://market.test",
  internal: true,
  marketplace: true
};

function pick(supplier, fields) {
  return fields.reduce((acc, field) => {
    acc[field] = supplier[field];
    return acc;
  }, {});
}

test("normalizeSupplier: стабильная форма и разумные значения по умолчанию", () => {
  assert.deepEqual(normalizeSupplier({ Id: "7", Name: "Ёж", source: "crmfix" }), {
    id: "7",
    key: "7",
    name: "Ёж",
    label: "Ёж",
    crmfixName: "Ёж",
    origin: "",
    parser: "",
    marketplace: false,
    internal: false,
    enabled: true,
    source: "crmfix",
    discoveredAt: ""
  });

  const fromParserLike = normalizeSupplier({ key: "any", label: "Источник" });
  assert.equal(fromParserLike.parser, "any");
  assert.equal(fromParserLike.source, "parser");
  assert.equal(normalizeSupplier({ enabled: false, name: "X" }).enabled, false);
  assert.equal(normalizeSupplier(null).name, "");
});

test("адаптеры: CrmFix OData и сводка парсеров", () => {
  assert.deepEqual(fromCrmFix([{ Id: "1", Name: "Поставщик" }]), [
    { id: "1", name: "Поставщик", crmfixName: "Поставщик", source: "crmfix", enabled: true }
  ]);
  assert.deepEqual(fromParsers([internalInfo]), [
    {
      key: "internal-mp",
      parser: "internal-mp",
      name: "Внутренний маркетплейс",
      label: "Внутренний маркетплейс",
      crmfixName: "Внутренний маркетплейс",
      origin: "https://market.test",
      internal: true,
      marketplace: true,
      source: "parser",
      enabled: true
    }
  ]);
  assert.deepEqual(fromCrmFix(null), []);
  assert.deepEqual(fromParsers([{}, null]), []);
});

test("mergeSuppliers: CRM-строка не попадает в реестр, парсер остаётся источником", () => {
  const crmfix = normalizeSupplier({
    id: "1",
    name: "Имя",
    source: "crmfix"
  });
  const local = normalizeSupplier({
    key: "local",
    name: "Имя",
    origin: "https://y",
    source: "local",
    enabled: false
  });
  const parser = normalizeSupplier({
    key: "p",
    name: "Имя",
    origin: "https://x",
    source: "parser",
    internal: true,
    marketplace: true
  });

  const merged = mergeSuppliers([crmfix], [local], [parser]);
  assert.equal(merged.length, 2, "строка справочника не создаёт карточку реестра");
  assert.equal(merged.some((item) => item.source === "crmfix"), false);
  assert.equal(merged.some((item) => item.key === "crm"), false);

  const found = merged.find((item) => item.key === "p");
  assert.equal(found.source, "parser");
  assert.equal(found.internal, true);
  assert.equal(found.marketplace, true);
  assert.equal(
    merged.find((item) => item.key === "local").enabled,
    false,
    "отключение не оживает при обновлении каталога"
  );
});

test("mergeSuppliers: дедуп по normName(name)+origin, ё приравнена к е", () => {
  const a = normalizeSupplier({ name: "Ёлка", origin: "https://elka.ru/", source: "local" });
  const b = normalizeSupplier({ name: "Елка", origin: "https://elka.ru", key: "elka" });
  const merged = mergeSuppliers([a], [b]);

  assert.equal(merged.length, 1);
  assert.equal(merged[0].source, "parser");
  assert.equal(merged[0].key, "elka");
});

test("mergeSuppliers: разные origin и разные id не склеиваются", () => {
  const left = normalizeSupplier({ key: "a", name: "Одинак", origin: "https://a.ru" });
  const right = normalizeSupplier({ key: "b", name: "Одинак", origin: "https://b.ru" });
  assert.equal(mergeSuppliers([left, right]).length, 2);

  const first = normalizeSupplier({ id: "1", name: "Одинак", origin: "https://a.ru", source: "parser" });
  const second = normalizeSupplier({ id: "2", name: "Одинак", origin: "https://a.ru", source: "parser" });
  assert.equal(mergeSuppliers([first, second]).length, 2);
});

test("записи CRM-справочника не создают карточки, парсер маркетплейса остаётся", () => {
  const crmfix = fromCrmFix([
    { Id: "1", Name: "Поставщик" },
    { Id: "2", Name: "Внутренний маркетплейс" }
  ]);
  const parsers = fromParsers([internalInfo]);
  const merged = mergeSuppliers(crmfix, parsers);
  const internal = merged.find((item) => item.key === "internal-mp");

  assert.equal(merged.length, 1, "в реестре только реальный парсер");
  assert.ok(internal, "парсер внутреннего маркетплейса должен остаться отдельной записью");
  assert.equal(
    crmfix.every((item) => !item.parser && !item.key),
    true,
    "CRM-строки не несут ключа парсера — это значения поля связки"
  );
  assert.deepEqual(
    pick(internal, ["key", "name", "marketplace", "internal", "source"]),
    {
      key: "internal-mp",
      name: "Внутренний маркетплейс",
      marketplace: true,
      internal: true,
      source: "parser"
    }
  );
  assert.equal(
    filterSuppliers(merged, { query: "внутренний" }).some((item) => item.key === "internal-mp"),
    true
  );
});

test("filterSuppliers: скрытие выключенных и внутренних, поиск по полям", () => {
  const disabled = normalizeSupplier({ key: "off", name: "Выключен", enabled: false });
  const internal = normalizeSupplier({ key: "int", name: "Внутренний", internal: true });
  const list = [...fromParsers([internalInfo]), disabled, internal];

  const visible = filterSuppliers(list);
  assert.equal(
    visible.some((item) => item.key === "internal-mp"),
    true,
    "внутренние видны по умолчанию"
  );
  assert.equal(visible.some((item) => item.key === "int"), true);
  assert.equal(visible.some((item) => item.key === "off"), false);
  assert.equal(filterSuppliers(list, { includeDisabled: true }).some((item) => item.key === "off"), true);
  assert.equal(
    filterSuppliers(list, { includeInternal: false }).some((item) => item.key === "internal-mp"),
    false
  );
  assert.equal(filterSuppliers(list, { includeInternal: false }).some((item) => item.key === "int"), false);

  assert.equal(filterSuppliers(list, { query: "маркетплейс" }).length, 1);
  assert.equal(filterSuppliers(list, { query: "https://MARKET.test" }).length, 1);
});

test("filterSuppliers: ищем по name/label/crmfixName/origin/parser", () => {
  const row = normalizeSupplier({
    key: "p1",
    name: "Имя",
    label: "Ярлык",
    crmfixName: "CRM Имя",
    origin: "https://site.ru"
  });
  assert.equal(filterSuppliers([row], { query: "ярлык" }).length, 1);
  assert.equal(filterSuppliers([row], { query: "crm имя" }).length, 1);
  assert.equal(filterSuppliers([row], { query: "site.ru" }).length, 1);
  assert.equal(filterSuppliers([row], { query: "p1" }).length, 1);
  assert.equal(filterSuppliers([row], { query: "нет" }).length, 0);
});

test("filterSuppliers: поиск регистронезависим и ё → е", () => {
  const list = [normalizeSupplier({ key: "elka", name: "Ёлка", crmfixName: "Елочка" })];
  assert.equal(filterSuppliers(list, { query: "елка" }).length, 1);
  assert.equal(filterSuppliers(list, { query: "ЁЛКА" }).length, 1);
  assert.equal(filterSuppliers(list, { query: "елочка" }).length, 1);
  assert.equal(filterSuppliers(list, { query: "ёлочка" }).length, 1);
});

test("supplierKey: id → parser/key → normName|origin", () => {
  assert.equal(supplierKey({ id: "42", key: "k", parser: "p", name: "Имя" }), "42");
  assert.equal(supplierKey({ key: "internal-mp" }), "internal-mp");
  assert.equal(supplierKey({ parser: "p", key: "k" }), "p");
  assert.equal(supplierKey({ name: "Ёж", origin: "https://X.ru/" }), "еж|https://x.ru");
});

test("supplierIdentityKeys: все признаки для сопоставления со старыми связками", () => {
  const keys = supplierIdentityKeys({
    id: "42",
    key: "moba",
    parser: "moba",
    name: "Ёлка",
    crmfixName: "Елочка",
    origin: "https://elka.ru/"
  });
  assert.deepEqual(keys.slice(0, 4), ["42", "moba", "Ёлка", "Елочка"]);
  assert.ok(keys.includes("елка"), "если name не совпал напрямую, помогает ё → е");
  assert.ok(keys.includes("https://elka.ru/"));
  assert.ok(keys.includes("https://elka.ru"), "origin без завершающего слеша");
  assert.deepEqual(supplierIdentityKeys(null), []);
});

test("isSupplierEnabled: явный false в флагах выигрывает всегда", () => {
  const supplier = { id: "42", key: "moba", parser: "moba", origin: "https://moba.test" };
  const links = [{ id: "42", parser: "moba", enabled: true }];
  assert.equal(isSupplierEnabled(supplier, { "42": false }, links), false);
  assert.equal(isSupplierEnabled(supplier, { "42": true }, links), true);
  assert.equal(isSupplierEnabled(supplier, { "42": false }), false);
});

test("isSupplierEnabled: при заданных связках нужен совпадающий enabled !== false", () => {
  const supplier = { id: "42", key: "moba", parser: "moba", origin: "https://moba.test" };
  assert.equal(isSupplierEnabled(supplier, {}, undefined), true, "без links смотрим только флаги");
  assert.equal(isSupplierEnabled(supplier, {}, []), false, "связки заданы, но пусты");
  assert.equal(isSupplierEnabled(supplier, {}, [{ id: "42", enabled: false }]), false);
  assert.equal(isSupplierEnabled(supplier, {}, [{ parser: "moba", enabled: true }]), true);
  assert.equal(
    isSupplierEnabled(supplier, {}, [{ name: "Моба", origin: "https://moba.test", enabled: true }]),
    true,
    "старая связка без id/parser узнаётся по названию и origin"
  );
});

test("enabledSupplierKeys: Set канонических ключей только включённых", () => {
  const suppliers = [
    { id: "1", key: "on", parser: "on" },
    { id: "2", key: "off", parser: "off" },
    { id: "3", key: "no-link", parser: "no-link" }
  ];
  const links = [
    { id: "1", parser: "on", enabled: true },
    { id: "2", parser: "off", enabled: true },
    { id: "3", parser: "no-link", enabled: false }
  ];
  const keys = enabledSupplierKeys({ "2": false }, suppliers, links);
  assert.ok(keys instanceof Set);
  assert.deepEqual([...keys], ["1"]);
});

test("setSupplierEnabled: новый массив, меняется только enabled", () => {
  const parsers = fromParsers([internalInfo, { key: "other", label: "Другой" }]);
  const updated = setSupplierEnabled(parsers, "internal-mp", false);

  assert.notEqual(updated, parsers);
  assert.equal(updated[0].enabled, false);
  assert.equal(updated[1].enabled, true);
  assert.equal(parsers[0].enabled, true, "исходный массив не меняется");
  assert.deepEqual(updated[0], { ...parsers[0], enabled: false });

  const crmfix = fromCrmFix([{ Id: "7", Name: "X" }]);
  assert.equal(setSupplierEnabled(crmfix, "7", false)[0].enabled, false);
  assert.deepEqual(setSupplierEnabled(parsers, "неизвестный", false), parsers);
  assert.equal(setSupplierEnabled([{ key: "x", name: "X", extra: "сохрани" }], "x", false)[0].extra, "сохрани");
});


test("isValidSupplierCatalogCache: кэш без version или с version:1 отвергается", () => {
  const suppliers = fromParsers(listParsers());
  assert.equal(isValidSupplierCatalogCache({ at: Date.now(), suppliers }), false);
  assert.equal(isValidSupplierCatalogCache({ at: Date.now(), version: 1, suppliers }), false);
});

test("isValidSupplierCatalogCache: version:2 с CRM-строкой или без parser/key отвергается", () => {
  const crmRow = { id: "7", key: "crm-7", parser: "crm-7", name: "Bridge", source: "crmfix" };
  assert.equal(isValidSupplierCatalogCache({ version: 2, suppliers: [crmRow] }), false);

  const real = fromParsers(listParsers())[0];
  assert.equal(isValidSupplierCatalogCache({ version: 2, suppliers: [{ ...real, parser: "" }] }), false);
  assert.equal(isValidSupplierCatalogCache({ version: 2, suppliers: [{ ...real, key: "" }] }), false);
});

test("isValidSupplierCatalogCache: version:2 с пятью реальными парсерами принимается", () => {
  const parsers = listParsers();
  assert.equal(parsers.length, 5);
  const suppliers = fromParsers(parsers);
  assert.equal(isValidSupplierCatalogCache({ at: Date.now(), version: 2, suppliers }), true);
});
