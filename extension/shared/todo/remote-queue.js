/**
 * Чистая логика очереди push для remote-канала Todo.
 *
 * Модуль не знает о chrome API, fetch и таймерах: background хранит состояние
 * в chrome.storage.local и отвечает за сеть. В очередь попадают только change
 * контракта §2 API_CONTRACTS.md — никаких токенов, заказов и телеметрии.
 */
import { LIMITS } from "../endpoints.js";
import { buildRemoteTask, remoteIsoOrNull } from "./remote-client.js";

export const REMOTE_OUTBOX_KEY = "cfRemoteOutbox";
export const REMOTE_PUSH_BATCH = 20;

const MIN_DELAY_MS = LIMITS.pushBackoffMinMs;
const MAX_DELAY_MS = LIMITS.pushBackoffMaxMs;
const EMPTY_OUTBOX = Object.freeze({ v: 1, changes: Object.freeze([]), attempts: 0, nextAt: 0 });

function stamp(now) {
  return remoteIsoOrNull(now) || new Date().toISOString();
}

function changeIdentity(change) {
  return `${String(change.clientId)}\u0000${String(change.clientUpdatedAt)}`;
}

/** Экспоненциальная задержка повтора: 10 с → 20 с → … → 5 мин. */
export function nextPushDelay(attempt) {
  const n = Math.max(1, Math.floor(Number(attempt) || 1));
  return Math.min(MAX_DELAY_MS, MIN_DELAY_MS * Math.pow(2, n - 1));
}

/** Приводит одну запись к whitelist Change; битые записи отбрасываются. */
export function normalizeRemoteChange(raw, options = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const op = raw.op === "upsert" || raw.op === "delete" ? raw.op : null;
  if (!op) return null;
  const taskRaw = raw.task && typeof raw.task === "object" && !Array.isArray(raw.task) ? raw.task : {};
  const clientUpdatedAt = stamp(raw.clientUpdatedAt === undefined ? stamp(options.now) : raw.clientUpdatedAt);
  const task = buildRemoteTask(
    { ...taskRaw, deleted: op === "delete" },
    { now: clientUpdatedAt }
  );
  const clientId = String(raw.clientId || task.id || "").slice(0, 100);
  if (!clientId) return null;
  return { op, clientId, clientUpdatedAt: task.updatedAt || clientUpdatedAt, task };
}

/**
 * Нормализует сохранённую очередь. Один clientId = одно итоговое состояние:
 * более свежая запись (например, tombstone после офлайн-удаления) побеждает.
 */
export function normalizeRemoteOutbox(value, options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const raw = Array.isArray(value) ? value : (value && typeof value === "object" ? value.changes : null);
  const limit = Math.max(1, Math.floor(Number(opts.limit) || LIMITS.syncBatch));
  const byId = new Map();
  for (const item of Array.isArray(raw) ? raw : []) {
    const change = normalizeRemoteChange(item, { now: opts.now });
    if (!change) continue;
    const prev = byId.get(change.clientId);
    if (!prev || change.clientUpdatedAt >= prev.clientUpdatedAt) byId.set(change.clientId, change);
  }
  const changes = [...byId.values()].slice(-limit);
  const attempts = Math.max(0, Math.floor(Number(value && value.attempts) || 0));
  const nextAt = Math.max(0, Math.floor(Number(value && value.nextAt) || 0));
  return { v: 1, changes, attempts: changes.length ? attempts : 0, nextAt: changes.length ? nextAt : 0 };
}

/** Добавляет изменения и сбрасывает backoff: новая работа может идти сразу. */
export function enqueueRemoteChanges(state, changes, options = {}) {
  const current = normalizeRemoteOutbox(state, options);
  const incoming = normalizeRemoteOutbox({ changes }, options).changes;
  if (!incoming.length) return current;
  return normalizeRemoteOutbox(
    { ...current, changes: [...current.changes, ...incoming], attempts: 0, nextAt: 0 },
    options
  );
}

/** Первая пачка на отправку; остаток сохраняется в очереди. */
export function takeRemoteBatch(state, limit = REMOTE_PUSH_BATCH) {
  const size = Math.max(1, Math.floor(Number(limit) || REMOTE_PUSH_BATCH));
  const changes = Array.isArray(state && state.changes) ? state.changes : [];
  return { batch: changes.slice(0, size), rest: changes.slice(size) };
}

/** Убирает именно отправленные записи; свежий change с тем же id не теряется. */
export function ackRemoteChanges(state, batch) {
  const sent = new Set((Array.isArray(batch) ? batch : []).map(changeIdentity));
  const changes = (Array.isArray(state && state.changes) ? state.changes : [])
    .filter((change) => !sent.has(changeIdentity(change)));
  return normalizeRemoteOutbox({ ...(state || {}), changes, attempts: 0, nextAt: 0 });
}

export function failRemotePush(state, options = {}) {
  const attempt = Math.max(1, Math.floor(Number(state && state.attempts) || 0) + 1);
  const at = Math.max(0, Math.floor(Number(options.now) || Date.now()));
  return {
    ...normalizeRemoteOutbox(state, options),
    attempts: attempt,
    nextAt: at + nextPushDelay(attempt)
  };
}

export function outboxIsDue(state, now = Date.now()) {
  const nextAt = Math.max(0, Number(state && state.nextAt) || 0);
  return !nextAt || Number(now) >= nextAt;
}

export function emptyRemoteOutbox() {
  return { ...EMPTY_OUTBOX, changes: [] };
}
