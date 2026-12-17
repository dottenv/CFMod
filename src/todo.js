/** CRUD и sync Todo. Все мутации идут через один revision/merge. */
import { LIMITS } from "./constants.js";
import { StatusSchema, SyncPostSchema, TaskSchema } from "./schemas.js";
import { listActiveTasks, listChangedTasks, mergeChanges } from "./merge.js";
import { HttpError, newId, nowIso } from "./util.js";

function makeTask(input = {}, nowMs = Date.now()) {
  const iso = nowIso(nowMs);
  const candidate = {
    id: typeof input.id === "string" && input.id ? input.id : `task-${newId()}`,
    title: input.title ?? "Новая задача",
    notes: input.notes ?? "",
    kind: input.kind ?? "system",
    status: input.status ?? "todo",
    priority: input.priority ?? "normal",
    dueAt: input.dueAt ?? null,
    checklist: input.checklist ?? [],
    orderRef: input.orderRef ?? null,
    source: input.source ?? "web",
    planKey: input.planKey ?? null,
    syncHash: input.syncHash ?? null,
    syncUpdatedAt: input.syncUpdatedAt ?? null,
    assignee: input.assignee ?? null,
    createdAt: input.createdAt ?? iso,
    updatedAt: iso,
    deleted: false
  };
  const parsed = TaskSchema.safeParse(candidate);
  if (!parsed.success) throw new HttpError(400, "Некорректная задача");
  return parsed.data;
}

function storeTask(draft, task, events) {
  draft.revision += 1;
  draft.tasks[task.id] = { task, revision: draft.revision };
  events.push({ type: "revision", payload: { revision: draft.revision } });
  return task;
}

/** Готовые и отменённые задачи живут сутки с последнего изменения. */
export function isExpiredCompletedTask(task, nowMs) {
  if (!task || (task.status !== "done" && task.status !== "cancelled")) return false;
  const stamp = Date.parse(task.updatedAt);
  if (Number.isNaN(stamp)) return false;
  return nowMs - stamp >= LIMITS.completedTaskTtlMs;
}

/**
 * Автоочистка: просроченные готовые задачи уходят в tombstone, чтобы клиенты
 * удалили их и у себя через /api/sync.
 */
function purgeExpiredTasks(draft, events, nowMs) {
  let purged = 0;
  for (const entry of Object.values(draft.tasks)) {
    if (!isExpiredCompletedTask(entry?.task, nowMs)) continue;
    storeTask(draft, { ...entry.task, deleted: true, updatedAt: nowIso(nowMs) }, events);
    purged += 1;
  }
  return purged;
}

export function createTodoService({ store, now = Date.now } = {}) {
  /** Чистка запускается только при наличии просроченных задач: без лишней записи. */
  async function purgeExpired() {
    const nowMs = now();
    const state = await store.read();
    const hasExpired = Object.values(state.tasks).some((entry) =>
      isExpiredCompletedTask(entry?.task, nowMs)
    );
    if (!hasExpired) return 0;
    const result = await store.update((draft, events) => ({
      purged: purgeExpiredTasks(draft, events, nowMs)
    }));
    return result.purged;
  }

  async function getSync({ since = 0, limit = LIMITS.syncBatch } = {}) {
    await purgeExpired();
    const state = await store.read();
    const effectiveLimit = Math.min(
      Math.max(Number(limit) || LIMITS.syncBatch, 1),
      LIMITS.syncBatch
    );
    return {
      ok: true,
      tasks: listChangedTasks(state, since, effectiveLimit),
      revision: state.revision,
      limit: effectiveLimit
    };
  }

  async function postSync(body) {
    const parsed = SyncPostSchema.safeParse(body);
    if (!parsed.success) throw new HttpError(400, "Некорректный запрос sync");
    const sinceValue = parsed.data.since ?? -1;
    return store.update((draft, events) => {
      purgeExpiredTasks(draft, events, now());
      const before = draft.revision;
      const result = mergeChanges(draft, parsed.data.changes, { nowMs: now });
      if (draft.revision !== before) {
        events.push({ type: "revision", payload: { revision: draft.revision } });
      } else {
        draft.lastSyncAt = nowIso(now());
      }
      const from = parsed.data.since === undefined ? before : sinceValue;
      return {
        ok: true,
        revision: draft.revision,
        applied: result.applied,
        changedIds: result.changedIds,
        changedTasks: result.changedIds.map((id) => draft.tasks[id]?.task).filter(Boolean),
        tasks: listChangedTasks(draft, from, LIMITS.syncBatch)
      };
    });
  }

  async function listTasks(filters = {}) {
    await purgeExpired();
    const state = await store.read();
    return { ok: true, tasks: listActiveTasks(state, filters) };
  }

  async function createTask(input) {
    const task = makeTask(input, now());
    return store.update((draft, events) => {
      storeTask(draft, task, events);
      return { ok: true, task, revision: draft.revision };
    });
  }

  async function patchTask(id, patch) {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      throw new HttpError(400, "Некорректные поля задачи");
    }
    return store.update((draft, events) => {
      const current = draft.tasks[id];
      if (!current || current.task.deleted) throw new HttpError(404, "Задача не найдена");
      // Неизвестные поля игнорируются схемой TaskSchema, как и в /api/sync.
      const candidate = { ...current.task, ...patch, id, updatedAt: nowIso(now()) };
      const parsed = TaskSchema.safeParse(candidate);
      if (!parsed.success) throw new HttpError(400, "Некорректные поля задачи");
      const task = storeTask(draft, parsed.data, events);
      return { ok: true, task, revision: draft.revision };
    });
  }

  async function deleteTask(id) {
    return store.update((draft, events) => {
      const current = draft.tasks[id];
      if (!current) throw new HttpError(404, "Задача не найдена");
      if (current.task.deleted) return { ok: true, task: current.task, revision: draft.revision };
      const task = { ...current.task, deleted: true, updatedAt: nowIso(now()) };
      storeTask(draft, task, events);
      return { ok: true, task, revision: draft.revision };
    });
  }

  async function setStatus(id, rawStatus) {
    const parsed = StatusSchema.safeParse(rawStatus);
    if (!parsed.success) throw new HttpError(400, "Некорректный статус");
    return store.update((draft, events) => {
      const current = draft.tasks[id];
      if (!current || current.task.deleted) throw new HttpError(404, "Задача не найдена");
      const task = { ...current.task, status: parsed.data, updatedAt: nowIso(now()) };
      storeTask(draft, task, events);
      return { ok: true, task, revision: draft.revision };
    });
  }

  return { getSync, postSync, listTasks, createTask, patchTask, deleteTask, setStatus };
}
