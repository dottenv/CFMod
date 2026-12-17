// UI фильтров запчастей (content/cart.js): контракт window.__cfPartsFilters,
// сворачиваемые секции сайдбара и единственный выбор поставщика.
// Чистые блоки вынимаются из классического скрипта и исполняются в vm с
// минимальным DOM; остальное — проверки контракта исходника.
// Запуск: node --test tests/parts-filters-ui.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const FILE = fileURLToPath(new URL("../content/cart.js", import.meta.url));
const source = readFileSync(FILE, "utf8");
const SECTION_IDS = ["categories", "suppliers", "warehouses"];

function slice(from, to) {
  const start = source.indexOf(from);
  assert.ok(start >= 0, `не найден блок: ${from}`);
  const end = source.indexOf(to, start);
  assert.ok(end > start, `не найден конец блока: ${to}`);
  return source.slice(start, end);
}

const HELPERS = slice(
  "  // --- Хелперы фильтров из shared/parts-filters.js",
  "  // Единый мост в background:"
);

function makeSection(id) {
  const attrs = {};
  const classes = new Set();
  const head = { setAttribute: (name, value) => { attrs[name] = value; } };
  const body = {
    hidden: false,
    classList: { toggle: (name, on) => { if (on) body.hiddenClass = name; else delete body.hiddenClass; } }
  };
  return {
    id, attrs, classes, head, body,
    classList: { toggle: (name, on) => { if (on) classes.add(name); else classes.delete(name); } },
    querySelector: (sel) => sel === ".side-section-head" ? head : sel === ".side-section-body" ? body : null
  };
}

function loadHelpers({ api = null, stored = {}, present = SECTION_IDS } = {}) {
  const sections = new Map(SECTION_IDS.filter((id) => present.includes(id)).map((id) => [id, makeSection(id)]));
  const sandbox = {
    window: api ? { __cfPartsFilters: api } : {},
    state: { sideSections: stored },
    root: {
      querySelector: (sel) => {
        const match = String(sel).match(/data-section="([^"]+)"/);
        return match ? sections.get(match[1]) || null : null;
      }
    }
  };
  vm.runInNewContext(
    HELPERS + "\n;globalThis.__api = { withPartsFilters, isSectionCollapsed, syncSideSections, SIDE_SECTION_IDS };",
    sandbox,
    { filename: "cart-parts-filters.js" }
  );
  return { sandbox, api: sandbox.__api, sections };
}

// --- Контракт подключения ---------------------------------------------------

test("cart.js использует window.__cfPartsFilters без import и с локальными fallback", () => {
  assert.match(source, /window\.__cfPartsFilters/);
  assert.match(source, /function withPartsFilters\(name, args, fallback\)/);
  assert.doesNotMatch(source, /^\s*import\s|\brequire\(/m);
  assert.match(source, /parts-filters\.js/);
  for (const [name, args] of [
    ["supplierLabel", "\\[info \\|\\| parser\\]"],
    ["categoryItems", "\\[offers, categoryOf\\]"],
    ["warehouseOptions", "\\[state\\.warehouses\\]"],
    ["supplierItems", "\\[sources, countByParser\\]"],
    ["sectionState", "\\[id, storedMap\\]"]
  ]) {
    assert.match(source, new RegExp('withPartsFilters\\("' + name + '", ' + args), `хелпер ${name} не вызван`);
  }
  for (const name of ["supplierLabel", "categoryItems", "warehouseOptions", "supplierItems", "sectionState"]) {
    assert.ok(HELPERS.includes(name) || source.includes('withPartsFilters("' + name + '"'), name);
  }
});

test("убраны одиночный таб, дубль селектора и упоминания чужих витрин", () => {
  assert.doesNotMatch(source, /supplierFilter|supplier-filter|filter-row|renderSupplierFilter/);
  assert.doesNotMatch(source, /panel-tabs|data-act="tab"|data-tab="parts"|role="tablist"/);
  assert.doesNotMatch(source, /\bOzon\b|\bSueet\b|\bMP_[A-Z0-9_]+\b/i);
});

// --- Сворачиваемые секции ---------------------------------------------------

test("без хелпера по умолчанию свёрнуты только «Категории»", () => {
  const { api } = loadHelpers();
  assert.deepEqual([...api.SIDE_SECTION_IDS], SECTION_IDS);
  assert.equal(api.isSectionCollapsed("categories"), true);
  assert.equal(api.isSectionCollapsed("suppliers"), false);
  assert.equal(api.isSectionCollapsed("warehouses"), false);
});

test("sectionState из __cfPartsFilters имеет приоритет над локальным значением", () => {
  const calls = [];
  const { api } = loadHelpers({
    api: {
      sectionState: (id, stored) => {
        calls.push([id, stored]);
        return { collapsed: id === "suppliers" };
      }
    },
    stored: {}
  });
  calls.length = 0; // стартовая синхронизация уже опросила все секции.
  assert.equal(api.isSectionCollapsed("categories"), false, "хелпер переопределил локальное значение");
  assert.equal(api.isSectionCollapsed("suppliers"), true);
  assert.deepEqual(calls, [
    ["categories", {}],
    ["suppliers", {}]
  ]);
});

test("переключение секций работает с настоящим sectionState", () => {
  const helperSandbox = {};
  vm.runInNewContext(readFileSync(
    fileURLToPath(new URL("../shared/parts-filters.js", import.meta.url)),
    "utf8"
  ), helperSandbox);
  const realApi = helperSandbox.__cfPartsFilters;
  assert.ok(realApi && typeof realApi.sectionState === "function");

  const { api, sandbox } = loadHelpers({ api: realApi, stored: {} });
  assert.equal(api.isSectionCollapsed("categories"), true, "категории свёрнуты по умолчанию");
  assert.equal(api.isSectionCollapsed("suppliers"), false, "поставщики развёрнуты по умолчанию");

  sandbox.state.sideSections.categories = false;
  assert.equal(api.isSectionCollapsed("categories"), false, "категории разворачиваются");
  sandbox.state.sideSections.categories = true;
  assert.equal(api.isSectionCollapsed("categories"), true, "категории сворачиваются обратно");

  sandbox.state.sideSections.suppliers = true;
  assert.equal(api.isSectionCollapsed("suppliers"), true, "поставщики сворачиваются");
});

test("битый/непредвиденный ответ хелпера не ломает состояние секций", () => {
  const broken = loadHelpers({ api: { sectionState: () => { throw new Error("boom"); } } });
  assert.equal(broken.api.isSectionCollapsed("categories"), true);
  assert.equal(broken.api.isSectionCollapsed("warehouses"), false);

  const empty = loadHelpers({ api: { sectionState: () => undefined } });
  assert.equal(empty.api.isSectionCollapsed("categories"), true);
  const shape = loadHelpers({ api: { sectionState: () => ({ collapsed: "да" }) } });
  assert.equal(shape.api.isSectionCollapsed("categories"), true);
});

test("syncSideSections: aria-expanded, hidden и класс отражают свёрнутость", () => {
  const { api, sections, sandbox } = loadHelpers();
  assert.deepEqual(Object.keys(sandbox.state.sideSections), [], "состояние не создаётся случайными ключами");
  assert.equal(sections.get("categories").attrs["aria-expanded"], "false");
  assert.equal(sections.get("categories").body.hidden, true);
  assert.equal(sections.get("categories").classes.has("collapsed"), true);
  for (const id of ["suppliers", "warehouses"]) {
    assert.equal(sections.get(id).attrs["aria-expanded"], "true", id);
    assert.equal(sections.get(id).body.hidden, false, id);
    assert.equal(sections.get(id).classes.has("collapsed"), false, id);
  }

  // Повторная синхронизация после переключения сохраняет выбранные фильтры.
  sandbox.state.parser = "moba";
  sandbox.state.category = "LCD";
  sandbox.state.sideSections.categories = false;
  api.syncSideSections();
  assert.equal(sections.get("categories").attrs["aria-expanded"], "true");
  assert.equal(sections.get("categories").body.hidden, false);
  assert.equal(sandbox.state.parser, "moba");
  assert.equal(sandbox.state.category, "LCD");
});

test("клик по заголовку секции меняет только свёрнутость, не фильтры", () => {
  const code = slice('    if (act === "side-section") {', '    if (act === "category") {');
  const sandbox = {
    SIDE_SECTION_IDS: SECTION_IDS,
    state: { sideSections: {}, parser: "moba", category: "LCD" },
    isSectionCollapsed: (id) => sandbox.state.sideSections[id] === true,
    syncSideSections: () => { sandbox.synced = (sandbox.synced || 0) + 1; }
  };
  const handler = vm.runInNewContext("(function (button, act) {\n" + code + "\n})", sandbox, {
    filename: "cart-side-section-handler.js"
  });

  handler({ dataset: { section: "categories" } }, "side-section");
  assert.equal(sandbox.state.sideSections.categories, true);
  assert.equal(sandbox.synced, 1);
  handler({ dataset: { section: "categories" } }, "side-section");
  assert.equal(sandbox.state.sideSections.categories, false);
  assert.equal(sandbox.synced, 2);
  handler({ dataset: { section: "unknown" } }, "side-section");
  assert.equal(sandbox.synced, 2, "неизвестная секция не перерисовывается");
  handler({ dataset: {} }, "side-section");
  assert.equal(sandbox.synced, 2, "пустой data-section игнорируется");
  assert.equal(sandbox.state.parser, "moba");
  assert.equal(sandbox.state.category, "LCD");
});

test("разметка секций: единый component с aria-controls и стрелкой", () => {
  for (const id of SECTION_IDS) {
    assert.match(source, new RegExp('<section class="side-section" data-section="' + id + '">'));
    assert.match(source, new RegExp(
      'aria-controls="crmfix-side-' + id + '"[\\s\\S]*?<div class="side-section-body" id="crmfix-side-' + id + '"'
    ));
  }
  assert.equal((source.match(/class="side-arrow" aria-hidden="true">▾/g) || []).length, 3);
  assert.equal((source.match(/aria-expanded="(?:true|false)" aria-controls="crmfix-side-/g) || []).length, 3);
});

// --- Единственный выбор поставщика и список складов -------------------------

test("отключённый поставщик исчезает из фильтра и сбрасывает выбор", () => {
  const supplierSources = slice("  function supplierSources() {", "  // Выбранный поставщик мог быть отключён");
  assert.match(supplierSources, /for \(const s of active\) add\(s\)/);
  assert.match(supplierSources, /active\.some\(\(info\) => info\.parser === s\.parser\)/);
  assert.match(source, /function ensureValidParser\(\) \{[\s\S]*?state\.parser = ""/);
  assert.match(source, /await loadWarehouses\(true\)/);
  assert.match(source, /if \(state\.query\) await runSearch\(\)/);
  assert.doesNotMatch(source, /chrome\.storage\.local\.(?:get|set)\(/);
});

test("подпись и счётчики поставщиков/складов идут через хелперы контракта", () => {
  assert.match(source, /function partsSupplierLabel\(parser\)/);
  assert.match(source, /withPartsFilters\("supplierLabel", \[info \|\| parser\]/);
  assert.match(source, /function supplierItems\(\)/);
  assert.match(source, /counts\[parser\] = \(counts\[parser\] \|\| 0\) \+ 1/);
  assert.match(source, /const countByParser = \(parser\) => counts\[parser\] \|\| 0/);
  assert.match(source, /function buildWarehouseOptions\(\)/);
  assert.match(source, /value: key,\s*label: `\$\{info\.label\}: \$\{w\.name \|\| "склад"\}`/);
  assert.match(source, /function buildCategories\(\)/);
  assert.match(source, /withPartsFilters\("categoryItems", \[offers, categoryOf\]/);
});

// --- Регрессия реальных сигнатур хелперов ----------------------------------

function loadRealApi() {
  const sandbox = {};
  vm.runInNewContext(readFileSync(
    fileURLToPath(new URL("../shared/parts-filters.js", import.meta.url)),
    "utf8"
  ), sandbox);
  return sandbox.__cfPartsFilters;
}

test("cart.js берёт категорию/фильтры/сортировку из общего модуля", () => {
  assert.match(source, /const \{ categoryOf, matchesFilters: matchesFiltersPure, sortOffers: sortOffersPure \} =/);
  assert.match(source, /return matchesFiltersPure\(item, price, state, options\);/);
});

test("categoryOf принимает offer от хелпера и отдельные имя/артикул", () => {
  // categoryOf вынесен из cart.js в shared/cart-offers.js — проверяем
  // поведение его исходника, а не строку в замыкании виджета.
  const offersSource = readFileSync(
    fileURLToPath(new URL("../shared/cart-offers.js", import.meta.url)),
    "utf8"
  );
  const categoryCode = offersSource
    .slice(offersSource.indexOf("export function categoryOf("), offersSource.indexOf("/** Единый фильтр"))
    .replace(/^export /, "");
  const sandbox = {};
  vm.runInNewContext(categoryCode + "\n;globalThis.__categoryOf = categoryOf;", sandbox);
  const categoryOf = sandbox.__categoryOf;

  assert.equal(categoryOf({ name: "Дисплей LCD", article: "LCD-123" }), "LCD");
  assert.equal(categoryOf("Дисплей LCD", "FPC-9"), "FPC");

  const items = loadRealApi().categoryItems([
    { name: "Дисплей LCD", article: "LCD-123" },
    { name: "Дисплей LCD 2", article: "LCD-124" },
    { name: "Шлейф FPC", article: "FPC-9" }
  ], categoryOf);
  assert.deepEqual(JSON.parse(JSON.stringify(items)), [
    { name: "LCD", count: 2 },
    { name: "FPC", count: 1 }
  ]);
});

test("supplierItems из cart.js отдаёт хелперу функцию и настоящие счётчики", () => {
  const block = slice("  // Кнопки «Поставщики» в сайдбаре", "  function renderSidebar()");
  const api = loadRealApi();
  const sandbox = {
    window: { __cfPartsFilters: api },
    state: {
      offers: [
        { supplier: "moba", price: 100 },
        { supplier: "moba", price: 200 },
        { supplier: "liberty", price: 300 },
        { supplier: "parts", price: 400 }
      ]
    },
    supplierSources: () => [
      { parser: "moba", label: "Моба" },
      { parser: "liberty", label: "Либерти" }
    ],
    matchesFilters: () => true,
    withPartsFilters: (name, args, fallback) => {
      const fn = api[name];
      return typeof fn === "function" ? fn.apply(api, args) : fallback();
    }
  };
  vm.runInNewContext(block + "\n;globalThis.__items = supplierItems();", sandbox);

  assert.deepEqual(JSON.parse(JSON.stringify(sandbox.__items)), [
    { parser: "moba", label: "Моба", count: 2 },
    { parser: "liberty", label: "Либерти", count: 1 }
  ]);
});
