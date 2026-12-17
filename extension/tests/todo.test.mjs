// Тесты локального планера CFMod Todo.
// Запуск: node --test crmfix-extension/tests/todo.test.mjs
//
// Чистые модули проверяются без chrome API; отдельный блок поднимает service
// worker с моком chrome и проверяет протокол TODO_* целиком.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  TODO_STATUSES,
  DEFAULT_TODO_VIEW,
  makeTaskId,
  normalizeTask,
  normalizeTodoState,
  normalizeView,
  pruneCompletedTasks,
  COMPLETED_TASK_TTL_MS,
  canTransition,
  fuzzyScore,
  fuzzySearch,
  filterTasks,
  groupTasksByStatus,
  sortTasks,
  findPlanLines,
  scanPlanSources,
  findTodayPlanEntries,
  makeTodayPlanTask,
  findOverdueRows,
  makeOverdueTask,
  serviceCenterKey,
  validateTask,
  validateView
} from "../shared/todo/index.js";
import {
  REMOTE_DEFAULT_SETTINGS,
  buildRemoteTask,
  applyRemoteTask,
  mergeRemoteTasks,
  normalizeRemoteSettings
} from "../shared/todo/remote-client.js";

const NOW = 1_700_000_000_000;

function sampleTask(patch = {}) {
  return normalizeTask({
    id: "task-1",
    title: "Прозвонить клиента",
    notes: "Заметка",
    status: "todo",
    priority: "normal",
    kind: "order",
    orderRef: { num: "123-456", id: "id-1", href: "/orders/id-1" },
    dueAt: "2026-11-20T10:00:00.000Z",
    checklist: [{ id: "cl-1", text: "Позвонить", done: false }],
    source: "manual",
    createdAt: NOW - 1000,
    updatedAt: NOW - 1000,
    ...patch
  }, NOW);
}

test("makeTaskId возвращает уникальные строковые id", () => {
  const a = makeTaskId();
  const b = makeTaskId("cl");
  assert.match(a, /^task-/);
  assert.match(b, /^cl-/);
  assert.notEqual(a, makeTaskId());
});

test("normalizeTask ограничивает длины и приводит перечисления", () => {
  const task = normalizeTask({
    title: "x".repeat(500),
    notes: "y".repeat(6000),
    status: "unknown",
    priority: "urgent",
    kind: "other",
    source: "telegram",
    dueAt: "не дата",
    checklist: Array.from({ length: 150 }, (_, i) => ({ text: `п${i}` }))
  }, NOW);

  assert.equal(task.title.length, 300);
  assert.equal(task.notes.length, 5000);
  assert.equal(task.status, "todo");
  assert.equal(task.priority, "normal");
  assert.equal(task.kind, "order");
  assert.equal(task.source, "manual");
  assert.equal(task.dueAt, null);
  assert.equal(task.checklist.length, 100);
  assert.equal(typeof task.id, "string");
  assert.ok(task.id.length > 0);
});

test("normalizeTask сохраняет валидный ISO и ссылку на заказ", () => {
  const task = sampleTask();
  assert.equal(task.dueAt, "2026-11-20T10:00:00.000Z");
  assert.deepEqual(task.orderRef, { num: "123-456", id: "id-1", href: "/orders/id-1" });
  assert.equal(task.checklist[0].done, false);
});

test("normalizeTodoState восстанавливает v/revision/tasks/view", () => {
  const state = normalizeTodoState({
    v: 99,
    revision: 7,
    tasks: [sampleTask()],
    view: { filter: "system", boardMode: false, unknown: 1 }
  }, NOW);

  assert.equal(state.v, 1);
  assert.equal(state.revision, 7);
  assert.equal(state.tasks.length, 1);
  assert.deepEqual(state.view, {
    filter: "system",
    groupBy: "status",
    sort: "updated",
    boardMode: false,
    showComments: false
  });
  assert.deepEqual(normalizeView(null), DEFAULT_TODO_VIEW);
});

test("pruneCompletedTasks удаляет только старые done/cancelled", () => {
  const now = NOW;
  const tasks = [
    { id: "done-old", status: "done", updatedAt: now - COMPLETED_TASK_TTL_MS - 1 },
    { id: "done-fresh", status: "done", updatedAt: now - 1000 },
    { id: "cancelled-old", status: "cancelled", updatedAt: now - COMPLETED_TASK_TTL_MS - 5 },
    { id: "todo-old", status: "todo", updatedAt: now - COMPLETED_TASK_TTL_MS - 5 },
    { id: "progress", status: "in_progress", updatedAt: now - COMPLETED_TASK_TTL_MS - 5 }
  ];
  const result = pruneCompletedTasks(tasks, now);
  assert.deepEqual(result.removed.map((task) => task.id), ["done-old", "cancelled-old"]);
  assert.deepEqual(result.tasks.map((task) => task.id), ["done-fresh", "todo-old", "progress"]);
  // Свой TTL тоже поддерживается.
  assert.equal(pruneCompletedTasks(tasks, now, 10).removed.length, 3);
});

test("canTransition разрешает смену статуса, но не одинаковый статус", () => {
  for (const status of TODO_STATUSES) assert.equal(canTransition("todo", status), status !== "todo");
  assert.equal(canTransition("unknown", "done"), false);
});

test("fuzzyScore и fuzzySearch находят резиновые совпадения", () => {
  assert.ok(fuzzyScore("123456", "Заказ №123-456") > 0);
  assert.ok(fuzzyScore("плнграфик", "ПЛАН-ГРАФИК") > 0);
  assert.equal(fuzzyScore("zzzz", "Заказ 123"), -1);
  assert.equal(fuzzyScore("", "что угодно"), 0);

  const rows = [
    { id: 1, label: "Заказ №12-34" },
    { id: 2, label: "Заказ №99-00" },
    { id: 3, label: "План-график" }
  ];
  assert.deepEqual(fuzzySearch(rows, "1234", (row) => row.label).map((r) => r.id), [1]);
  assert.equal(fuzzySearch(rows, "", (row) => row.label).length, 3);
});

test("filterTasks/groupTasksByStatus/sortTasks работают вместе", () => {
  const tasks = [
    sampleTask({ id: "a", status: "todo", title: "Альфа", updatedAt: 10 }),
    sampleTask({ id: "b", status: "in_progress", title: "Бета", updatedAt: 30, orderRef: null, kind: "system" }),
    sampleTask({ id: "c", status: "done", title: "Гамма", updatedAt: 20, orderRef: { num: "9-9" } })
  ];

  assert.deepEqual(filterTasks(tasks, { filter: "order" }).map((t) => t.id), ["a", "c"]);
  assert.deepEqual(filterTasks(tasks, { filter: "system" }).map((t) => t.id), ["b"]);
  assert.deepEqual(filterTasks(tasks, { status: "done" }).map((t) => t.id), ["c"]);
  assert.deepEqual(filterTasks(tasks, { query: "9-9" }).map((t) => t.id), ["c"]);

  const groups = groupTasksByStatus(tasks);
  assert.deepEqual(Object.keys(groups), TODO_STATUSES);
  assert.equal(groups.todo.length, 1);
  assert.deepEqual(sortTasks(tasks, "updated").map((t) => t.id), ["b", "c", "a"]);
  assert.deepEqual(sortTasks(tasks, "title").map((t) => t.id), ["a", "b", "c"]);
});

test("сканер план-графика разбирает текст, но не создаёт ghost-задачу", async () => {
  const sources = [
    "Здесь лежит план-график на ноябрь\nОбычная строка\nПЛАН ГРАФИК ремонтов",
    "Ссылка: план-график.pdf"
  ];
  const lines = scanPlanSources(sources, 10);
  assert.ok(lines.length >= 2);
  assert.ok(lines.some((line) => /план[-\s]?график/i.test(line)));
  assert.deepEqual(findPlanLines(["нет признаков"], 10), []);

  // Фабрика aggregate-задачи «Прозвонить план-график» удалена полностью:
  // её не должно быть ни в general-индексе, ни в исходнике модуля плана.
  const todoIndex = await import("../shared/todo/index.js");
  assert.equal(todoIndex.ensurePlanTask, undefined);
  assert.equal(todoIndex.makePlanTaskId, undefined);
  assert.equal(todoIndex.PLAN_TITLE, undefined);
});

test("план «Сегодня»: разбор блока, дедупликация и пустой блок", () => {
  const sources = [
    [
      "План-график на неделю",
      "Сегодня",
      "1. Позвонить клиенту Иванову",
      "- Подготовить смету",
      "Завтра",
      "Отправить документы"
    ].join("\n"),
    "План-график\nна сегодня: Согласовать график\nПозвонить клиенту Иванову"
  ];
  assert.deepEqual(findTodayPlanEntries(sources, 10), [
    "Позвонить клиенту Иванову",
    "Подготовить смету",
    "Согласовать график"
  ]);
  assert.deepEqual(findTodayPlanEntries(["План-график\nСегодня\nЗавтра\nЛюбая строка"], 10), []);
  assert.deepEqual(findTodayPlanEntries([], 10), []);
  assert.deepEqual(findTodayPlanEntries("Today: Проверить заказ", 10), ["Проверить заказ"]);
});

test("план «Сегодня»: задача на строку со стабильным planKey", () => {
  const options = { serviceCenterId: "sc-1", now: NOW };
  const first = makeTodayPlanTask("Позвонить клиенту", options);
  const same = makeTodayPlanTask({ text: "Позвонить клиенту" }, options);

  assert.equal(first.kind, "system");
  assert.equal(first.source, "plan-graph-today");
  assert.equal(first.title, "Позвонить клиенту");
  assert.equal(first.id, same.id);
  assert.equal(first.planKey, same.planKey);
  assert.notEqual(first.planKey, makeTodayPlanTask("Позвонить клиенту", { serviceCenterId: "sc-2", now: NOW }).planKey);
  assert.notEqual(first.planKey, makeTodayPlanTask("Позвонить клиенту", { serviceCenterId: "sc-1", now: NOW + 2 * 86400000 }).planKey);
  assert.equal(normalizeTask(first).source, "plan-graph-today");
  assert.equal(makeTodayPlanTask("x".repeat(200), options).title.length, 80);
});

test("просрочки: берём только days>0 и не дублируем заказы", () => {
  const rows = [
    { num: "123-456", overdueDays: 3, href: "/orders/a" },
    { num: "000-111", overdueDays: 0 },
    { num: "222-333", days: "12 дн." },
    { num: "444-555", overdueDays: -2 },
    { num: "", overdueDays: 5 },
    { num: "555-666", overdue: "7" },
    { num: "123-456", overdueDays: 9 }
  ];
  const found = findOverdueRows(rows, 50);
  assert.deepEqual(found.map((row) => [row.num, row.overdueDays]), [
    ["123-456", 3],
    ["222-333", 12],
    ["555-666", 7]
  ]);
  assert.deepEqual(findOverdueRows([{ num: "1-1", overdueDays: 0 }]), []);
});

test("просрочки: отдельная задача с устойчивым planKey", () => {
  const row = { num: "123-456", overdueDays: 3, href: "/orders/a", id: "", dueAt: "2020-01-01T00:00:00.000Z" };
  const options = { serviceCenterId: "sc-1", now: NOW, days: 3 };
  const first = makeOverdueTask(row, options);
  const same = makeOverdueTask(row, options);

  assert.equal(first.kind, "order");
  assert.equal(first.source, "overdue-orders");
  assert.equal(first.title, "Просроченный заказ №123-456 · 3 дн.");
  assert.equal(first.dueAt, null, "просрочку не переносим в прошлое");
  assert.deepEqual(first.orderRef, { num: "123-456", id: "", href: "/orders/a" });
  assert.equal(first.id, same.id);
  assert.equal(first.planKey, same.planKey);
  assert.notEqual(first.planKey, makeOverdueTask(row, { ...options, serviceCenterId: "sc-2" }).planKey);
  assert.notEqual(first.planKey, makeOverdueTask(row, { ...options, now: NOW + 2 * 86400000 }).planKey);
  assert.equal(normalizeTask(first).source, "overdue-orders");
});

test("нормализация сохраняет служебные поля синхронизации задач", () => {
  const task = normalizeTask({
    ...sampleTask(),
    source: "task-sync",
    syncHash: "abc123",
    syncUpdatedAt: "2026-11-19T10:00:00.000Z"
  }, NOW);
  assert.equal(task.source, "task-sync");
  assert.equal(task.syncHash, "abc123");
  assert.equal(task.syncUpdatedAt, "2026-11-19T10:00:00.000Z");
});

test("serviceCenterKey достаёт Id сервисного центра из ключей localStorage", () => {
  assert.equal(
    serviceCenterKey({ keys: ["ORDERS_CONTROL_LAST_OPENING_DAY_abc-123"], host: "crmfix.ru" }),
    "abc-123"
  );
  assert.equal(serviceCenterKey({ keys: [], host: "crmfix.ru" }), "crmfix.ru");
});

test("валидация отвергает некорректные задачи и настройки вида", () => {
  assert.equal(validateTask(sampleTask()), null);
  assert.match(validateTask({ ...sampleTask(), title: "x".repeat(301) }), /Заголовок/);
  assert.match(validateTask({ ...sampleTask(), notes: "x".repeat(5001) }), /Заметки/);
  assert.match(validateTask({ ...sampleTask(), status: "unknown" }), /статус/);
  assert.match(validateTask({ ...sampleTask(), priority: "urgent" }), /приоритет/);
  assert.match(validateTask({ ...sampleTask(), dueAt: "bogus" }), /срок/);
  assert.match(validateTask({ ...sampleTask(), checklist: Array(101).fill({ text: "x" }) }), /Чек-лист/);
  assert.match(validateTask({ id: 5, title: "", status: "todo", priority: "normal", kind: "order" }), /id/);

  assert.equal(validateView({ filter: "all", boardMode: true }), null);
  assert.match(validateView({ filter: "all", sort: "unknown" }), /sort/);
  assert.match(validateView({ boardMode: "yes" }), /доски/);
});

// ---------- чистый remote-client: отдельный канал §3, без chrome/fetch ----------

test("remote-client — чистый модуль без chrome API и сетевых вызовов", () => {
  const source = readFileSync(
    fileURLToPath(new URL("../shared/todo/remote-client.js", import.meta.url)),
    "utf8"
  );
  assert.doesNotMatch(source, /\bchrome\s*\./);
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /\bdocument\s*\./);
  assert.doesNotMatch(source, /\bwindow\s*\./);
});

test("normalizeRemoteSettings — авто-режим, адрес только из конфига инсталлятора", () => {
  const expected = {
    enabled: false,
    auto: true,
    baseUrl: "",
    lastRevision: 0,
    lastSyncAt: null,
    lastError: null,
    initialPushDone: false
  };
  assert.deepEqual(normalizeRemoteSettings(null), expected);
  assert.deepEqual(REMOTE_DEFAULT_SETTINGS, normalizeRemoteSettings(undefined));
  // Первичная отправка выполняется один раз и переживает перезапуск воркера.
  assert.equal(normalizeRemoteSettings({ initialPushDone: true }).initialPushDone, true);
  assert.equal(normalizeRemoteSettings({ initialPushDone: "true" }).initialPushDone, false);
});

test("normalizeRemoteSettings — чистит URL, ревизию и ошибку; auto=false — ручной отказ", () => {
  assert.deepEqual(normalizeRemoteSettings({
    enabled: "true",
    auto: false,
    baseUrl: "https://sync.example.test///",
    lastRevision: -5,
    lastSyncAt: "bogus",
    lastError: "x".repeat(500)
  }), {
    enabled: false,
    auto: false,
    baseUrl: "https://sync.example.test",
    lastRevision: 0,
    lastSyncAt: null,
    lastError: "x".repeat(300),
    initialPushDone: false
  });
  // Нет зафиксированного адреса — нет и синхронизации (dev-сборка с пустым конфигом).
  assert.equal(normalizeRemoteSettings({ baseUrl: "javascript:alert(1)" }).baseUrl, "");
  assert.equal(normalizeRemoteSettings({ baseUrl: "https://example.com/api" }).baseUrl, "https://example.com/api");
  assert.equal(normalizeRemoteSettings({ lastRevision: 12.9 }).lastRevision, 12);
  assert.equal(normalizeRemoteSettings({ lastSyncAt: "2026-11-19T10:00:00Z" }).lastSyncAt, "2026-11-19T10:00:00.000Z");
});

test("buildRemoteTask — только whitelist §3.2 и ISO-времена", () => {
  const remote = buildRemoteTask(sampleTask({ assignee: "Иванов И.И." }), { now: "2026-11-19T10:00:00.000Z" });
  assert.deepEqual(Object.keys(remote).sort(), [
    "assignee", "checklist", "createdAt", "deleted", "dueAt", "id", "kind", "notes",
    "orderRef", "planKey", "priority", "source", "status", "syncHash", "syncUpdatedAt",
    "title", "updatedAt"
  ].sort());
  assert.equal(remote.id, "task-1");
  assert.equal(remote.title, "Прозвонить клиента");
  assert.equal(remote.assignee, "Иванов И.И.");
  assert.deepEqual(remote.orderRef, { num: "123-456", id: "id-1", href: "/orders/id-1" });
  assert.equal(remote.deleted, false);
  assert.match(remote.createdAt, /^\d{4}-\d\d-\d\dT/);
  assert.match(remote.updatedAt, /^\d{4}-\d\d-\d\dT/);
  assert.equal(remote.dueAt, "2026-11-20T10:00:00.000Z");
  assert.ok(!JSON.stringify(remote).match(/install_id|token|jwt|comment/i), "в задаче нет секретов и комментариев");
});

test("buildRemoteTask — tombstone и ограничение чек-листа", () => {
  const remote = buildRemoteTask({
    id: "task-del",
    checklist: Array.from({ length: 150 }, (_, i) => ({ text: `п${i}`, done: true }))
  }, { deleted: true, now: "2026-11-19T10:00:00.000Z" });
  assert.equal(remote.deleted, true);
  assert.equal(remote.status, "todo");
  assert.equal(remote.kind, "order");
  assert.equal(remote.title, "");
  assert.equal(remote.notes, "");
  assert.equal(remote.checklist.length, 100);
});

test("applyRemoteTask — ISO → локальная задача, tombstone → null", () => {
  const remote = buildRemoteTask(sampleTask({ source: "web", assignee: "Петров" }), {
    now: "2026-11-19T10:00:00.000Z"
  });
  const local = applyRemoteTask(remote, { now: NOW });
  assert.equal(local.id, "task-1");
  assert.equal(local.title, "Прозвонить клиента");
  assert.equal(local.source, "web");
  assert.equal(local.assignee, "Петров");
  assert.equal(local.updatedAt, new Date(remote.updatedAt).getTime());
  assert.equal(local.createdAt, new Date(remote.createdAt).getTime());
  assert.equal(local.deleted, undefined);
  assert.equal(applyRemoteTask({ id: "x", deleted: true }, { now: NOW }), null);
  assert.equal(applyRemoteTask(null), null);
});

test("mergeRemoteTasks — применяет новое, пропускает эхо и обрабатывает tombstone", () => {
  const local = sampleTask({ id: "a", updatedAt: NOW });
  const echo = buildRemoteTask(local, { now: "2026-11-19T10:00:00.000Z" });
  const newer = { ...echo, title: "Новый заголовок", updatedAt: "2026-11-19T11:00:00.000Z" };
  const older = { ...echo, title: "Старый заголовок", updatedAt: "2020-01-01T00:00:00.000Z" };

  const merged = mergeRemoteTasks([local], [echo, older, newer, { id: "a", deleted: true }], { now: NOW });
  assert.deepEqual(merged.applied.map((task) => task.title), ["Новый заголовок"]);
  assert.deepEqual(merged.deletedIds, ["a"]);
  assert.deepEqual(merged.tasks, []);

  const withoutDelete = mergeRemoteTasks([local], [echo, older, newer], { now: NOW });
  assert.equal(withoutDelete.applied.length, 1);
  assert.equal(withoutDelete.tasks[0].title, "Новый заголовок");
  assert.equal(withoutDelete.tasks[0].updatedAt, new Date(newer.updatedAt).getTime());
});

test("mergeRemoteTasks — при равном updatedAt серверная версия побеждает", () => {
  const local = sampleTask({ id: "a", updatedAt: NOW });
  const echo = buildRemoteTask(local, { now: new Date(NOW).toISOString() });
  const changed = { ...echo, priority: "high" };

  const same = mergeRemoteTasks([local], [echo], { now: NOW });
  assert.equal(same.applied.length, 0, "идентичное эхо не увеличивает revision");

  const conflict = mergeRemoteTasks([local], [changed], { now: NOW });
  assert.equal(conflict.applied.length, 1);
  assert.equal(conflict.tasks[0].priority, "high");
});

test("build → apply сохраняет поля задачи при круговороте через API", () => {
  const original = sampleTask({ id: "round-trip", notes: "Важно", assignee: "Сидов" });
  const remote = buildRemoteTask(original, { now: "2026-11-19T10:00:00.000Z" });
  const restored = applyRemoteTask(remote, { now: NOW });
  assert.equal(restored.title, original.title);
  assert.equal(restored.notes, original.notes);
  assert.deepEqual(restored.checklist, original.checklist);
  assert.deepEqual(restored.orderRef, original.orderRef);
  assert.equal(restored.assignee, "Сидов");
  assert.equal(validateTask(restored), null);
});

// ---------- протокол TODO_* через мок service worker ----------

const listeners = {};
const store = {};

globalThis.chrome = {
  runtime: {
    id: "cfmodtest",
    getURL: (path) => `chrome-extension://cfmodtest/${path}`,
    getManifest: () => ({ version: "1.0.4.0", version_name: "1.0.4.0 CFMod" }),
    onStartup: { addListener: (fn) => (listeners.startup = fn) },
    onInstalled: { addListener: (fn) => (listeners.installed = fn) },
    onMessage: { addListener: (fn) => (listeners.message = fn) },
    sendMessage: async () => ({ ok: true })
  },
  storage: {
    local: {
      get: async (keys) => {
        const out = {};
        if (keys && typeof keys === "object") {
          for (const [key, fallback] of Object.entries(keys)) {
            if (!(key in store)) out[key] = fallback;
          }
        }
        return { ...store, ...out };
      },
      set: async (obj) => { Object.assign(store, obj); }
    },
    onChanged: { addListener: () => {} }
  },
  alarms: {
    get: async () => null,
    create: async () => {},
    clear: async () => {},
    onAlarm: { addListener: (fn) => (listeners.alarm = fn) }
  },
  tabs: {
    query: async () => [],
    get: async (id) => ({ id, url: "https://crmfix.ru/orders", windowId: 1 }),
    create: async () => ({ id: 1, url: "https://crmfix.ru/orders", windowId: 1 }),
    sendMessage: async () => ({}),
    update: async () => {},
    remove: async () => {},
    onUpdated: { addListener: () => {} }
  },
  windows: {
    update: async () => {},
    get: async (id) => ({ id, focused: true }),
    create: async () => ({ id: 1 })
  },
  scripting: { executeScript: async () => [] },
  notifications: {
    create: async () => "n1",
    clear: async () => {},
    onClicked: { addListener: () => {} },
    onButtonClicked: { addListener: () => {} }
  },
  offscreen: { hasDocument: async () => true, create: async () => {} }
};
// Успешный ответ отключает длинные retry-таймеры backend-client'а в тестах.
globalThis.fetch = async () => ({
  ok: true,
  status: 200,
  json: async () => ({ ok: true, items: [] })
});

const backgroundPath = fileURLToPath(new URL("../background.js", import.meta.url));
await import(pathToFileURL(backgroundPath).href);

function ask(message) {
  return new Promise((resolve) => {
    const ret = listeners.message(message, { id: "cfmodtest" }, resolve);
    if (ret !== true) resolve(ret);
  });
}

test("GET_STATE отдаёт настройки по умолчанию и не падает на DEFAULT_SETTINGS", async () => {
  delete store.settings;
  const res = await ask({ type: "GET_STATE" });
  assert.equal(res.ok, true);
  assert.equal(typeof res.settings, "object");
  assert.ok(res.settings.daysBack > 0, "настройки по умолчанию не подставились");
  assert.deepEqual(res.pendingUnknownParts, []);
});

test("TODO_*: полный локальный цикл без telemetry", async () => {
  delete store.todoState;

  const empty = await ask({ type: "TODO_LIST" });
  assert.equal(empty.ok, true);
  assert.equal(empty.state.v, 1);
  assert.equal(empty.revision, 0);
  assert.deepEqual(empty.state.tasks, []);
  assert.deepEqual(empty.state.view, DEFAULT_TODO_VIEW);

  const created = await ask({ type: "TODO_UPSERT", task: sampleTask({ id: "task-a" }) });
  assert.equal(created.ok, true);
  assert.equal(created.revision, 1);
  assert.equal(created.task.id, "task-a");
  assert.equal(created.state.tasks.length, 1);

  const bad = await ask({ type: "TODO_UPSERT", task: { ...sampleTask(), status: "bogus" } });
  assert.equal(bad.ok, false);
  assert.equal(store.todoState.revision, 1, "невалидная мутация не увеличивает revision");

  const view = await ask({ type: "TODO_UPSERT", view: { showComments: true, filter: "order" } });
  assert.equal(view.ok, true);
  assert.equal(view.revision, 2);
  assert.equal(view.state.view.showComments, true);
  assert.equal(view.state.view.filter, "order");

  const status = await ask({ type: "TODO_SET_STATUS", id: "task-a", status: "in_progress" });
  assert.equal(status.ok, true);
  assert.equal(status.revision, 3);
  assert.equal(status.task.status, "in_progress");

  const linked = await ask({
    type: "TODO_LINK_ORDER",
    id: "task-a",
    orderRef: { num: "777-888", id: "order-id", href: "/orders/order-id" }
  });
  assert.equal(linked.ok, true);
  assert.equal(linked.revision, 4);
  assert.equal(linked.task.kind, "order");
  assert.equal(linked.task.orderRef.num, "777-888");

  const noConfirm = await ask({ type: "TODO_RESET" });
  assert.equal(noConfirm.ok, false);
  assert.equal(store.todoState.revision, 4);

  const reset = await ask({ type: "TODO_RESET", confirm: true });
  assert.equal(reset.ok, true);
  assert.equal(reset.revision, 5);
  assert.deepEqual(reset.state.tasks, []);
  assert.deepEqual(reset.state.view, DEFAULT_TODO_VIEW);

  const missing = await ask({ type: "TODO_DELETE", id: "task-a" });
  assert.equal(missing.ok, false);

  const added = await ask({ type: "TODO_UPSERT", task: sampleTask({ id: "task-b" }) });
  assert.equal(added.ok, true);
  const deleted = await ask({ type: "TODO_DELETE", id: "task-b" });
  assert.equal(deleted.ok, true);
  assert.equal(deleted.revision, 7);
  assert.deepEqual(deleted.state.tasks, []);

  assert.ok(!JSON.stringify(store.todoState).includes("queueEvent"));
});

// ---------- UI планера: remote-синк без ручных кнопок ----------

const todoContent = readFileSync(fileURLToPath(new URL("../content/todo.js", import.meta.url)), "utf8");

test("content/todo: в remote-строке только статус, без кнопки и чекбокса", () => {
  assert.doesNotMatch(todoContent, /data-act="remote-sync"/);
  assert.doesNotMatch(todoContent, /data-role="remote-enabled"/);
  assert.doesNotMatch(todoContent, /applyRemoteSettings/);
  assert.match(todoContent, /data-role="remote-status"/);
  assert.match(todoContent, /Авто · подключено/);
  assert.match(todoContent, /Авто · локальный режим/);
  assert.match(todoContent, /data-act="remote-panel"/);
});

test("content/todo: REMOTE_TASKS_CHANGED перечитывает состояние и показывает toast", () => {
  assert.match(todoContent, /type !== "REMOTE_TASKS_CHANGED"/);
  assert.match(todoContent, /chrome\.runtime\.onMessage\.addListener/);
  assert.match(todoContent, /await loadState\(\);/);
  assert.match(todoContent, /await loadRemoteStatus\(\);/);
  assert.match(todoContent, /window\.__cfToast\.show\(text, \{ type: "info", duration: 2400 \}\)/);
});

test("content/todo: visibilitychange обновляет статус и тихий pull с троттлем 5 с", () => {
  assert.match(todoContent, /document\.addEventListener\("visibilitychange"/);
  assert.match(todoContent, /now - state\.lastRemotePullAt < 5000/);
  assert.match(todoContent, /syncRemoteNow\(\{ silent: true \}\)/);
});

test("content/todo: карточка задачи имеет select исполнителя из справочника", () => {
  assert.match(todoContent, /id="cf-todo-assignee"/);
  assert.match(todoContent, /data-field="assignee"/);
  assert.match(todoContent, /TODO_ASSIGNEES/);
  assert.match(todoContent, /loadAssignees/);
});
