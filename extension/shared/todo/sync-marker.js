// CFMod Todo — синхронизация задач через историю заказа. Чистые функции:
// никаких chrome API, DOM и сетевых вызовов. Формат маркера фиксирован ТЗ:
//   [crmfix-task:v1]{"v":1,"h":"…","orderNum":"…","sc":"…","updatedAt":"ISO",
//                    "status":"todo","priority":"normal","dueAt":null}[/crmfix-task:v1]
// В маркер уходит только хеш канонического payload + статус/срок/приоритет
// и номер заказа с СЦ. Заголовки, заметки, чек-лист и ФИО НЕ передаются.

const TASK_MARKER_START = "[crmfix-task:v1]";
const TASK_MARKER_END = "[/crmfix-task:v1]";
const TASK_MARKER_RE = /\[crmfix-task:v1\][\s\S]*?(?:\[\/crmfix-task:v1\]|$)/g;

const TASK_SYNC_STATUSES = ["todo", "in_progress", "done", "cancelled"];
const TASK_SYNC_PRIORITIES = ["low", "normal", "high"];

// FNV-1a — тот же алгоритм, что в shared/todo/plan.js (стабильный хеш).
function hashString(value) {
  let hash = 0x811c9dc5;
  const src = String(value === null || value === undefined ? "" : value);
  for (let i = 0; i < src.length; i += 1) {
    hash ^= src.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

function syncStr(value, limit = 300) {
  return String(value === null || value === undefined ? "" : value).slice(0, limit);
}

function syncOneOf(value, list, fallback) {
  return list.includes(value) ? value : fallback;
}

function syncIsoOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Канонический payload для хеша: id/num/title/notes/checklist/orderRef. */
function canonicalTaskPayload(task) {
  const src = task && typeof task === "object" && !Array.isArray(task) ? task : {};
  const ref = src.orderRef && typeof src.orderRef === "object" && !Array.isArray(src.orderRef) ? src.orderRef : {};
  const checklist = (Array.isArray(src.checklist) ? src.checklist : []).map((item) => ({
    id: syncStr(item && item.id, 64),
    text: syncStr(item && item.text, 300),
    done: Boolean(item && item.done)
  }));
  return [
    syncStr(src.id, 100),
    syncStr(ref.num || src.orderNum, 64),
    syncStr(src.title, 300),
    syncStr(src.notes, 5000),
    checklist,
    {
      num: syncStr(ref.num, 64),
      id: syncStr(ref.id, 64),
      href: syncStr(ref.href, 300)
    }
  ];
}

/** Стабильный хеш задачи. Совпадает с syncHash локальной задачи агента A. */
function taskHash(task) {
  if (task && typeof task === "object" && typeof task.syncHash === "string" && task.syncHash) {
    return task.syncHash.slice(0, 64);
  }
  return hashString(JSON.stringify(canonicalTaskPayload(task)));
}

/**
 * Запись контракта TODO_SYNC из локальной задачи.
 * Возвращает null, если задача не привязана к заказу (нет номера).
 */
function makeTaskRecord(task, options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const src = task && typeof task === "object" && !Array.isArray(task) ? task : {};
  const ref = src.orderRef && typeof src.orderRef === "object" ? src.orderRef : {};
  const orderNum = syncStr(ref.num || src.orderNum, 64).trim();
  if (!orderNum) return null;

  const scSource = opts.serviceCenterId !== undefined
    ? opts.serviceCenterId
    : (src.serviceCenterId !== undefined ? src.serviceCenterId : "");
  const updatedAt = syncIsoOrNull(src.updatedAt) || syncIsoOrNull(Date.now());

  return {
    orderNum,
    sc: syncStr(scSource, 120),
    updatedAt,
    status: syncOneOf(src.status, TASK_SYNC_STATUSES, "todo"),
    priority: syncOneOf(src.priority, TASK_SYNC_PRIORITIES, "normal"),
    dueAt: syncIsoOrNull(src.dueAt),
    hash: syncStr(taskHash(src), 64)
  };
}

/** Сериализует запись в скрытый маркер. Поля жёстко whitelist'нуты. */
function encodeTaskMarker(record) {
  const src = record && typeof record === "object" ? record : {};
  const payload = {
    v: 1,
    h: syncStr(src.hash || src.h, 64),
    orderNum: syncStr(src.orderNum, 64),
    sc: syncStr(src.sc, 120),
    updatedAt: syncStr(src.updatedAt, 40),
    status: syncOneOf(src.status, TASK_SYNC_STATUSES, "todo"),
    priority: syncOneOf(src.priority, TASK_SYNC_PRIORITIES, "normal"),
    dueAt: syncIsoOrNull(src.dueAt)
  };
  return `${TASK_MARKER_START}${JSON.stringify(payload)}${TASK_MARKER_END}`;
}

/** Разбирает записи из текста комментария; обычные комментарии игнорируются. */
function decodeTaskMarkers(text) {
  const result = [];
  const src = String(text || "");
  let cursor = 0;
  while (cursor < src.length) {
    const from = src.indexOf(TASK_MARKER_START, cursor);
    if (from < 0) break;
    const to = src.indexOf(TASK_MARKER_END, from + TASK_MARKER_START.length);
    if (to < 0) break;
    cursor = to + TASK_MARKER_END.length;
    try {
      const data = JSON.parse(src.slice(from + TASK_MARKER_START.length, to).trim());
      if (!data || !data.h) continue;
      result.push({
        orderNum: syncStr(data.orderNum, 64),
        sc: syncStr(data.sc, 120),
        updatedAt: syncStr(data.updatedAt, 40),
        status: syncOneOf(data.status, TASK_SYNC_STATUSES, "todo"),
        priority: syncOneOf(data.priority, TASK_SYNC_PRIORITIES, "normal"),
        dueAt: syncIsoOrNull(data.dueAt),
        hash: syncStr(data.h, 64)
      });
    } catch (_) {
      /* повреждённый маркер пропускаем */
    }
  }
  return result;
}

/** Убирает служебные маркеры задач из обычного текста комментария. */
function stripTaskMarkers(text) {
  return String(text || "")
    .replace(TASK_MARKER_RE, "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function recordTime(record) {
  const time = new Date(record && record.updatedAt).getTime();
  return Number.isNaN(time) ? 0 : time;
}

/**
 * Дедупликация по hash + sc. При конфликте (один hash и sc) берётся запись
 * с большей updatedAt. Порядок результата стабилен: updatedAt, затем orderNum.
 */
function mergeTaskRecords(...lists) {
  const byKey = new Map();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const record of list) {
      if (!record || !record.hash) continue;
      const key = `${record.hash}::${record.sc || ""}`;
      const prev = byKey.get(key);
      if (!prev || recordTime(record) > recordTime(prev)) byKey.set(key, { ...prev, ...record });
    }
  }
  return [...byKey.values()].sort((a, b) => {
    const delta = recordTime(a) - recordTime(b);
    return delta || String(a.orderNum || "").localeCompare(String(b.orderNum || ""));
  });
}

export {
  TASK_MARKER_START,
  TASK_MARKER_END,
  TASK_MARKER_RE,
  hashString,
  canonicalTaskPayload,
  taskHash,
  makeTaskRecord,
  encodeTaskMarker,
  decodeTaskMarkers,
  stripTaskMarkers,
  mergeTaskRecords
};
