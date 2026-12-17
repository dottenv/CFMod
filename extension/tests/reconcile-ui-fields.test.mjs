// Проверки расширения модалки «незнакомых номенклатур»: новые колонки,
// перенос полей в draftFor() и сохранение в saveMappings().
// Реальные запросы/DOM не используются: нужные функции выполняются в vm.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const SOURCE_FILE = resolve(ROOT, "content/reconcile-ui.js");
const source = readFileSync(SOURCE_FILE, "utf8");

function extractFunction(name, src = source) {
  const re = new RegExp(
    "(?:async\\s+)?function\\s+" + name + "\\s*\\([^)]*\\)\\s*\\{[\\s\\S]*?\\n  \\}"
  );
  const match = re.exec(src);
  assert.ok(match, `функция ${name} не найдена`);
  return match[0];
}

function extractFunctionBody(name, src = source) {
  const full = extractFunction(name, src);
  return full.slice(full.indexOf("{") + 1, full.lastIndexOf("}"));
}

function extractBlock(startRe, endRe, src = source) {
  const start = startRe.exec(src);
  assert.ok(start, "начало блока не найдено");
  const rest = src.slice(start.index);
  const end = endRe.exec(rest);
  assert.ok(end, "конец блока не найден");
  return rest.slice(0, end.index + end[0].length);
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function addCleanFunctions(context) {
  for (const name of ["norm", "workKey", "sameWork", "normalizeWorks"]) {
    vm.runInContext(extractFunction(name), context, { filename: SOURCE_FILE });
  }
}

function draftContext(saved) {
  const sandbox = {
    CHOOSE: "__choose__",
    state: {
      drafts: {},
      settings: { partMappings: { "ключ-1": saved } },
      models: [],
      works: []
    },
    savedMappingKey: (key) => sandbox.state.settings.partMappings[key] || null
  };
  const context = vm.createContext(sandbox);
  addCleanFunctions(context);
  vm.runInContext(extractFunction("draftFor"), context, { filename: SOURCE_FILE });
  return context;
}

function saveContext() {
  const sent = [];
  const sandbox = {
    CHOOSE: "__choose__",
    state: {
      settings: {
        partMappings: {
          "другая": { name: "Другая", folderId: "f0", folderName: "Другая группа", typeId: "t0" },
          "ключ-1": { name: "Штука", folderId: "f1", folderName: "Группа 1", typeId: "t1" }
        }
      },
      drafts: {},
      check: { results: [] }
    },
    parts: () => [{ key: "ключ-1", name: "Штука" }],
    showUnknownStatus: () => {},
    renderUnknown: () => {},
    renderCheck: () => {},
    els: { uSave: { disabled: false } },
    send: async (message) => {
      sent.push(message);
      return { ok: true, settings: { partMappings: message.settings.partMappings } };
    }
  };
  const context = vm.createContext(sandbox);
  addCleanFunctions(context);
  vm.runInContext(extractFunction("draftFor"), context, { filename: SOURCE_FILE });
  vm.runInContext(extractFunction("saveMappings"), context, { filename: SOURCE_FILE });
  vm.runInContext(
    'state.drafts["ключ-1"] = { folderId: "f2", folderName: "Группа 2", typeId: "t2", ' +
      'deviceModel: "Модель B", deviceModelId: "m-2", ' +
      'works: [{ id: "w-2", name: "Настройка" }, { id: "", name: "Своя работа" }] };',
    context,
    { filename: "test-draft.js" }
  );
  return { context, sent };
}

test("в таблице есть новые колонки сразу после «Тип»", () => {
  const header = extractBlock(
    /const head = el\("div", "u-row head"\);/,
    /rows\.appendChild\(head\);/
  );
  const labels = [...header.matchAll(/head\.appendChild\(el\("div", null, "([^"]+)"\)\)/g)].map(
    (match) => match[1]
  );
  assert.deepEqual(labels, [
    "Номенклатура",
    "Поставщик",
    "Группа",
    "Тип",
    "Модель устройства",
    "Работы/услуги"
  ]);
  assert.match(source, /row\.appendChild\(modelField\(part, draft, index\)\);/);
  assert.match(source, /row\.appendChild\(worksField\(part, draft\)\);/);
});

test("модель устройства: текстовое поле с datalist и сохранением имени и id", () => {
  assert.match(source, /state\.models\s*=\s*opts\.models/);
  assert.match(source, /el\("datalist"\)/);
  assert.match(source, /input\.setAttribute\("list", listId\)/);
  assert.match(source, /dataset\.field\s*=\s*["']deviceModel["']/);
  assert.match(source, /draft\.deviceModel\s*=\s*typed/);
  assert.match(source, /draft\.deviceModelId\s*=\s*match\s*\?\s*match\.id/);
});

test("работы/услуги: множественный выбор и свободный ввод", () => {
  assert.match(source, /state\.works\s*=\s*opts\.works/);
  assert.match(source, /box\.type\s*=\s*["']checkbox["']/);
  assert.match(source, /dataset\.field\s*=\s*["']workName["']/);
  assert.match(source, /draft\.works\s*=\s*selected/);
  // Частичное совпадение: единственная найденная услуга справочника
  // подставляется вместо создания дубля со свободным именем.
  assert.match(source, /const matches = workOptions\(\)\.filter/);
  assert.match(source, /const work = matches\.length === 1 \? matches\[0\] : \{ id: "", name \};/);
  assert.match(source, /Поиск услуги по части слова/);
  assert.match(source, /el\("span", "cf-chip", work\.name\)/);
});

test("обязательность «Провести» не зависит от новых полей", () => {
  const saveBody = extractFunctionBody("updateSave");
  assert.match(saveBody, /d\.folderId !== CHOOSE && d\.typeId !== CHOOSE/);
  assert.doesNotMatch(saveBody, /deviceModel|works/);
  assert.match(extractFunctionBody("isPartMapped"), /Boolean\(mapping && mapping\.typeId\)/);
});

test("стили новых полей используют только cf-токены", () => {
  assert.doesNotMatch(source, /\bstyle\s*=|#[0-9a-fA-F]{3,8}\b|linear-gradient|https?:\/\//);
  assert.match(source, /var\(--cf-/);
});

test("draftFor переносит deviceModel, deviceModelId и works из сохранённого правила", () => {
  const saved = {
    name: "Штука",
    folderId: "f1",
    folderName: "Группа 1",
    typeId: "t1",
    deviceModel: "Модель A",
    deviceModelId: "m-1",
    works: [{ id: "w-1", name: "Диагностика" }]
  };
  const context = draftContext(saved);
  const draft = vm.runInContext("draftFor({ key: 'ключ-1' })", context);
  assert.equal(draft.deviceModel, "Модель A");
  assert.equal(draft.deviceModelId, "m-1");
  assert.deepEqual(plain(draft.works), [{ id: "w-1", name: "Диагностика" }]);
  assert.equal(draft.folderName, "Группа 1");
});

test("draftFor старых правил без новых полей возвращает пустые значения", () => {
  const context = draftContext({ folderId: "f0", folderName: "Склад", typeId: "t0" });
  const draft = vm.runInContext("draftFor({ key: 'ключ-1' })", context);
  assert.equal(draft.deviceModel, "");
  assert.equal(draft.deviceModelId, "");
  assert.deepEqual(plain(draft.works), []);
});

test("saveMappings сохраняет новые поля и не теряет соседние правила", async () => {
  const { context, sent } = saveContext();
  await vm.runInContext("saveMappings()", context);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, "SAVE_SETTINGS");

  const merged = sent[0].settings.partMappings;
  assert.equal(merged["другая"].folderName, "Другая группа");
  assert.equal(merged["ключ-1"].folderName, "Группа 2");
  assert.equal(merged["ключ-1"].deviceModel, "Модель B");
  assert.equal(merged["ключ-1"].deviceModelId, "m-2");
  assert.deepEqual(plain(merged["ключ-1"].works), [
    { id: "w-2", name: "Настройка" },
    { id: "", name: "Своя работа" }
  ]);
});
