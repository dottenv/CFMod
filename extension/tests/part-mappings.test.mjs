// Тесты слоя данных для правил незнакомой номенклатуры.
// Запуск: node --test tests/part-mappings.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { normalizePartMappings, mappingFor } from "../shared/mappings.js";

const background = readFileSync(new URL("../background/reconcile.js", import.meta.url), "utf8");

test("whitelist сохраняет deviceModel, deviceModelId и очищает works", () => {
  const normalized = normalizePartMappings({
    "какой-то ключ": {
      name: "  Колодки  тормозные ",
      folderId: "folder-1",
      folderName: " Тормоза ",
      typeId: "type-1",
      deviceModel: "  Приора  ",
      deviceModelId: " model-1 ",
      works: [
        { Id: "work-1", Name: " Замена колодок " },
        null,
        "мусор",
        { id: "work-1", name: "замена колодок" },
        { id: "WORK-2", name: "Диагностика" },
        { id: "", name: "диагностика" },
        {},
        { id: "work-3", name: "" }
      ],
      extraField: "не должно попасть в правило",
      updatedAt: "2026-01-01T00:00:00.000Z"
    }
  });

  const rule = normalized["колодки тормозные"];
  assert.ok(rule, "правило должно быть сохранено под нормализованным ключом");
  assert.deepEqual(Object.keys(rule).sort(), [
    "deviceModel", "deviceModelId", "folderId", "folderName", "name", "typeId", "updatedAt", "works"
  ]);
  assert.equal(rule.name, "Колодки  тормозные");
  assert.equal(rule.folderId, "folder-1");
  assert.equal(rule.folderName, "Тормоза");
  assert.equal(rule.typeId, "type-1");
  assert.equal(rule.deviceModel, "Приора");
  assert.equal(rule.deviceModelId, "model-1");
  assert.deepEqual(rule.works, [
    { id: "WORK-2", name: "Диагностика" },
    { id: "work-1", name: "Замена колодок" },
    { id: "work-3", name: "work-3" }
  ]);
  assert.equal(rule.updatedAt, "2026-01-01T00:00:00.000Z");
  assert.ok(!("extraField" in rule), "лишние поля не попадают в whitelist");
});

test("старые записи без новых полей остаются валидными", () => {
  const old = { updatedAt: "2025-01-01T00:00:00.000Z" };
  const normalized = normalizePartMappings({
    " Старый  Фильтр ": { name: "Старый фильтр", folderId: "", folderName: "", typeId: "type-old", ...old },
    "без typeId": { name: "Без типа", deviceModel: "Модель" },
    "не объект": "мусор"
  });

  assert.deepEqual(normalized, {
    "старый фильтр": {
      name: "Старый фильтр",
      folderId: "",
      folderName: "",
      typeId: "type-old",
      deviceModel: "",
      deviceModelId: "",
      works: [],
      updatedAt: "2025-01-01T00:00:00.000Z"
    }
  });
});

test("ключ правила устойчив к ё, регистру и пробелам", () => {
  const normalized = normalizePartMappings({
    kube: { name: "Щётка  стеклоочистителя", typeId: "type-2", deviceModel: "Модель Ё" }
  });

  assert.ok(normalized["щетка стеклоочистителя"], "ключ должен нормализовать ё и пробелы");
  for (const вариант of [
    "Щётка стеклоочистителя",
    "щетка   стеклоочистителя",
    "ЩЕТКА СТЕКЛООЧИСТИТЕЛЯ",
    "  щётка стеклоочистителя  "
  ]) {
    const rule = mappingFor({ partMappings: normalized }, вариант);
    assert.ok(rule, `правило должно находиться для «${вариант}»`);
    assert.equal(rule.deviceModel, "Модель Ё");
  }
  assert.equal(mappingFor({ partMappings: normalized }, "другая деталь"), null);
});

test("mappingFor возвращает deviceModel и works, в том числе для старых записей", () => {
  const settings = {
    partMappings: {
      "насос": {
        name: "Насос",
        typeId: "type-3",
        deviceModel: "  Модель X  ",
        deviceModelId: " id-3 ",
        works: [{ id: "work-9", name: " Ремонт насоса " }, { id: "work-9", name: "ремонт насоса" }]
      },
      "старый": { name: "Старый", typeId: "type-4", folderId: "" }
    }
  };

  const fresh = mappingFor(settings, "НАСОС");
  assert.equal(fresh.deviceModel, "Модель X");
  assert.equal(fresh.deviceModelId, "id-3");
  assert.deepEqual(fresh.works, [{ id: "work-9", name: "Ремонт насоса" }]);

  const old = mappingFor(settings, "старый");
  assert.equal(old.deviceModel, "");
  assert.equal(old.deviceModelId, "");
  assert.deepEqual(old.works, []);
});

test("PART_OPTIONS дополнительно возвращает models и works", () => {
  const start = background.indexOf("async function getPartOptions");
  assert.ok(start >= 0, "в background.js нет getPartOptions");
  const end = background.indexOf("\n}", start);
  assert.ok(end > start, "не найден конец getPartOptions");
  const body = background.slice(start, end);
  assert.match(body, /\bmodels\b/);
  assert.match(body, /\bworks\b/);
  assert.match(background, /\/odata\/models/);
  assert.match(background, /\/api\/services\/search/);
});

test("createPart подставляет deviceModel в поле Model", () => {
  const start = background.indexOf("async function createPart");
  assert.ok(start >= 0, "в background.js нет createPart");
  const end = background.indexOf("\n}", start);
  assert.ok(end > start, "не найден конец createPart");
  const body = background.slice(start, end);
  assert.match(body, /Model:\s*mapping\.deviceModel\s*\|\|\s*""/);
  assert.ok(!/Model:\s*""\s*,/.test(body), "пустая модель больше не жёстко задана");
});
