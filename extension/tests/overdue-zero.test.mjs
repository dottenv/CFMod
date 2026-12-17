// Регрессия бага «0 дней просрочки → задача в планере».
// Запуск: node --test tests/overdue-zero.test.mjs
//
// Content-скрипт — классический IIFE с Shadow DOM, поднимать его целиком без
// DOM нельзя. Поэтому чистый блок-зеркало shared/todo/**, DOM-хелперы и два
// сканера выгружаются из content/todo.js по маркерам и исполняются в vm с
// минимальными заглушками. Настоящий DOM, chrome API и сеть не используются.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const TODO_FILE = fileURLToPath(new URL("../content/todo.js", import.meta.url));
const TODO_SHARED_FILE = fileURLToPath(new URL("../content/generated/todo-shared.js", import.meta.url));
const source = readFileSync(TODO_FILE, "utf8");
const PURE_BLOCK = readFileSync(TODO_SHARED_FILE, "utf8");

function slice(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, `не найден блок: ${startMarker}`);
  const end = source.indexOf(endMarker, start);
  assert.ok(end > start, `не найден конец блока: ${endMarker}`);
  return source.slice(start, end);
}

// Чистые функции (tasks/fuzzy/filters/plan/plan-entries/overdue) собраны
// в content/generated/todo-shared.js из shared/todo/**.
// parseOverdueCell / readOverdueDays / domOrderRows.
const DOM_BLOCK = slice(
  "  // Число из ячейки «Просрочка (дни)»:",
  "  async function ensureOrderSources() {"
);
const CLEANUP_BLOCK = slice(
  "  async function cleanupStaleOverdueTasks() {",
  "  async function scanOverdueOrders() {"
);
const SCAN_BLOCK = slice(
  "  async function scanOverdueOrders() {",
  "  function maybeAutoOverdueScan() {"
);

function loadPure() {
  const sandbox = { window: {} };
  vm.runInNewContext(
    PURE_BLOCK +
      "\n;globalThis.__api = window.__cfTodoShared;",
    sandbox,
    { filename: TODO_SHARED_FILE }
  );
  return sandbox.__api;
}

// ---------- чистый парсинг дней ----------

test("readDays: 0, '-', пусто и отрицательные никогда не дают положительную просрочку", () => {
  const { readDays } = loadPure();
  assert.equal(readDays(0), 0);
  assert.equal(readDays("0"), 0);
  assert.equal(readDays("0 дн."), 0);
  assert.equal(readDays("-"), 0);
  assert.equal(readDays(""), 0);
  assert.equal(readDays("   "), 0);
  assert.equal(readDays(null), 0);
  assert.equal(readDays(undefined), 0);
  assert.equal(readDays(NaN), 0);
  assert.equal(readDays(-2), -2);
  assert.equal(readDays("-2"), -2, "строка '-2' — отрицание, а не 2 дня");
  assert.equal(readDays("- 2"), 2);
  assert.equal(readDays(5), 5);
  assert.equal(readDays("12 дн."), 12);
});

const INVALID_ROWS = [
  { num: "100-001", overdueDays: 0 },
  { num: "100-002" }, // нет колонки вовсе
  { num: "100-003", overdueDays: -3 },
  { num: "100-004", overdueDays: "-3" },
  { num: "100-005", overdueDays: "-" },
  { num: "100-006", overdueDays: "" },
  { num: "100-007", overdueDays: null },
  { num: "100-008", overdueDays: "0 дн." },
  { num: "100-009", days: undefined },
  { num: "100-010", daysOverdue: "-1" }
];
const VALID_ROWS = [
  { num: "100-011", overdueDays: 1 },
  { num: "100-012", overdueDays: "12 дн." }
];

test("findOverdueRows отбрасывает 0 / отсутствие / отрицательные дни", () => {
  const { findOverdueRows } = loadPure();
  const found = findOverdueRows([...INVALID_ROWS, ...VALID_ROWS], 50);
  // Array.from из хоста превращает vm-массив в обычный для deepEqual.
  assert.deepEqual(Array.from(found, (row) => [row.num, row.overdueDays]), [
    ["100-011", 1],
    ["100-012", 12]
  ]);
  assert.deepEqual(Array.from(findOverdueRows(INVALID_ROWS, 50)), []);
});

test("makeOverdueTask при прямом вызове с 0/отрицанием возвращает null", () => {
  const { makeOverdueTask } = loadPure();
  assert.equal(makeOverdueTask({ num: "100-001", overdueDays: 0 }), null);
  assert.equal(makeOverdueTask({ num: "100-003", overdueDays: -3 }), null);
  assert.equal(makeOverdueTask({ num: "100-005", overdueDays: "-" }), null);
  assert.equal(makeOverdueTask({ num: "", overdueDays: 5 }), null);
  const good = makeOverdueTask({ num: "100-011", overdueDays: 1 }, { now: 1_700_000_000_000 });
  assert.equal(good.source, "overdue-orders");
  assert.match(good.notes, /Просрочка 1 дн\./);
});

// ---------- сканер: makeOverdueTask не вызывается для мусорных строк ----------

// Сканер теперь требует дату «Создан»: подставляем недавнюю, чтобы тест
// по-прежнему проверял только фильтр по дням, а не новое возрастное правило.
function recentCreated() {
  const d = new Date(Date.now() - 60 * 60 * 1000);
  return `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.${d.getFullYear()}, 12:00`;
}

function loadScanner(rows, tasks = []) {
  const pure = loadPure();
  const calls = { makeOverdueTask: [], upsert: [], deleted: [], statuses: [] };
  const state = {
    stateLoaded: true,
    staleOverdueCleanupDone: false,
    tasks: tasks.slice()
  };
  const sandbox = {
    state,
    findOverdueRows: pure.findOverdueRows,
    isStaleZeroOverdueTask: pure.isStaleZeroOverdueTask,
    domOrderRows: () => rows.map((row) => ({ createdAt: recentCreated(), ...row })),
    OVERDUE_LIMIT: 50,
    readServiceCenter: () => "sc-test",
    send: async (message) => {
      if (message.type === "TODO_DELETE") {
        calls.deleted.push(message.id);
        state.tasks = state.tasks.filter((task) => task.id !== message.id);
        return { ok: true, state: { tasks: state.tasks, revision: 1 } };
      }
      if (message.type === "RESOLVE_ORDER_ID_BY_NUMBER") return { ok: true, id: `id-${message.number}` };
      return { ok: true };
    },
    applyState: (res) => {
      if (res && res.state) state.tasks = res.state.tasks;
    },
    setStatus: (text) => calls.statuses.push(String(text)),
    makeOverdueTask: (row, options) => {
      calls.makeOverdueTask.push({ num: row.num, days: options && options.days });
      return pure.makeOverdueTask(row, options);
    },
    upsertScannedTask: async (task) => {
      calls.upsert.push(task);
      return true;
    }
  };
  vm.runInNewContext(
    CLEANUP_BLOCK + "\n" + SCAN_BLOCK +
      "\n;globalThis.__run = scanOverdueOrders; globalThis.__cleanup = cleanupStaleOverdueTasks;",
    sandbox,
    { filename: TODO_FILE }
  );
  return { run: sandbox.__run, cleanup: sandbox.__cleanup, state, calls };
}

test("scanOverdueOrders не вызывает makeOverdueTask для строк с 0/нет/минус днями", async () => {
  const scanner = loadScanner([...INVALID_ROWS, ...VALID_ROWS]);
  await scanner.run();

  assert.deepEqual(scanner.calls.makeOverdueTask.map((call) => call.num), ["100-011", "100-012"]);
  assert.deepEqual(scanner.calls.upsert.map((task) => task.orderRef.num), ["100-011", "100-012"]);
  assert.equal(scanner.calls.upsert.every((task) => task.source === "overdue-orders"), true);
  assert.match(scanner.calls.statuses.join(" "), /Просроченных заказов: 2/);
});

// ---------- разовая чистка старых задач ----------

test("isStaleZeroOverdueTask находит только мусор сканера с <=0 днями", () => {
  const { isStaleZeroOverdueTask } = loadPure();
  const stale = {
    id: "overdue-abc",
    source: "overdue-orders",
    kind: "order",
    title: "Просроченный заказ №100-001 · 0 дн.",
    notes: "Просрочка 0 дн. по данным колонки «Просрочка (Дни)»"
  };
  assert.equal(isStaleZeroOverdueTask(stale), true);
  assert.equal(isStaleZeroOverdueTask({ ...stale, notes: "Просрочка -2 дн. по данным колонки" }), true);
  assert.equal(isStaleZeroOverdueTask({ ...stale, notes: "Просрочка: 0 дней" }), true);
  assert.equal(isStaleZeroOverdueTask({ ...stale, notes: "0 дней просрочки по данным колонки" }), true);
  assert.equal(isStaleZeroOverdueTask({ ...stale, notes: "", title: "Просроченный заказ №100-002 · 0 дн." }), true);

  assert.equal(isStaleZeroOverdueTask({ ...stale, notes: "Просрочка 7 дн. по данным колонки" }), false);
  assert.equal(isStaleZeroOverdueTask({ ...stale, source: "manual" }), false, "ручные задачи не трогаем");
  assert.equal(isStaleZeroOverdueTask({ ...stale, source: "task-sync" }), false);
  assert.equal(isStaleZeroOverdueTask({ ...stale, notes: "", title: "Моя задача" }), false);
  assert.equal(isStaleZeroOverdueTask(null), false);
  assert.equal(isStaleZeroOverdueTask({}), false);
});

test("cleanupStaleOverdueTasks удаляет только 0-дневные задачи сканера и только один раз", async () => {
  const stale1 = {
    id: "overdue-1",
    source: "overdue-orders",
    title: "Просроченный заказ №100-001 · 0 дн.",
    notes: "Просрочка 0 дн. по данным колонки «Просрочка (Дни)»"
  };
  const stale2 = {
    id: "overdue-2",
    source: "overdue-orders",
    title: "Просроченный заказ №100-002 · 2 дн.",
    notes: "Просрочка -2 дн. по данным колонки «Просрочка (Дни)»"
  };
  const user = { id: "task-user", source: "manual", notes: "Просрочка 0 дн. — моя заметка" };
  const good = { id: "overdue-3", source: "overdue-orders", notes: "Просрочка 7 дн. по данным колонки" };

  const scanner = loadScanner([], [stale1, user, stale2, good]);
  assert.equal(await scanner.cleanup(), 2);
  assert.deepEqual(scanner.calls.deleted, ["overdue-1", "overdue-2"]);
  assert.deepEqual(scanner.state.tasks.map((task) => task.id), ["task-user", "overdue-3"]);

  assert.equal(await scanner.cleanup(), 0, "чистка разовая");
  assert.equal(scanner.calls.deleted.length, 2);
});

test("чистка подключена к загрузке и к сканеру через TODO_DELETE", () => {
  assert.match(CLEANUP_BLOCK, /type: "TODO_DELETE"/);
  assert.match(CLEANUP_BLOCK, /if \(state\.staleOverdueCleanupDone \|\| !state\.stateLoaded\) return 0;/);
  assert.match(source, /async function scanOverdueOrders\(\)\s*\{\s*await cleanupStaleOverdueTasks\(\);/);
  assert.equal((source.match(/await cleanupStaleOverdueTasks\(\);/g) || []).length, 3);
});

// ---------- DOM: col-id вместо индекса и только первая строка номера ----------

function fakeElement(text, attrs = {}) {
  return {
    innerText: text,
    textContent: text,
    attrs,
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
    }
  };
}

function fakeRow(numberText, daysText, numberColId = "Number") {
  // Ячейка дней намеренно стоит ПЕРВой: порядок DOM != порядок заголовков.
  const daysCell = fakeElement(daysText, { "col-id": "0" });
  const numberCell = fakeElement(`${numberText} \n1`, { "col-id": numberColId });
  const otherCell = fakeElement("Завтра", { "col-id": "9" });
  const cells = [daysCell, numberCell, otherCell];
  const row = fakeElement(`${numberText} ${daysText}`);
  row.querySelector = (selector) => {
    if (selector === "a[href]") return null;
    return cells.find((cell) => selector.includes(`col-id="${numberColId}"`) && cell === numberCell) || null;
  };
  row.querySelectorAll = (selector) => (selector === ".ag-cell" ? cells : []);
  return row;
}

function loadDomHelpers(daysText, numberText = "2644-01818", numberColId = "Number") {
  const headers = [fakeElement("Просрочка (дни)", { "col-id": "0" })];
  const rows = [fakeRow(numberText, daysText, numberColId)];
  const sandbox = {
    document: {
      querySelectorAll(selector) {
        if (selector === ".ag-row") return rows;
        if (selector.includes(".ag-header-cell")) return headers;
        return [];
      }
    }
  };
  vm.runInNewContext(
    DOM_BLOCK +
      "\n;globalThis.__api = { parseOverdueCell, readOverdueDays, domOrderRows };",
    sandbox,
    { filename: TODO_FILE }
  );
  return sandbox.__api;
}

test("readOverdueDays читает ячейку по col-id заголовка, а не по индексу", () => {
  for (const [text, expected] of [["0", 0], ["-", 0], ["", 0], ["5", 5], ["-2", -2], ["12\n1", 12]]) {
    const api = loadDomHelpers(text);
    const row = api.domOrderRows()[0];
    assert.ok(row, `строка для «${text}» должна быть прочитана`);
    assert.equal(row.overdueDays, expected);
  }
});

test("domOrderRows берёт первую строку номера и не склеивает бейдж комментариев", () => {
  const api = loadDomHelpers("0");
  const rows = api.domOrderRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].num, "2644-01818", "бейдж «\\n1» не должен прилипать к номеру");

  const { findOverdueRows } = loadPure();
  assert.deepEqual(Array.from(findOverdueRows(rows, 50)), [], "0 дней — не просрочка");
});

test("domOrderRows находит номер даже когда приоритетный селектор не сработал", () => {
  const api = loadDomHelpers("5", "2644-01818", "num-field");
  const rows = api.domOrderRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].num, "2644-01818");
  assert.equal(rows[0].overdueDays, 5);
});
