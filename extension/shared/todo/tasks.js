// CFMod Todo — чистые функции работы с локальными задачами.
// Никаких chrome API, DOM и сетевых вызовов: этот файл используется
// и в background, и в Node-тестах, и (в виде зеркала) в content/todo.js.

const TODO_STATUSES = ["todo", "in_progress", "done", "cancelled"];
const TODO_STATUS_LABELS = {
  todo: "Очередь",
  in_progress: "В работе",
  done: "Готово",
  cancelled: "Отменено"
};
const TODO_PRIORITIES = ["low", "normal", "high"];
const TODO_PRIORITY_LABELS = { low: "Низкий", normal: "Обычный", high: "Высокий" };
const TODO_KINDS = ["order", "system"];
const TODO_SOURCES = ["manual", "plan-graph", "plan-graph-today", "overdue-orders", "task-sync", "web"];
const DEFAULT_TODO_VIEW = {
  filter: "all",
  groupBy: "status",
  sort: "updated",
  boardMode: true,
  showComments: false
};

function todoStr(value, limit = 300) {
  return String(value === null || value === undefined ? "" : value).slice(0, limit);
}

function todoOneOf(value, list, fallback) {
  return list.includes(value) ? value : fallback;
}

function todoIsoOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function makeTaskId(prefix = "task") {
  try {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
      return `${prefix}-${globalThis.crypto.randomUUID()}`;
    }
  } catch (_) {
    /* старый движок — fallback ниже */
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// FNV-1a — тот же алгоритм, что в plan.js и sync-marker.js. Нужен здесь,
// чтобы не тянуть циклический импорт: plan.js импортирует этот модуль.
function hashString(value) {
  let hash = 0x811c9dc5;
  const src = String(value === null || value === undefined ? "" : value);
  for (let i = 0; i < src.length; i += 1) {
    hash ^= src.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

/**
 * Стабильный id для задачи, у которой id не пришел извне. Раньше здесь
 * вызывался makeTaskId() (случайный UUID): один и тот же маркер истории
 * заказа / remote-запись получали новый id при каждом чтении, и повторный
 * upsert создавал копию. Детерминированный id делает повтор идемпотентным.
 */
function stableTaskId(src) {
  const ref = src.orderRef && typeof src.orderRef === "object" && !Array.isArray(src.orderRef) ? src.orderRef : {};
  const call = src.callRef && typeof src.callRef === "object" && !Array.isArray(src.callRef) ? src.callRef : {};
  return `task-${hashString(JSON.stringify([
    todoStr(src.source, 60),
    todoStr(src.planKey, 120),
    todoStr(src.syncHash, 64),
    todoStr(src.title, 300),
    todoStr(src.notes, 5000),
    todoStr(ref.num || ref.number, 64),
    todoStr(ref.id, 64),
    todoStr(call.entityId, 100)
  ]))}`;
}

/**
 * Ключи идентичности задачи: id + стабильные внешние ключи. По ним
 * дедуплицируются и normalizeTodoState, и TODO_UPSERT в background.
 */
function taskIdentityKeys(task) {
  if (!task || typeof task !== "object") return [];
  const keys = [];
  const id = todoStr(task.id, 100);
  if (id) keys.push(`id:${id}`);
  const ref = task.orderRef && typeof task.orderRef === "object" && !Array.isArray(task.orderRef) ? task.orderRef : {};
  const orderNum = todoStr(ref.num || ref.number, 64).trim();
  const syncHash = todoStr(task.syncHash, 64).trim();
  if (syncHash) keys.push(`sync:${syncHash}|${orderNum}`);
  const planKey = todoStr(task.planKey, 120).trim();
  if (planKey) keys.push(`plan:${planKey}`);
  return keys;
}

/** Старая aggregate-задача «Прозвонить план-график» — больше не создаётся. */
function isLegacyAggregateTask(task) {
  if (!task || typeof task !== "object") return false;
  return task.source === "plan-graph" &&
    todoStr(task.title, 300).trim().toLowerCase() === "прозвонить план-график" &&
    /^plan-graph-/.test(todoStr(task.id, 100));
}

function makeChecklistId() {
  return makeTaskId("cl");
}

function normalizeStatus(value, fallback = "todo") {
  return todoOneOf(value, TODO_STATUSES, fallback);
}

function normalizePriority(value, fallback = "normal") {
  return todoOneOf(value, TODO_PRIORITIES, fallback);
}

function normalizeKind(value, fallback = "order") {
  return todoOneOf(value, TODO_KINDS, fallback);
}

function normalizeSource(value, fallback = "manual") {
  return todoOneOf(value, TODO_SOURCES, fallback);
}

function normalizeOrderRef(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const num = todoStr(value.num || value.number, 64).trim();
  const id = todoStr(value.id, 64).trim();
  const href = todoStr(value.href, 300).trim();
  return num || id ? { num, id, href } : null;
}

function normalizeCallRef(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entityId = todoStr(value.entityId || value.id, 100).trim();
  if (!entityId) return null;
  return {
    entityId,
    entityType: todoStr(value.entityType || "Enrollment", 60).trim() || "Enrollment",
    phone: todoStr(value.phone || value.customerPhone, 40).trim(),
    customerName: todoStr(value.customerName, 120).trim()
  };
}

function normalizeChecklist(value) {
  const list = Array.isArray(value) ? value.slice(0, 100) : [];
  const out = [];
  for (const item of list) {
    const text = todoStr(item && item.text, 300).trim();
    if (!text) continue;
    out.push({
      id: todoStr(item && item.id, 64) || makeChecklistId(),
      text,
      done: Boolean(item && item.done)
    });
  }
  return out;
}

function normalizeView(value) {
  const src = value && typeof value === "object" ? value : {};
  return {
    filter: todoOneOf(src.filter, ["all", "order", "system"], DEFAULT_TODO_VIEW.filter),
    groupBy: todoOneOf(src.groupBy, ["status"], DEFAULT_TODO_VIEW.groupBy),
    sort: todoOneOf(src.sort, ["updated", "title", "due"], DEFAULT_TODO_VIEW.sort),
    boardMode: src.boardMode === undefined ? DEFAULT_TODO_VIEW.boardMode : Boolean(src.boardMode),
    showComments: src.showComments === undefined ? DEFAULT_TODO_VIEW.showComments : Boolean(src.showComments)
  };
}

function normalizeTask(input, now = Date.now()) {
  const src = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const createdAt = Number(src.createdAt) > 0 ? Number(src.createdAt) : now;
  const updatedAt = Number(src.updatedAt) > 0 ? Number(src.updatedAt) : now;
  const task = {
    id: todoStr(src.id, 100) || stableTaskId(src),
    kind: normalizeKind(src.kind),
    title: todoStr(src.title, 300) || "Без названия",
    notes: todoStr(src.notes, 5000),
    status: normalizeStatus(src.status),
    priority: normalizePriority(src.priority),
    dueAt: todoIsoOrNull(src.dueAt),
    checklist: normalizeChecklist(src.checklist),
    orderRef: normalizeOrderRef(src.orderRef),
    source: normalizeSource(src.source),
    createdAt,
    updatedAt
  };
  if (src.planKey) task.planKey = todoStr(src.planKey, 120);
  // Ссылка на реальную телефонию CrmFix. Только локальное хранилище:
  // в маркер истории заказа и в remote-синк не попадает.
  const callRef = normalizeCallRef(src.callRef);
  if (callRef) task.callRef = callRef;
  // Служебные поля синхронизации через историю заказа: только локальное хранилище.
  if (src.syncHash) task.syncHash = todoStr(src.syncHash, 120);
  if (src.syncUpdatedAt) task.syncUpdatedAt = todoStr(src.syncUpdatedAt, 40);
  // Исполнитель приходит только из remote-канала §3.2; в маркер не попадает.
  if (src.assignee) task.assignee = todoStr(src.assignee, 120);
  return task;
}

/** Сколько хранить выполненные/отменённые задачи, прежде чем удалить. */
const COMPLETED_TASK_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function isCompletedTask(task) {
  return Boolean(task) && (task.status === "done" || task.status === "cancelled");
}

function completedAtMs(task) {
  const updated = Number(task && task.updatedAt) || 0;
  const created = Number(task && task.createdAt) || 0;
  return Math.max(updated, created);
}

/**
 * Чистка готовых задач: done/cancelled старше ttl удаляются, остальные
 * остаются как есть. Возвращает и удалённые записи, чтобы background успел
 * отправить remote-delete до записи нового состояния.
 */
function pruneCompletedTasks(tasks, now = Date.now(), ttlMs = COMPLETED_TASK_TTL_MS) {
  const list = Array.isArray(tasks) ? tasks : [];
  const current = Number(now) || Date.now();
  const ttl = Number(ttlMs) > 0 ? Number(ttlMs) : COMPLETED_TASK_TTL_MS;
  const kept = [];
  const removed = [];
  for (const task of list) {
    if (isCompletedTask(task) && current - completedAtMs(task) >= ttl) removed.push(task);
    else kept.push(task);
  }
  return { tasks: kept, removed };
}

function normalizeTodoState(stored, now = Date.now()) {
  const src = stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
  // Нормализация не должна ни создавать ghost-задачу, ни размножать копии:
  // дубли одного id/SyncHash/planKey схлопываются, legacy-агрегат отбрасывается.
  const tasks = [];
  const seen = new Set();
  for (const raw of Array.isArray(src.tasks) ? src.tasks : []) {
    const task = normalizeTask(raw, now);
    if (isLegacyAggregateTask(task)) continue;
    const keys = taskIdentityKeys(task);
    if (keys.length && keys.some((key) => seen.has(key))) continue;
    for (const key of keys) seen.add(key);
    tasks.push(task);
  }
  return {
    v: 1,
    revision: Math.max(0, Number(src.revision) || 0),
    tasks,
    view: normalizeView(src.view)
  };
}

function canTransition(from, to) {
  return TODO_STATUSES.includes(from) && TODO_STATUSES.includes(to) && from !== to;
}

function transitionStatus(task, status, now = Date.now()) {
  const next = normalizeStatus(status, null);
  if (!next || !task) return task || null;
  return normalizeTask({ ...task, status: next, updatedAt: now }, now);
}

export {
  TODO_STATUSES, TODO_STATUS_LABELS, TODO_PRIORITIES, TODO_PRIORITY_LABELS,
  TODO_KINDS, TODO_SOURCES, DEFAULT_TODO_VIEW,
  hashString, makeTaskId, makeChecklistId, stableTaskId, taskIdentityKeys, isLegacyAggregateTask,
  normalizeStatus, normalizePriority,
  normalizeKind, normalizeSource, normalizeOrderRef, normalizeCallRef, normalizeChecklist,
  normalizeView, normalizeTask, normalizeTodoState, canTransition, transitionStatus,
  COMPLETED_TASK_TTL_MS, isCompletedTask, pruneCompletedTasks
};
