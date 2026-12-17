// CFMod Todo — чистый мост к отдельному серверу синхронизации (§3 SPEC).
// Никаких chrome API, fetch, DOM и таймеров: только преобразование форм задачи,
// слияние записей и нормализация настроек. Ответственность за сеть и storage
// лежит на background.js. В этот поток НЕ попадают токены CrmFix, install_id,
// JWT, комментарии заказа и телеметрия stats-бэкенда (127.0.0.1:8000).

import { hashString } from "./tasks.js";

/**
 * Адрес сервера НЕ хардкодится: он приходит из shared/local-web-url.json,
 * куда инсталлятор cfmod-local пишет apiPublicUrl. Пока конфиг пуст или
 * сервер не отвечает, канал остаётся выключенным и работает только локально.
 * auto=true — автоматический режим; явный auto=false означает отказ пользователя.
 */
const REMOTE_DEFAULT_SETTINGS = Object.freeze({
  enabled: false,
  auto: true,
  baseUrl: "",
  lastRevision: 0,
  lastSyncAt: null,
  lastError: null,
  // Один раз отправляем все локальные задачи на сервер: иначе задачи,
  // созданные до включения канала, никогда не появятся в веб-планере.
  initialPushDone: false
});

const REMOTE_STATUSES = ["todo", "in_progress", "done", "cancelled"];
const REMOTE_PRIORITIES = ["low", "normal", "high"];
const REMOTE_KINDS = ["order", "system"];
// "web" приходит из мобильного клиента, локально это обычная ручная задача.
const REMOTE_SOURCES = ["manual", "plan-graph", "plan-graph-today", "overdue-orders", "task-sync", "web"];

function remoteStr(value, limit = 300) {
  return String(value === null || value === undefined ? "" : value).slice(0, limit);
}

function remoteOneOf(value, list, fallback) {
  return list.includes(value) ? value : fallback;
}

/** ISO-строка из ISO/Date/epoch-ms; null для невалидных значений. */
function remoteIsoOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  let time;
  if (value instanceof Date) time = value.getTime();
  else if (typeof value === "number") time = value > 0 ? value : NaN;
  else if (typeof value === "string" || typeof value === "bigint") {
    const numeric = Number(value);
    time = /^\d+$/.test(String(value)) && numeric > 0 ? numeric : new Date(String(value)).getTime();
  } else return null;
  return Number.isFinite(time) && time > 0 ? new Date(time).toISOString() : null;
}

/** epoch-ms из ISO/Date/epoch-ms; 0 для невалидных значений. */
function remoteTime(value) {
  const iso = remoteIsoOrNull(value);
  return iso ? new Date(iso).getTime() : 0;
}

function remoteTaskId(prefix = "task") {
  try {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
      return `${prefix}-${globalThis.crypto.randomUUID()}`;
    }
  } catch (_) {
    /* старый движок — fallback ниже */
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Стабильный id для remote-записи без id. Раньше каждый pull генерировал
 * случайный id, из-за чего одна и та же запись сервера превращалась в новые
 * локальные задачи после обновления страницы.
 */
function stableRemoteTaskId(src) {
  const s = src && typeof src === "object" && !Array.isArray(src) ? src : {};
  const ref = remoteOrderRef(s.orderRef);
  return `task-${hashString(JSON.stringify([
    remoteStr(s.source, 60),
    remoteStr(s.planKey, 120),
    remoteStr(s.syncHash, 64),
    remoteStr(s.title, 300),
    remoteStr(s.notes, 5000),
    ref ? ref.num : "",
    ref ? ref.id : "",
    remoteStr(s.callRef && s.callRef.entityId, 100)
  ]))}`;
}

function remoteChecklist(value) {
  const list = Array.isArray(value) ? value.slice(0, 100) : [];
  const out = [];
  for (const item of list) {
    const text = remoteStr(item && item.text, 300).trim();
    if (!text) continue;
    out.push({
      id: remoteStr(item && item.id, 64) || remoteTaskId("cl"),
      text,
      done: Boolean(item && item.done)
    });
  }
  return out;
}

function remoteOrderRef(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const num = remoteStr(value.num || value.number, 64).trim();
  const id = remoteStr(value.id, 64).trim();
  const href = remoteStr(value.href, 300).trim();
  return num || id ? { num, id, href } : null;
}

/**
 * Локальная задача → Task контракта §3.2 (только whitelist полей).
 * `options.deleted` используется для tombstone при локальном удалении.
 */
function buildRemoteTask(task, options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const src = task && typeof task === "object" && !Array.isArray(task) ? task : {};
  const fallback = remoteIsoOrNull(opts.now) || new Date().toISOString();
  const updatedAt = remoteIsoOrNull(src.updatedAt) || fallback;
  return {
    id: remoteStr(src.id, 100) || stableRemoteTaskId(src),
    title: remoteStr(src.title, 300),
    notes: remoteStr(src.notes, 5000),
    kind: remoteOneOf(src.kind, REMOTE_KINDS, "order"),
    status: remoteOneOf(src.status, REMOTE_STATUSES, "todo"),
    priority: remoteOneOf(src.priority, REMOTE_PRIORITIES, "normal"),
    dueAt: remoteIsoOrNull(src.dueAt),
    checklist: remoteChecklist(src.checklist),
    orderRef: remoteOrderRef(src.orderRef),
    source: remoteOneOf(src.source, REMOTE_SOURCES, "manual"),
    planKey: src.planKey ? remoteStr(src.planKey, 120) : null,
    syncHash: src.syncHash ? remoteStr(src.syncHash, 120) : null,
    syncUpdatedAt: remoteIsoOrNull(src.syncUpdatedAt),
    assignee: src.assignee ? remoteStr(src.assignee, 120) : null,
    createdAt: remoteIsoOrNull(src.createdAt) || updatedAt || fallback,
    updatedAt,
    deleted: opts.deleted === true || src.deleted === true
  };
}

/**
 * Task контракта §3.2 → локальная задача todoState. Tombstone → null.
 * `options.local` помогает сохранить createdAt, если сервер его не прислал;
 * `options.now` делает функцию детерминированной в тестах.
 */
function applyRemoteTask(remote, options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const src = remote && typeof remote === "object" && !Array.isArray(remote) ? remote : null;
  if (!src || src.deleted === true) return null;

  const now = remoteTime(opts.now) || Date.now();
  const local = opts.local && typeof opts.local === "object" && !Array.isArray(opts.local) ? opts.local : null;
  const createdAt = remoteTime(src.createdAt) || remoteTime(local && local.createdAt) || now;
  const updatedAt = remoteTime(src.updatedAt) || now;
  const task = {
    id: remoteStr(src.id, 100) || stableRemoteTaskId(src),
    kind: remoteOneOf(src.kind, REMOTE_KINDS, "order"),
    title: remoteStr(src.title, 300) || "Без названия",
    notes: remoteStr(src.notes, 5000),
    status: remoteOneOf(src.status, REMOTE_STATUSES, "todo"),
    priority: remoteOneOf(src.priority, REMOTE_PRIORITIES, "normal"),
    dueAt: remoteIsoOrNull(src.dueAt),
    checklist: remoteChecklist(src.checklist),
    orderRef: remoteOrderRef(src.orderRef),
    source: remoteOneOf(src.source, REMOTE_SOURCES, "manual"),
    createdAt,
    updatedAt
  };
  const planKey = src.planKey ? remoteStr(src.planKey, 120) : "";
  if (planKey) task.planKey = planKey;
  const syncHash = src.syncHash ? remoteStr(src.syncHash, 120) : "";
  if (syncHash) task.syncHash = syncHash;
  const syncUpdatedAt = remoteIsoOrNull(src.syncUpdatedAt);
  if (syncUpdatedAt) task.syncUpdatedAt = syncUpdatedAt;
  const assignee = src.assignee ? remoteStr(src.assignee, 120) : "";
  if (assignee) task.assignee = assignee;
  return task;
}

function sameRemotePayload(a, b) {
  return JSON.stringify(buildRemoteTask(a)) === JSON.stringify(buildRemoteTask(b));
}

/**
 * Слияние локальных задач и выборки /api/sync. Побеждает больший updatedAt;
 * при равенстве — серверная версия (но идентичные записи пропускаются, чтобы
 * не увеличивать revision из-за собственного эха после push).
 * Возвращает полный список tasks и списки записей, которые надо применить
 * внутренними мутациями с suppressMarker/suppressRemote.
 */
function mergeRemoteTasks(localTasks, remoteTasks, options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const byId = new Map();
  for (const task of Array.isArray(localTasks) ? localTasks : []) {
    if (!task || typeof task !== "object") continue;
    const id = remoteStr(task.id, 100);
    if (id) byId.set(id, task);
  }

  const applied = [];
  const deletedIds = [];
  for (const raw of Array.isArray(remoteTasks) ? remoteTasks : []) {
    if (!raw || typeof raw !== "object") continue;
    const id = remoteStr(raw.id, 100);
    if (!id) continue;
    if (raw.deleted === true) {
      if (byId.has(id)) {
        byId.delete(id);
        deletedIds.push(id);
      }
      continue;
    }
    const local = byId.get(id) || null;
    const next = applyRemoteTask(raw, { local, now: opts.now });
    if (!next) continue;
    if (local) {
      const localTime = remoteTime(local.updatedAt);
      const nextTime = remoteTime(next.updatedAt);
      if (nextTime < localTime) continue;
      if (nextTime === localTime && sameRemotePayload(local, next)) continue;
    }
    byId.set(id, next);
    applied.push(next);
  }
  return { tasks: [...byId.values()], applied, deletedIds };
}

/** Настройки remote-канала: авто-режим, адрес только из конфига инсталлятора. */
function normalizeRemoteSettings(value) {
  const src = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  let baseUrl = remoteStr(src.baseUrl === undefined ? "" : src.baseUrl, 200).trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^\s?#]+$/i.test(baseUrl)) baseUrl = "";
  const lastError = src.lastError ? remoteStr(src.lastError, 300) : null;
  return {
    enabled: src.enabled === true,
    auto: src.auto !== false,
    baseUrl,
    lastRevision: Math.max(0, Math.floor(Number(src.lastRevision) || 0)),
    lastSyncAt: remoteIsoOrNull(src.lastSyncAt),
    lastError,
    initialPushDone: src.initialPushDone === true
  };
}

export {
  REMOTE_DEFAULT_SETTINGS,
  REMOTE_STATUSES,
  REMOTE_PRIORITIES,
  REMOTE_KINDS,
  REMOTE_SOURCES,
  remoteIsoOrNull,
  remoteTime,
  buildRemoteTask,
  applyRemoteTask,
  mergeRemoteTasks,
  normalizeRemoteSettings
};
