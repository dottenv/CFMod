// EXT-BRIDGE: реальный SSE-канал remote Todo в MV3 service worker.
// Запуск: node --test tests/ext-bridge-remote-stream.test.mjs
//
// Поднимаем background.js с моком chrome/fetch: EventSource намеренно не
// определяется, поток читается через fetch + response.body.getReader().

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const listeners = {};
const store = {};
const alarmsCreated = [];
const tabQueries = [];
const tabMessages = [];
const notifications = [];
const fetchCalls = [];

let streamController = null;
let streamSignal = null;
let syncResponse = { ok: true, revision: 0, tasks: [] };

function makeStreamResponse(signal) {
  const stream = new ReadableStream({
    start(controller) { streamController = controller; },
    cancel() { streamController = null; }
  });
  return { ok: true, status: 200, body: stream, json: async () => ({}) };
}

globalThis.chrome = {
  runtime: {
    id: "cfmodtest",
    getURL: (path) => `chrome-extension://cfmodtest/${path}`,
    getManifest: () => ({ version: "1.0.7.0" }),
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
      set: async (obj) => { Object.assign(store, obj); },
      remove: async (key) => { delete store[key]; }
    },
    onChanged: { addListener: () => {} }
  },
  alarms: {
    get: async () => null,
    create: async (name, info) => { alarmsCreated.push({ name, ...info }); },
    clear: async () => {},
    onAlarm: { addListener: (fn) => (listeners.alarm = fn) }
  },
  tabs: {
    query: async (info) => { tabQueries.push(info); return [{ id: 7, url: "https://crmfix.ru/orders" }]; },
    sendMessage: async (id, message) => { tabMessages.push({ id, message }); return {}; },
    get: async (id) => ({ id, url: "https://crmfix.ru/orders", windowId: 1 }),
    create: async () => ({ id: 7, url: "https://crmfix.ru/orders", windowId: 1 }),
    update: async () => {},
    remove: async () => {},
    onUpdated: { addListener: () => {} }
  },
  windows: { update: async () => {}, get: async () => ({ focused: true }), create: async () => ({ id: 1 }) },
  scripting: { executeScript: async () => [] },
  notifications: {
    create: async (id, options) => { notifications.push({ id, options }); return id; },
    clear: async () => {},
    onClicked: { addListener: () => {} },
    onButtonClicked: { addListener: () => {} }
  },
  offscreen: { hasDocument: async () => true, create: async () => {} }
};

globalThis.fetch = async (url, init = {}) => {
  const target = String(url);
  fetchCalls.push({ url: target, init });
  if (target.endsWith("shared/local-web-url.json")) {
    return { ok: true, json: async () => ({ apiPublicUrl: "https://local.test" }) };
  }
  if (target.endsWith("/api/health")) {
    return { ok: true, json: async () => ({ ok: true }) };
  }
  if (target.endsWith("/api/stream")) {
    streamSignal = init.signal || null;
    return makeStreamResponse(streamSignal);
  }
  if (target.includes("/api/sync")) {
    if ((init.method || "GET") === "POST") {
      return { ok: true, json: async () => ({ ok: true, revision: syncResponse.revision }) };
    }
    return { ok: true, json: async () => syncResponse };
  }
  return { ok: true, json: async () => ({ ok: true, items: [] }) };
};

const backgroundPath = fileURLToPath(new URL("../background.js", import.meta.url));
await import(pathToFileURL(backgroundPath).href);

function ask(message) {
  return new Promise((resolve) => {
    const ret = listeners.message(message, { id: "cfmodtest" }, resolve);
    if (ret !== true) resolve(ret);
  });
}

async function waitFor(predicate, timeoutMs = 3000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("условие не выполнено за отведённое время");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function streamCalls() {
  return fetchCalls.filter((call) => call.url.endsWith("/api/stream"));
}

test("SSE: один поток, два alarms и ревизия из event: revision", async () => {
  // EventSource в тестовом окружении отсутствует — код не должен его дёргать.
  assert.equal(typeof globalThis.EventSource, "undefined");
  const source = readFileSync(backgroundPath, "utf8");
  assert.doesNotMatch(source, /new\s+EventSource/);

  await waitFor(() => Boolean(streamController && store.cfRemoteSettings && store.cfRemoteSettings.enabled));
  assert.equal(streamCalls().length, 1, "guard: ровно один активный stream");
  assert.equal(streamCalls()[0].init.method, "GET");
  assert.match(streamCalls()[0].init.headers.Accept, /text\/event-stream/);
  assert.ok(alarmsCreated.some((a) => a.name === "cfmod-remote-sync" && a.periodInMinutes === 5));
  assert.ok(alarmsCreated.some((a) => a.name === "cfmod-remote-resync" && a.periodInMinutes === 0.5));

  const encoder = new TextEncoder();
  streamController.enqueue(encoder.encode("event: heartbeat\ndata: {}\n\n"));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(tabMessages.length, 0, "heartbeat не должен дёргать синк");

  syncResponse = {
    ok: true,
    revision: 5,
    tasks: [{
      id: "remote-new",
      title: "Новая удалённая задача",
      dueAt: "2026-11-21T10:00:00.000Z",
      createdAt: "2026-11-20T10:00:00.000Z",
      updatedAt: "2026-11-20T10:00:00.000Z",
      status: "todo",
      priority: "normal",
      kind: "order",
      source: "web"
    }]
  };
  streamController.enqueue(encoder.encode("event: revision\ndata: {\"revision\":5}\n\n"));
  await waitFor(() => notifications.length === 1 && store.cfRemoteSettings.lastRevision === 5, 3000);

  assert.equal(store.todoState.tasks.length, 1);
  assert.equal(store.todoState.tasks[0].id, "remote-new");
  assert.equal(tabMessages.length, 1);
  assert.equal(tabMessages[0].id, 7);
  assert.equal(tabMessages[0].message.type, "REMOTE_TASKS_CHANGED");
  assert.deepEqual(tabMessages[0].message.added.map((task) => task.id), ["remote-new"]);
  assert.deepEqual(tabMessages[0].message.changed, []);
  assert.deepEqual(tabMessages[0].message.removedIds, []);
  assert.deepEqual(tabQueries[0], { url: ["https://crmfix.ru/*", "https://*.crmfix.ru/*"] });

  assert.equal(notifications[0].id, "cfmod-task-remote-new");
  assert.equal(notifications[0].options.title, "Новая задача в планере");
  assert.equal(notifications[0].options.tag, "remote-new");
  assert.match(notifications[0].options.message, /Новая удалённая задача/);
  assert.match(notifications[0].options.message, /21\.11\.2026/);

  // Новая ревизия без новых задач: уведомление не дублируется, сообщение
  // с пустым набором изменений не рассылается.
  syncResponse = { ok: true, revision: 6, tasks: [] };
  streamController.enqueue(encoder.encode("event: revision\ndata: {\"revision\":6}\n\n"));
  await waitFor(() => store.cfRemoteSettings.lastRevision === 6, 3000);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(notifications.length, 1);
  assert.equal(tabMessages.length, 1);
});

test("SSE: disable закрывает поток и не переоткрывает его", async () => {
  const before = streamCalls().length;
  const disabled = await ask({ type: "TODO_REMOTE_DISABLE" });
  assert.equal(disabled.ok, true);
  assert.equal(disabled.settings.enabled, false);
  assert.equal(disabled.settings.auto, false);
  assert.ok(streamSignal && typeof streamSignal.aborted === "boolean");
  assert.equal(streamSignal.aborted, true);

  // Будильник короткого опроса при выключенном канале ничего не дёргает.
  const syncBefore = fetchCalls.filter((call) => call.url.includes("/api/sync?")).length;
  await listeners.alarm({ name: "cfmod-remote-resync" });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(fetchCalls.filter((call) => call.url.includes("/api/sync?")).length, syncBefore);

  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.equal(streamCalls().length, before, "reconnect-таймер должен быть снят");
});
