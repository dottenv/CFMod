/**
 * Чистая логика merge Todo по API_CONTRACTS.md §1-3.
 * Правила: больший updatedAt побеждает; при равенстве — серверная версия;
 * идентичное эхо не меняет revision; tombstone хранится; идемпотентность по clientId.
 */
import { LIMITS } from "./constants.js";
import { ChangeSchema, TaskSchema } from "./schemas.js";
import { hashValue, HttpError, nowIso, toMs } from "./util.js";

const TASK_KEYS = Object.keys(TaskSchema.shape);

function stableValue(value) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.map(stableValue);
  if (typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = stableValue(value[key]);
    return out;
  }
  return value;
}

/** Канонический отпечаток whitelist-полей задачи. */
export function taskFingerprint(task) {
  return JSON.stringify(TASK_KEYS.map((key) => [key, stableValue(task?.[key])]));
}

export function normalizeChange(raw) {
  const parsed = ChangeSchema.safeParse(raw);
  if (!parsed.success) throw new HttpError(400, "Некорректное изменение sync");
  const task = { ...parsed.data.task };
  if (parsed.data.op === "delete") task.deleted = true;
  return {
    op: parsed.data.op,
    clientId: parsed.data.clientId,
    clientUpdatedAt: parsed.data.clientUpdatedAt,
    task,
    fingerprint: taskFingerprint(task),
    clientKey: hashValue("sync-client", parsed.data.clientId)
  };
}

/**
 * Решение по одному изменению.
 * @param {{change: ReturnType<typeof normalizeChange>, current?: object, seen?: object}} args
 */
export function decideMerge({ change, current, seen }) {
  if (
    seen &&
    seen.clientUpdatedAt === change.clientUpdatedAt &&
    seen.fingerprint === change.fingerprint
  ) {
    return { apply: false, reason: "idempotent" };
  }
  if (!current) return { apply: true, reason: "create" };

  const incomingMs = toMs(change.task.updatedAt);
  const currentMs = toMs(current.task.updatedAt);
  if (incomingMs > currentMs) return { apply: true, reason: "newer" };
  if (incomingMs < currentMs) return { apply: false, reason: "older" };
  if (change.fingerprint === taskFingerprint(current.task)) {
    return { apply: false, reason: "echo" };
  }
  return { apply: false, reason: "server-wins" };
}

/**
 * Применяет пакет изменений к черновику состояния.
 * @returns {{applied:number, changedIds:string[], revision:number}}
 */
export function mergeChanges(draft, rawChanges, { nowMs = Date.now } = {}) {
  const changes = Array.isArray(rawChanges) ? rawChanges : [];
  if (changes.length > LIMITS.syncBatch) throw new HttpError(413, "Слишком много изменений");

  let applied = 0;
  const changedIds = [];
  for (const raw of changes) {
    const change = normalizeChange(raw);
    const current = draft.tasks[change.task.id];
    const seen = draft.appliedClients[change.clientKey];
    const decision = decideMerge({ change, current, seen });

    // Фиксируем факт обработки clientId, даже если изменение проиграло конфликт:
    // повторная доставка того же clientUpdatedAt не должна переигрывать решение.
    draft.appliedClients[change.clientKey] = {
      clientUpdatedAt: change.clientUpdatedAt,
      fingerprint: change.fingerprint
    };
    if (!decision.apply) continue;

    draft.revision += 1;
    draft.tasks[change.task.id] = { task: change.task, revision: draft.revision };
    changedIds.push(change.task.id);
    applied += 1;
  }
  draft.lastSyncAt = nowIso(nowMs());
  return { applied, changedIds, revision: draft.revision };
}

/** Изменённые записи, включая tombstones, для GET/POST /api/sync. */
export function listChangedTasks(state, since = 0, limit = LIMITS.syncBatch) {
  const from = Number.isFinite(Number(since)) ? Number(since) : 0;
  const max = Math.min(Math.max(Number(limit) || LIMITS.syncBatch, 1), LIMITS.syncBatch);
  return Object.values(state.tasks)
    .filter((entry) => entry.revision > from)
    .sort((a, b) => a.revision - b.revision)
    .slice(0, max)
    .map((entry) => entry.task);
}

/** Активные задачи без tombstones для CRUD API. */
export function listActiveTasks(state, { status, q, assignee, limit } = {}) {
  const needle = typeof q === "string" && q.trim() ? q.trim().toLocaleLowerCase() : "";
  let items = Object.values(state.tasks).filter((entry) => !entry.task.deleted);
  if (status) items = items.filter((entry) => entry.task.status === status);
  if (assignee !== undefined) items = items.filter((entry) => entry.task.assignee === assignee);
  if (needle) {
    items = items.filter((entry) =>
      [entry.task.title, entry.task.notes].some((field) =>
        String(field || "").toLocaleLowerCase().includes(needle)
      )
    );
  }
  items.sort((a, b) => b.revision - a.revision);
  const max = Math.min(Math.max(Number(limit) || LIMITS.syncBatch, 1), LIMITS.syncBatch);
  return items.slice(0, max).map((entry) => entry.task);
}
