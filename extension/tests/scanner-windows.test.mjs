// Три правила автосканеров планера: заказы не старше года, план-график на
// одну неделю, общий суточный гейт. Запуск: node --test tests/scanner-windows.test.mjs
//
// Content-скрипт — классический IIFE с Shadow DOM, целиком без DOM не поднять.
// Как и в overdue-zero.test.mjs, нужные куски выгружаются по маркерам и
// исполняются в vm с минимальными заглушками. chrome/DOM/сеть не используются.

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

const DOM_BLOCK = slice(
  "  // Число из ячейки «Просрочка (дни)»:",
  "  async function ensureOrderSources() {"
);
const PLAN_SCAN_BLOCK = slice(
  "  async function scanPlan(options = {}) {",
  "  // ---------- общий суточный гейт трёх автосканеров ----------"
);
const CLEANUP_BLOCK = slice(
  "  async function cleanupStaleOverdueTasks() {",
  "  async function scanOverdueOrders() {"
);
const OVERDUE_SCAN_BLOCK = slice(
  "  async function scanOverdueOrders() {",
  "  function maybeAutoOverdueScan() {"
);
const TODAY_SCAN_BLOCK = slice(
  "  /**\n   * «План-график: Сегодня»",
  "  function maybeAutoTodayScan() {"
);
const GATE_BLOCK = slice(
  "  // ---------- общий суточный гейт трёх автосканеров ----------",
  "  function maybeAutoScan() {"
);
const MAYBE_SCAN = slice(
  "  function maybeAutoScan() {",
  "  // ---------- сканеры: просроченные заказы и блок «Сегодня» ----------"
);
const MAYBE_OVERDUE = slice(
  "  function maybeAutoOverdueScan() {",
  "  /**\n   * «План-график: Сегодня»"
);
const MAYBE_TODAY = slice(
  "  function maybeAutoTodayScan() {",
  "  // ---------- применение удалённых записей TODO_SYNC ----------"
);
const PANEL_CLICK_BLOCK = slice(
  '  $(".panel").addEventListener("click", (event) => {',
  '  const remoteCheckbox ='
);

// Фиксированное «сегодня»: 19.11.2026, полдень по локальному времени.
const FIXED_NOW = new Date(2026, 10, 19, 12, 0, 0).getTime();
const DAY_MS = 86400000;

function fixedDate(nowValue) {
  const RealDate = Date;
  class FixedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(nowValue);
      else super(...args);
    }
    static now() { return nowValue; }
  }
  return FixedDate;
}

function loadPure() {
  const sandbox = { Date: fixedDate(FIXED_NOW), window: {} };
  vm.runInNewContext(
    PURE_BLOCK +
      "\n;globalThis.__api = window.__cfTodoShared;",
    sandbox,
    { filename: TODO_SHARED_FILE }
  );
  return sandbox.__api;
}

function ruDate(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}, 12:00`;
}

// ---------- просроченные заказы: не старше года ----------

test("parseOrderCreatedAt: «19.11.2026, 19:47» и ISO разбираются, мусор — нет", () => {
  const { parseOrderCreatedAt } = loadPure();
  assert.equal(parseOrderCreatedAt("19.11.2026, 19:47"), new Date(2026, 10, 19, 19, 47).getTime());
  assert.equal(parseOrderCreatedAt("1.2.2026, 9:05"), new Date(2026, 1, 1, 9, 5).getTime());
  assert.equal(parseOrderCreatedAt("2026-11-19T12:00:00Z"), Date.parse("2026-11-19T12:00:00Z"));
  for (const bad of ["", "   ", "-", "неизвестно", "19/11/2026", null, undefined]) {
    assert.ok(Number.isNaN(parseOrderCreatedAt(bad)), `должно быть NaN: ${bad}`);
  }
});

test("isRecentOrder: заказ старше года и нераспарсенная дата отбрасываются", () => {
  const { isRecentOrder, ORDER_MAX_AGE_MS } = loadPure();
  assert.equal(ORDER_MAX_AGE_MS, 365 * DAY_MS);
  assert.equal(isRecentOrder({ createdAt: ruDate(FIXED_NOW - 10 * DAY_MS) }, FIXED_NOW), true);
  assert.equal(isRecentOrder({ createdAt: new Date(FIXED_NOW - ORDER_MAX_AGE_MS).toISOString() }, FIXED_NOW), true);
  assert.equal(isRecentOrder({ createdAt: ruDate(FIXED_NOW - 366 * DAY_MS) }, FIXED_NOW), false);
  assert.equal(isRecentOrder({ createdAt: "не дата" }, FIXED_NOW), false);
  assert.equal(isRecentOrder({}, FIXED_NOW), false);
});

test("findOverdueRows с requireCreatedAt: старые/битые даты не попадают, дни>0 сохраняются", () => {
  const { findOverdueRows } = loadPure();
  const rows = [
    { num: "100-001", overdueDays: 3, createdAt: ruDate(FIXED_NOW) },
    { num: "100-002", overdueDays: 9, createdAt: "01.01.2024, 10:00" },
    { num: "100-003", overdueDays: 2, createdAt: "не дата" },
    { num: "100-004", overdueDays: 6 },
    { num: "100-005", overdueDays: 0, createdAt: ruDate(FIXED_NOW) },
    { num: "100-006", overdueDays: -2, createdAt: ruDate(FIXED_NOW) },
    { num: "100-007", overdueDays: 7, createdAt: ruDate(FIXED_NOW - DAY_MS) }
  ];
  const strict = findOverdueRows(rows, 50, { requireCreatedAt: true, now: FIXED_NOW });
  assert.deepEqual(Array.from(strict, (row) => row.num), ["100-001", "100-007"]);
  // Старый контракт чистых вызывающих без опции не меняется.
  assert.deepEqual(Array.from(findOverdueRows(rows, 50), (row) => row.num),
    ["100-001", "100-002", "100-003", "100-004", "100-007"]);
});

// ---------- DOM-колонка «Создан» ----------

function fakeElement(text, attrs = {}) {
  return {
    innerText: text,
    textContent: text,
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
    },
    attrs
  };
}

function fakeOrderRow({ num = "2644-01818", days = "3", created = "19.11.2026, 19:47", createdColId = "Created" } = {}) {
  const cells = [
    fakeElement(days, { "col-id": "0" }),
    fakeElement(`${num} \n1`, { "col-id": "Number" }),
    fakeElement(created, createdColId ? { "col-id": createdColId } : {}),
    fakeElement("Завтра", { "col-id": "9" })
  ];
  const row = fakeElement(`${num} ${days}`);
  row.querySelector = (selector) => {
    if (selector === "a[href]") return null;
    if (selector.includes('col-id="Number"')) return cells[1];
    return null;
  };
  row.querySelectorAll = (selector) => (selector === ".ag-cell" ? cells : []);
  return row;
}

function loadDomHelpers(rows, headers = []) {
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
    DOM_BLOCK + "\n;globalThis.__api = { readCreatedText, domOrderRows };",
    sandbox,
    { filename: TODO_FILE }
  );
  return sandbox.__api;
}

test("domOrderRows читает «Создан» из col-id=\"Created\", номер — из первой строки", () => {
  const api = loadDomHelpers([fakeOrderRow()], [fakeElement("Просрочка (дни)", { "col-id": "0" })]);
  const rows = api.domOrderRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].num, "2644-01818", "бейдж «\\n1» не должен прилипать к номеру");
  assert.equal(rows[0].overdueDays, 3);
  assert.equal(rows[0].createdAt, "19.11.2026, 19:47");
});

test("readCreatedText: fallback по подписи заголовка, отсутствующая ячейка даёт пустоту", () => {
  const moved = fakeOrderRow({ created: "18.11.2026, 09:05", createdColId: "5" });
  assert.equal(loadDomHelpers([moved], [fakeElement("Создан", { "col-id": "5" })]).readCreatedText(moved),
    "18.11.2026, 09:05");

  const missing = fakeOrderRow({ created: "", createdColId: null });
  assert.equal(loadDomHelpers([missing]).readCreatedText(missing), "");
});

function loadOverdueScanner(rows) {
  const pure = loadPure();
  const calls = { upsert: [], statuses: [] };
  const sandbox = {
    Date: fixedDate(FIXED_NOW),
    state: { stateLoaded: true, staleOverdueCleanupDone: false, tasks: [] },
    OVERDUE_LIMIT: 50,
    findOverdueRows: pure.findOverdueRows,
    isStaleZeroOverdueTask: () => false,
    domOrderRows: () => rows.map((row) => ({ ...row })),
    readServiceCenter: () => "sc-test",
    makeOverdueTask: pure.makeOverdueTask,
    send: async (message) => (message.type === "RESOLVE_ORDER_ID_BY_NUMBER"
      ? { ok: true, id: `id-${message.number}` }
      : { ok: true }),
    applyState: () => {},
    setStatus: (text) => calls.statuses.push(String(text)),
    upsertScannedTask: async (task) => { calls.upsert.push(task); return true; }
  };
  vm.runInNewContext(
    CLEANUP_BLOCK + "\n" + OVERDUE_SCAN_BLOCK + "\n;globalThis.__run = scanOverdueOrders;",
    sandbox,
    { filename: TODO_FILE }
  );
  return { run: sandbox.__run, calls };
}

test("ручная кнопка «Просроченные заказы» тоже пропускает заказы старше года", async () => {
  const scanner = loadOverdueScanner([
    { num: "100-001", overdueDays: 3, createdAt: "19.11.2026, 19:47" },
    { num: "100-002", overdueDays: 9, createdAt: "01.01.2024, 10:00" },
    { num: "100-003", overdueDays: 2, createdAt: "не дата" }
  ]);
  await scanner.run();
  assert.deepEqual(Array.from(scanner.calls.upsert, (task) => task.orderRef.num), ["100-001"]);
  assert.match(scanner.calls.statuses.join(" "), /Просроченных заказов: 1/);
});

// ---------- план-график: ровно одна неделя ----------

test("isEnrollmentInPlanWindow: от начала сегодня до конца today+7", () => {
  const { isEnrollmentInPlanWindow, PLAN_WINDOW_DAYS } = loadPure();
  assert.equal(PLAN_WINDOW_DAYS, 7);
  const day = (offset, hour) => {
    const d = new Date(FIXED_NOW);
    d.setDate(d.getDate() + offset);
    d.setHours(hour, 0, 0, 0);
    return d.toISOString();
  };
  assert.equal(isEnrollmentInPlanWindow({ DateBegin: day(0, 0) }, FIXED_NOW), true);
  assert.equal(isEnrollmentInPlanWindow({ DateBegin: day(-1, 23) }, FIXED_NOW), false);
  assert.equal(isEnrollmentInPlanWindow({ DateBegin: day(7, 23) }, FIXED_NOW), true);
  assert.equal(isEnrollmentInPlanWindow({ DateBegin: day(8, 0) }, FIXED_NOW), false);
  assert.equal(isEnrollmentInPlanWindow({ DateBegin: "не дата" }, FIXED_NOW), false);
  assert.equal(isEnrollmentInPlanWindow({}, FIXED_NOW), false);
});

function loadPlanScanner(rows) {
  const pure = loadPure();
  const calls = { messages: [], upsert: [], statuses: [], selected: [] };
  const sandbox = {
    Date: fixedDate(FIXED_NOW),
    state: { busy: false, open: true, tasks: [] },
    PLAN_WINDOW_DAYS: pure.PLAN_WINDOW_DAYS,
    setStatus: (text) => calls.statuses.push(String(text)),
    send: async (message) => {
      calls.messages.push(message);
      if (message.type === "PLAN_ENROLLMENTS") return { ok: true, rows, serviceCenterId: "sc-1" };
      return { ok: true };
    },
    readServiceCenter: () => "sc-1",
    isEnrollmentInPlanWindow: pure.isEnrollmentInPlanWindow,
    makeEnrollmentTasks: pure.makeEnrollmentTasks,
    upsertScannedTask: async (task) => { calls.upsert.push(task); return true; },
    isLegacyPlanTask: pure.isLegacyPlanTask,
    applyState: () => {},
    renderBoard: () => {},
    renderDetail: () => {},
    selectTask: (id) => calls.selected.push(id)
  };
  vm.runInNewContext(
    PLAN_SCAN_BLOCK + "\n;globalThis.__run = scanPlan;",
    sandbox,
    { filename: TODO_FILE }
  );
  return { run: sandbox.__run, calls };
}

test("scanPlan запрашивает daysBack:0/daysAhead:7 и фильтрует ответ до создания задач", () => {
  const enrollment = (id, at) => ({ Id: id, DateBegin: new Date(at).toISOString(), CustomerName: `Клиент ${id}` });
  const rows = [
    enrollment("today", FIXED_NOW),
    enrollment("week", FIXED_NOW + 7 * DAY_MS),
    enrollment("past", FIXED_NOW - 3 * DAY_MS),
    enrollment("far", FIXED_NOW + 60 * DAY_MS),
    { Id: "bad", DateBegin: "не дата", CustomerName: "Битая дата" }
  ];
  const scanner = loadPlanScanner(rows);
  return scanner.run().then(() => {
    assert.deepEqual(JSON.parse(JSON.stringify(scanner.calls.messages[0])),
      { type: "PLAN_ENROLLMENTS", daysBack: 0, daysAhead: 7 });
    assert.deepEqual(Array.from(scanner.calls.upsert, (task) => task.dueAt), [
      new Date(FIXED_NOW).toISOString(),
      new Date(FIXED_NOW + 7 * DAY_MS).toISOString()
    ]);
    assert.match(scanner.calls.statuses.join(" "), /записей 2, задач 2/);
  });
});

test("сканер «План-график: Сегодня» оставляет daysBack:1/daysAhead:1 без изменений", () => {
  const pure = loadPure();
  const calls = { messages: [], upsert: [] };
  const sandbox = {
    Date: fixedDate(FIXED_NOW),
    setStatus: () => {},
    send: async (message) => {
      calls.messages.push(message);
      return message.type === "PLAN_ENROLLMENTS" ? { ok: true, rows: [], serviceCenterId: "sc-1" } : { ok: true };
    },
    readServiceCenter: () => "sc-1",
    localDayKey: (at) => new Date(at).toISOString().slice(0, 10),
    makeEnrollmentTasks: pure.makeEnrollmentTasks,
    upsertScannedTask: async (task) => { calls.upsert.push(task); return true; }
  };
  vm.runInNewContext(TODAY_SCAN_BLOCK + "\n;globalThis.__run = scanTodayPlan;", sandbox, { filename: TODO_FILE });
  return sandbox.__run().then(() => {
    assert.deepEqual(JSON.parse(JSON.stringify(calls.messages[0])),
      { type: "PLAN_ENROLLMENTS", daysBack: 1, daysAhead: 1 });
  });
});

// ---------- общий суточный гейт ----------

function fakeChrome(stamp) {
  const store = {};
  if (stamp !== undefined) store.cfTodoAutoScanAt = stamp;
  const calls = { get: [], set: [] };
  const api = {
    storage: { local: {
      get(key, cb) {
        calls.get.push(key);
        const values = {};
        if (Object.prototype.hasOwnProperty.call(store, key)) values[key] = store[key];
        if (typeof cb === "function") cb(values);
        return Promise.resolve(values);
      },
      set(obj, cb) {
        calls.set.push({ ...obj });
        Object.assign(store, obj);
        if (typeof cb === "function") cb();
        return Promise.resolve();
      }
    } }
  };
  return { api, store, calls };
}

function loadGate(options = {}) {
  const sandbox = { Date: fixedDate(FIXED_NOW) };
  if (options.chrome) sandbox.chrome = options.chrome;
  vm.runInNewContext(
    GATE_BLOCK + "\n;globalThis.__api = { AUTO_SCAN_STAMP_KEY, AUTO_SCAN_INTERVAL_MS, autoScanAllowed };",
    sandbox,
    { filename: TODO_FILE }
  );
  return sandbox.__api;
}

test("гейт: метки нет — разрешаем и пишем cfTodoAutoScanAt = now", async () => {
  const c = fakeChrome();
  const gate = loadGate({ chrome: c.api });
  assert.equal(gate.AUTO_SCAN_STAMP_KEY, "cfTodoAutoScanAt");
  assert.equal(gate.AUTO_SCAN_INTERVAL_MS, 86400000);
  assert.equal(await gate.autoScanAllowed(), true);
  assert.deepEqual(c.calls.get, ["cfTodoAutoScanAt"]);
  assert.deepEqual(c.calls.set, [{ cfTodoAutoScanAt: FIXED_NOW }]);
});

test("гейт: метка 1 час назад блокирует; спустя 25 часов снова разрешает", async () => {
  const fresh = fakeChrome(FIXED_NOW - 3600000);
  assert.equal(await loadGate({ chrome: fresh.api }).autoScanAllowed(), false);
  assert.deepEqual(fresh.calls.set, [], "блокировка не перезаписывает метку");

  const old = fakeChrome(FIXED_NOW - 25 * 3600000);
  assert.equal(await loadGate({ chrome: old.api }).autoScanAllowed(), true);
  assert.deepEqual(old.calls.set, [{ cfTodoAutoScanAt: FIXED_NOW }]);
});

test("гейт: без chrome API не бросает и разрешает (тестовый degrade)", async () => {
  const gate = loadGate();
  assert.equal(await gate.autoScanAllowed(), true);
});

test("гейт: три вызова за одну загрузку читают и пишут метку один раз", async () => {
  const c = fakeChrome();
  const gate = loadGate({ chrome: c.api });
  assert.deepEqual(await Promise.all([
    gate.autoScanAllowed(), gate.autoScanAllowed(), gate.autoScanAllowed()
  ]), [true, true, true]);
  assert.equal(c.calls.get.length, 1);
  assert.equal(c.calls.set.length, 1);
});

function loadAutoScanners(stamp) {
  const c = fakeChrome(stamp);
  const calls = { plan: 0, overdue: 0, today: 0 };
  const sandbox = {
    Date: fixedDate(FIXED_NOW),
    chrome: c.api,
    state: {
      autoScanDone: false, autoScanPromise: null,
      autoOverdueDone: false, autoOverduePromise: null,
      autoTodayDone: false, autoTodayPromise: null
    },
    isOrdersPage: () => true,
    // Guard до входа проверяется отдельно в prelogin-guards.test.mjs; здесь
    // тестируется только суточный гейт, поэтому считаем сессию активной.
    todoAuthed: () => true,
    scanPlan: async () => { calls.plan += 1; },
    scanOverdueOrders: async () => { calls.overdue += 1; },
    scanTodayPlan: async () => { calls.today += 1; }
  };
  vm.runInNewContext(
    GATE_BLOCK + "\n" + MAYBE_SCAN + "\n" + MAYBE_OVERDUE + "\n" + MAYBE_TODAY +
      "\n;globalThis.__api = { maybeAutoScan, maybeAutoOverdueScan, maybeAutoTodayScan };",
    sandbox,
    { filename: TODO_FILE }
  );
  return { api: sandbox.__api, state: sandbox.state, calls, chrome: c };
}

function runAllAuto(harness) {
  return Promise.all([
    harness.api.maybeAutoScan(),
    harness.api.maybeAutoOverdueScan(),
    harness.api.maybeAutoTodayScan()
  ]);
}

test("свежая метка: все три автосканера пропускаются", async () => {
  const h = loadAutoScanners(FIXED_NOW - 3600000);
  await runAllAuto(h);
  assert.deepEqual(h.calls, { plan: 0, overdue: 0, today: 0 });
  assert.deepEqual(h.chrome.calls.set, []);
  assert.equal(h.state.autoScanDone, false);
  assert.equal(h.state.autoOverdueDone, false);
  assert.equal(h.state.autoTodayDone, false);
});

test("метка старше 24 часов: все три автосканера запускаются, метка обновляется один раз", async () => {
  const h = loadAutoScanners(FIXED_NOW - 25 * 3600000);
  await runAllAuto(h);
  assert.deepEqual(h.calls, { plan: 1, overdue: 1, today: 1 });
  assert.deepEqual(h.chrome.calls.set, [{ cfTodoAutoScanAt: FIXED_NOW }]);
  assert.equal(h.state.autoScanDone, true);
  assert.equal(h.state.autoOverdueDone, true);
  assert.equal(h.state.autoTodayDone, true);
});

test("ручные кнопки вызывают сканеры напрямую и не зависят от суточного гейта", () => {
  assert.match(PANEL_CLICK_BLOCK, /case "scan":\s*scanPlan\(\{ manual: true \}\)/);
  assert.match(PANEL_CLICK_BLOCK, /case "scan-overdue":\s*scanOverdueOrders\(\)/);
  assert.match(PANEL_CLICK_BLOCK, /case "scan-today-plan":\s*scanTodayPlan\(\)/);
  assert.doesNotMatch(PANEL_CLICK_BLOCK, /autoScanAllowed|AUTO_SCAN_STAMP_KEY/);
  for (const block of [PLAN_SCAN_BLOCK, OVERDUE_SCAN_BLOCK, TODAY_SCAN_BLOCK]) {
    assert.doesNotMatch(block, /autoScanAllowed|AUTO_SCAN_STAMP_KEY/);
  }
});
