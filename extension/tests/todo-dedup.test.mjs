// Регрессионные тесты двух багов планера:
//   1) ghost-задача «Прозвонить план-график» больше не создаётся;
//   2) повторная загрузка страницы не удваивает задачи.
// Запуск: node --test tests/todo-dedup.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  normalizeTask,
  normalizeTodoState,
  taskIdentityKeys,
  isLegacyAggregateTask
} from "../shared/todo/tasks.js";
import { applyRemoteTask, mergeRemoteTasks } from "../shared/todo/remote-client.js";
import { isLegacyPlanTask } from "../shared/todo/plan-entries.js";

const NOW = 1_700_000_000_000;
const GHOST = {
  id: "plan-graph-abc",
  kind: "system",
  title: "Прозвонить план-график",
  status: "todo",
  priority: "normal",
  source: "plan-graph",
  notes: "Строк плана: 3",
  createdAt: NOW,
  updatedAt: NOW
};

function baseTask(patch = {}) {
  return normalizeTask({
    id: "task-a",
    title: "Новая задача",
    notes: "Заметка пользователя",
    status: "todo",
    priority: "normal",
    kind: "order",
    source: "manual",
    createdAt: NOW,
    updatedAt: NOW,
    ...patch
  }, NOW);
}

function syncTask(id, patch = {}) {
  return {
    id,
    title: "Задача по заказу №123-456",
    notes: "",
    status: "todo",
    priority: "normal",
    kind: "order",
    source: "task-sync",
    orderRef: { num: "123-456" },
    syncHash: "hash-123",
    syncUpdatedAt: "2026-11-19T10:00:00.000Z",
    createdAt: NOW,
    updatedAt: NOW,
    ...patch
  };
}

// ---------- чистые функции ----------

test("normalizeTask: id без id детерминирован и не меняется при повторном чтении", () => {
  const raw = syncTask("");
  delete raw.id;
  const a = normalizeTask(raw, NOW);
  const b = normalizeTask(raw, NOW + 50_000);
  assert.match(a.id, /^task-/);
  assert.equal(a.id, b.id, "один и тот же маркер не должен получать новый id");
  assert.equal(normalizeTask(raw, NOW).id, a.id);
});

test("taskIdentityKeys: id + syncHash/orderNum + planKey", () => {
  const task = baseTask({ syncHash: "h1", planKey: "plan-1", orderRef: { num: "7" } });
  assert.deepEqual(taskIdentityKeys(task), ["id:task-a", "sync:h1|7", "plan:plan-1"]);
});

test("normalizeTodoState схлопывает дубли id и task-sync-копии с разными id", () => {
  const state = normalizeTodoState({
    revision: 3,
    tasks: [
      baseTask({ id: "task-a", status: "in_progress", notes: "правка пользователя" }),
      baseTask({ id: "task-a" }), // дубль после обновления страницы
      syncTask("random-1"),
      syncTask("random-2"), // тот же маркер, другой случайный id из content
      GHOST
    ]
  }, NOW);

  assert.equal(state.tasks.length, 2);
  assert.deepEqual(state.tasks.map((t) => t.id), ["task-a", "random-1"]);
  assert.equal(state.tasks[0].status, "in_progress", "правки пользователя сохраняются");
  assert.equal(state.tasks[0].notes, "правка пользователя");
  assert.equal(state.revision, 3);
  assert.equal(state.tasks.some(isLegacyAggregateTask), false);
  assert.equal(state.tasks.some(isLegacyPlanTask), false);
});

test("normalizeTodoState не создаёт ghost из текста «план-график»", () => {
  const state = normalizeTodoState({
    tasks: [
      normalizeTask({ ...GHOST, id: "enroll-real", title: "Клиент · iPhone" }, NOW),
      GHOST
    ]
  }, NOW);
  assert.equal(state.tasks.length, 1);
  assert.equal(state.tasks[0].title, "Клиент · iPhone");
});

// ---------- remote-канал ----------

test("remote без id: повторный pull не создаёт новые id", () => {
  const raw = { ...syncTask(""), title: "Удалённая задача" };
  delete raw.id;
  const first = applyRemoteTask(raw, { now: NOW });
  const second = applyRemoteTask(raw, { now: NOW + 1000 });
  assert.equal(first.id, second.id);

  // Повтор записи с тем же id (эхо сервера) не создаёт вторую задачу.
  const withId = { ...raw, id: "remote-1" };
  const merged = mergeRemoteTasks([], [withId, { ...withId }], { now: NOW });
  assert.equal(merged.tasks.length, 1);
  assert.equal(merged.applied.length, 1);
  assert.equal(merged.tasks[0].id, "remote-1");
});

// ---------- протокол TODO_* через мок service worker ----------

const listeners = {};
const store = {};

globalThis.chrome = {
  runtime: {
    id: "cfmodtest",
    getURL: (path) => `chrome-extension://cfmodtest/${path}`,
    getManifest: () => ({ version: "1.0.4.0" }),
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
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, items: [] }) });

await import(pathToFileURL(fileURLToPath(new URL("../background.js", import.meta.url))).href);

function ask(message) {
  return new Promise((resolve) => {
    const ret = listeners.message(message, { id: "cfmodtest" }, resolve);
    if (ret !== true) resolve(ret);
  });
}

test("reload дважды: количество задач не растёт, upsert дедуплицирует по id", async () => {
  delete store.todoState;

  const created = await ask({ type: "TODO_UPSERT", task: baseTask({ id: "manual-1" }) });
  assert.equal(created.ok, true);
  assert.equal(created.state.tasks.length, 1);

  // Те же задачи после «перезагрузки страницы»: content читает TODO_LIST
  // и отправляет те же id повторно (авто-сканеры + сохранение вида).
  for (let reload = 0; reload < 2; reload += 1) {
    const list = await ask({ type: "TODO_LIST" });
    assert.equal(list.state.tasks.length, 1);
    const again = await ask({ type: "TODO_UPSERT", task: baseTask({ id: "manual-1" }) });
    assert.equal(again.ok, true);
    assert.equal(again.state.tasks.length, 1);
  }
});

test("applyRemoteSync: гонка с двумя разными id одного маркера не дублирует задачу", async () => {
  delete store.todoState;
  const base = await ask({ type: "TODO_UPSERT", task: baseTask({ id: "manual-1" }) });
  assert.equal(base.state.tasks.length, 1);

  const first = await ask({ type: "TODO_UPSERT", task: syncTask("random-1"), suppressMarker: true });
  assert.equal(first.ok, true);
  assert.equal(first.state.tasks.length, 2);

  // Второй content script (после F5 до loadState) создаёт ту же remote-задачу
  // со случайным id — background обязан обновить существующую, а не вставить копию.
  const second = await ask({ type: "TODO_UPSERT", task: syncTask("random-2"), suppressMarker: true });
  assert.equal(second.ok, true);
  assert.equal(second.state.tasks.length, 2);
  const storedSync = second.state.tasks.find((task) => task.source === "task-sync");
  assert.equal(storedSync.id, "random-1", "исходный id сохраняется");

  for (let reload = 0; reload < 2; reload += 1) {
    const list = await ask({ type: "TODO_LIST" });
    assert.equal(list.state.tasks.length, 2);
  }
});

test("ghost «Прозвонить план-график» не создаётся через TODO_UPSERT", async () => {
  delete store.todoState;
  const rejected = await ask({ type: "TODO_UPSERT", task: GHOST });
  assert.equal(rejected.ok, false);
  assert.deepEqual((await ask({ type: "TODO_LIST" })).state.tasks, []);
  assert.equal(JSON.stringify(store.todoState || {}).includes("Прозвонить план-график"), false);
});

test("TODO_LIST лечит уже существующие дубли и ghost без увеличения revision", async () => {
  store.todoState = {
    v: 1,
    revision: 4,
    tasks: [baseTask({ id: "task-a" }), baseTask({ id: "task-a" }), GHOST],
    view: {}
  };
  const list = await ask({ type: "TODO_LIST" });
  assert.equal(list.state.tasks.length, 1);
  assert.equal(list.state.tasks[0].id, "task-a");
  assert.equal(store.todoState.tasks.length, 1, "storage тоже очищен");
  assert.equal(store.todoState.revision, 4);
});
