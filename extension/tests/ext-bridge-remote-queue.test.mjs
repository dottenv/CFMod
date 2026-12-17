// EXT-BRIDGE: реальная очередь remote Todo и контракт UPDATE_*.
// Запуск: node --test tests/ext-bridge-remote-queue.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  ackRemoteChanges,
  emptyRemoteOutbox,
  enqueueRemoteChanges,
  failRemotePush,
  nextPushDelay,
  normalizeRemoteChange,
  normalizeRemoteOutbox,
  outboxIsDue,
  takeRemoteBatch
} from "../shared/todo/remote-queue.js";

const background = readFileSync(fileURLToPath(new URL("../background.js", import.meta.url)), "utf8");
const index = readFileSync(fileURLToPath(new URL("../background/index.js", import.meta.url)), "utf8");
const messages = readFileSync(fileURLToPath(new URL("../background/messages.js", import.meta.url)), "utf8");
// Сообщения TODO_* и remote-канала вынесены в доменный обработчик.
const todoHandlers = readFileSync(fileURLToPath(new URL("../background/handlers/todo.js", import.meta.url)), "utf8");
const remote = readFileSync(fileURLToPath(new URL("../background/remote.js", import.meta.url)), "utf8");
const todo = readFileSync(fileURLToPath(new URL("../background/todo.js", import.meta.url)), "utf8");
const updates = readFileSync(fileURLToPath(new URL("../background/updates.js", import.meta.url)), "utf8");
const NOW = "2026-01-01T00:00:00.000Z";
const LATER = "2026-01-01T00:01:00.000Z";

function change(id, at = NOW, op = "upsert") {
  return normalizeRemoteChange({
    op,
    clientId: id,
    clientUpdatedAt: at,
    task: { id, title: `Задача ${id}`, updatedAt: at }
  }, { now: at });
}

test("remote-queue: битые изменения отбрасываются, по clientId остаётся свежее", () => {
  assert.equal(change("a").op, "upsert");
  assert.equal(normalizeRemoteChange(null), null);
  assert.equal(normalizeRemoteChange({ op: "unknown", clientId: "a" }), null);
  const state = normalizeRemoteOutbox({ changes: [change("a", NOW), change("a", LATER, "delete")] });
  assert.equal(state.changes.length, 1);
  assert.equal(state.changes[0].op, "delete");
  assert.equal(state.changes[0].task.deleted, true);
});

test("remote-queue: новая запись сбрасывает backoff, старая сохраняет nextAt", () => {
  let state = failRemotePush(enqueueRemoteChanges(emptyRemoteOutbox(), [change("a")]), { now: 1_000 });
  assert.equal(state.attempts, 1);
  assert.equal(state.nextAt, 1_000 + 10_000);
  assert.equal(outboxIsDue(state, state.nextAt - 1), false);
  assert.equal(outboxIsDue(state, state.nextAt), true);
  state = enqueueRemoteChanges(state, [change("b")]);
  assert.equal(state.attempts, 0);
  assert.equal(state.nextAt, 0);
  assert.equal(state.changes.length, 2);
});

test("remote-queue: пачка отправляется по частям, ack не теряет свежий change", () => {
  const first = change("a", NOW);
  const second = change("b", LATER);
  const state = enqueueRemoteChanges(emptyRemoteOutbox(), [first, second]);
  const { batch, rest } = takeRemoteBatch(state, 1);
  assert.equal(batch.length, 1);
  assert.equal(rest.length, 1);
  const newer = change("a", "2026-01-01T00:02:00.000Z");
  const withNewer = enqueueRemoteChanges(state, [newer]);
  const acked = ackRemoteChanges(withNewer, batch);
  assert.equal(acked.changes.length, 2);
  assert.deepEqual(acked.changes.map((item) => item.clientId).sort(), ["a", "b"]);
  const kept = acked.changes.find((item) => item.clientId === "a");
  assert.equal(kept.clientUpdatedAt, newer.clientUpdatedAt);
});

test("remote-queue: экспоненциальная задержка ограничена пятью минутами", () => {
  assert.equal(nextPushDelay(1), 10_000);
  assert.equal(nextPushDelay(2), 20_000);
  assert.equal(nextPushDelay(3), 40_000);
  assert.equal(nextPushDelay(20), 300_000);
});

test("background: push идёт через очередь, а не fire-and-forget", () => {
  assert.match(remote, /REMOTE_OUTBOX_KEY/);
  assert.match(remote, /async function flushRemotePush/);
  assert.match(remote, /ackRemoteChanges\(outbox, batch\)/);
  assert.match(remote, /failRemotePush\(outbox/);
  assert.doesNotMatch(remote, /Promise\.resolve\(pushRemoteMutation\(change\)\)/);
  assert.match(remote, /const revision = Math\.max\(settings\.lastRevision, Number\(data\.revision\) \|\| 0\)/);
});

test("background: TODO_RESET, suppressRemote и UPDATE_* контракт", () => {
  assert.match(todoHandlers, /queueRemoteDelete\(task, \{ now: deletedAt \}\)/);
  assert.match(todo, /opts\.suppressRemote !== true\) todoEffects\.queueRemoteUpsert/);
  assert.match(todoHandlers, /TODO_SET_STATUS: async \(msg\) => \{[\s\S]*?suppressRemote: msg\.suppressRemote/);
  assert.match(todoHandlers, /TODO_LINK_ORDER: async \(msg\) => \{[\s\S]*?suppressRemote: msg\.suppressRemote/);
  assert.match(messages, /case "UPDATE_STATUS":\s*return \{ ok: true, data: await readUpdateStatus\(\) \};/);
  assert.match(messages, /case "UPDATE_CHECK":/);
  assert.match(messages, /case "UPDATE_APPLY":/);
  assert.match(updates, /options\.confirm !== true/);
});

test("background: SSE-реалтайм через fetch+reader, без EventSource", () => {
  assert.doesNotMatch(remote, /new\s+EventSource/);
  assert.doesNotMatch(remote, /\bEventSource\s*\(/);
  assert.match(remote, /const REMOTE_STREAM_DEBOUNCE_MS = 250;/);
  assert.match(remote, /const REMOTE_STREAM_RECONNECT_MIN_MS = 1000;/);
  assert.match(remote, /const REMOTE_STREAM_RECONNECT_MAX_MS = 15000;/);
  assert.match(remote, /\/api\/stream`/);
  assert.match(remote, /typeof fetch !== "function"/);
  assert.match(remote, /response\.body\.getReader\(\)/);
  assert.match(remote, /parseRemoteStreamBlock\(block\)/);
  assert.match(remote, /event\.event !== "revision"/);
  assert.match(remote, /if \(remoteStreamOpen \|\| typeof fetch !== "function" \|\| !baseUrl\) return false;/);
  assert.match(remote, /if \(remoteStreamOpen && remoteStreamBaseUrl === settings\.baseUrl\) return true;/);
  assert.match(remote, /REMOTE_STREAM_RECONNECT_MIN_MS \* Math\.pow\(2, remoteStreamReconnectAttempt\)/);
  const openBlock = remote.match(/function openRemoteStream\(baseUrl\) \{[\s\S]*?\n\}/);
  const closeBlock = remote.match(/function closeRemoteStream\(\) \{[\s\S]*?\n\}/);
  assert.ok(openBlock, "openRemoteStream должен существовать");
  assert.ok(closeBlock, "closeRemoteStream должен существовать");
  assert.doesNotMatch(openBlock[0], /remoteStreamReconnectAttempt = 0/, "backoff не сбрасывается при каждом reconnect");
  assert.match(closeBlock[0], /remoteStreamReconnectAttempt = 0/);
  assert.match(remote, /function scheduleRemoteStreamReconnect\(\)/);
  assert.match(remote, /async function syncRemoteStream\(\)/);
});

test("background: два alarms — 5 мин health и 0.5 мин silent resync", () => {
  assert.match(index, /const REMOTE_RESYNC_ALARM = "cfmod-remote-resync";/);
  assert.match(index, /chrome\.alarms\.create\(REMOTE_SYNC_ALARM, \{ periodInMinutes: 5, delayInMinutes: 1 \}\)/);
  assert.match(index, /chrome\.alarms\.create\(REMOTE_RESYNC_ALARM, \{ periodInMinutes: 0\.5, delayInMinutes: 0\.5 \}\)/);
  const branch = index.match(/if \(alarm\.name === REMOTE_RESYNC_ALARM\) \{[\s\S]*?\n  \}/);
  assert.ok(branch, "ветка cfmod-remote-resync должна быть в onAlarm");
  assert.match(branch[0], /if \(settings\.enabled\) await pullRemoteTasks\(\);/);
  assert.doesNotMatch(branch[0], /hasCrmfixSession/);
});

test("background: ensureRemoteSync сначала push, потом pull, и поднимает stream", () => {
  const block = remote.match(/async function ensureRemoteSync\(\) \{[\s\S]*?\n\}/);
  assert.ok(block, "ensureRemoteSync должен существовать");
  assert.ok(
    block[0].indexOf("await syncRemoteStream()") < block[0].indexOf("const pushed = await flushRemotePush()") &&
    block[0].indexOf("const pushed = await flushRemotePush()") < block[0].indexOf("const pulled = await pullRemoteTasks()"),
    "порядок: stream → flushRemotePush → pullRemoteTasks"
  );
  assert.match(todoHandlers, /TODO_REMOTE_DISABLE: async \(\) => \{\s*closeRemoteStream\(\);/);
  assert.match(todoHandlers, /TODO_REMOTE_ENABLE: async \(\) => \{[\s\S]*?await syncRemoteStream\(\);/);
});

test("background: REMOTE_TASKS_CHANGED и уведомление только о новых задачах", () => {
  assert.match(remote, /type: "REMOTE_TASKS_CHANGED"/);
  assert.match(remote, /added,[\s\S]*?changed,[\s\S]*?removedIds/);
  assert.match(remote, /await notifyCrmfix\(\{/);
  assert.match(remote, /const REMOTE_NEW_TASK_NOTIFY_LIMIT = 3;/);
  assert.match(remote, /title: "Новая задача в планере"/);
  assert.match(remote, /tag: id/);
  assert.match(remote, /await notifyNewRemoteTasks\(added\)/);
  // Рекламные каналы — отдельные сообщения; в remote-синке их нет.
  const notifyBlock = remote.match(/async function notifyNewRemoteTasks\(tasks\) \{[\s\S]*?\n\}/);
  assert.ok(notifyBlock, "notifyNewRemoteTasks должен существовать");
  assert.doesNotMatch(notifyBlock[0], /SHOW_REMOTE_ADVERT|SHOW_BROADCAST_NOTIFICATION/);
});
