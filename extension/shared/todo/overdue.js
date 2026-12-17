// CFMod Todo — просроченные заказы из колонки «Просрочка (Дни)» на /orders.
// Чистые функции: никаких chrome API, DOM и сетевых вызовов.
import { normalizeTask } from "./tasks.js";
import { hashString, localDayKey } from "./plan.js";

const OVERDUE_SOURCE = "overdue-orders";
const OVERDUE_LIMIT = 50;
const ORDER_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;

function readDays(value) {
  if (typeof value === "number") return Number.isFinite(value) ? Math.floor(value) : 0;
  const text = String(value === null || value === undefined ? "" : value).trim();
  const match = text.match(/\d+/);
  if (!match) return 0;
  // «-2» и «-2 дн.» — отрицательное значение; «- 2» уже не минус, а дефис.
  return /^-\d/.test(text) ? -Number(match[0]) : Number(match[0]);
}

/** Дата создания заказа: «19.11.2026, 19:47», ISO или NaN для мусора. */
function parseOrderCreatedAt(value) {
  const text = String(value === null || value === undefined ? "" : value).trim();
  if (!text) return NaN;
  const match = text.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:,\s*(\d{1,2}):(\d{2}))?$/);
  if (match) {
    return new Date(
      Number(match[3]), Number(match[2]) - 1, Number(match[1]),
      Number(match[4] || 0), Number(match[5] || 0)
    ).getTime();
  }
  // Кроме русского формата принимаем только ISO-подобную дату, иначе
  // Date.parse в разных движках разбирает «19/11/2026» по-своему.
  if (!/^\d{4}-\d{2}-\d{2}/.test(text)) return NaN;
  const iso = Date.parse(text);
  return Number.isFinite(iso) ? iso : NaN;
}

/** Заказ не старше года: старые и нераспарсенные даты сканеры отбрасывают. */
function isRecentOrder(row, now = Date.now()) {
  const at = parseOrderCreatedAt(row && row.createdAt);
  if (!Number.isFinite(at)) return false;
  return now - at <= ORDER_MAX_AGE_MS;
}

function rowDays(row) {
  if (!row || typeof row !== "object") return 0;
  if (row.overdueDays !== undefined) return readDays(row.overdueDays);
  if (row.days !== undefined) return readDays(row.days);
  if (row.daysOverdue !== undefined) return readDays(row.daysOverdue);
  return readDays(row.overdue);
}

function findOverdueRows(rows, limit = OVERDUE_LIMIT, options = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const max = Number(limit) > 0 ? Number(limit) : OVERDUE_LIMIT;
  const opts = options && typeof options === "object" ? options : {};
  const requireCreatedAt = opts.requireCreatedAt === true;
  const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  const seen = new Set();
  const out = [];
  for (const row of list) {
    if (out.length >= max) break;
    if (!row || typeof row !== "object") continue;
    const days = rowDays(row);
    const num = String(row.num || row.number || "").replace(/[\s\u00a0\u200b]/g, "").trim();
    if (days <= 0 || !num || seen.has(num)) continue;
    if (requireCreatedAt && !isRecentOrder(row, now)) continue;
    seen.add(num);
    out.push({
      ...row,
      num,
      overdueDays: days,
      id: String(row.id || ""),
      href: String(row.href || ""),
      label: String(row.label || "").replace(/\s+/g, " ").trim().slice(0, 90)
    });
  }
  return out;
}

function makeOverdueTask(row, options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  const source = row && typeof row === "object" ? row : {};
  const days = Number(opts.days) > 0 ? Math.floor(Number(opts.days)) : rowDays(source);
  const num = String(source.num || source.number || "").replace(/[\s\u00a0\u200b]/g, "").trim();
  if (!num || days <= 0) return null;
  const serviceCenterId = String(opts.serviceCenterId || source.serviceCenterId || "default");
  const planKey = `overdue-${hashString(JSON.stringify([num, days, serviceCenterId, localDayKey(now)]))}`;
  const id = `overdue-${hashString(`${num}|${serviceCenterId}`)}`;

  // Срок из строки можно использовать только если он ещё не прошёл.
  let dueAt = null;
  if (source.dueAt) {
    const due = new Date(source.dueAt);
    if (!Number.isNaN(due.getTime()) && due.getTime() >= now) dueAt = due.toISOString();
  }

  return normalizeTask({
    id,
    kind: "order",
    title: `Просроченный заказ №${num} · ${days === 1 ? "1 дн." : `${days} дн.`}`,
    notes: `Просрочка ${days} дн. по данным колонки «Просрочка (Дни)»`,
    status: "todo",
    priority: "normal",
    dueAt,
    checklist: [{
      id: `cl-${hashString(`${id}-check`)}`,
      text: `Уточнить причину просрочки по заказу №${num}`,
      done: false
    }],
    orderRef: {
      num,
      id: String(opts.id || source.id || ""),
      href: String(source.href || "")
    },
    source: OVERDUE_SOURCE,
    planKey,
    createdAt: Number(source.createdAt) > 0 ? Number(source.createdAt) : now,
    updatedAt: now
  }, now);
}

// Мусор сканера: задача overdue-orders с нулевой/отрицательной просрочкой.
// Ручные и синхронизированные задачи не трогаем, даже если в заметке «0 дн.».
const STALE_OVERDUE_NOTES_RE = /просроч[^\s:]*\s*:?\s*(-?\d+)\s*(?:дн\.?|дней|день)|(-?\d+)\s*(?:дн\.?|дней|день)\s*просроч/i;
const STALE_OVERDUE_TITLE_RE = /просроченн\S*\s+заказ[^\n]*?(-?\d+)\s*(?:дн\.?|дней|день)/i;

function isStaleZeroOverdueTask(task) {
  if (!task || typeof task !== "object") return false;
  if (task.source !== OVERDUE_SOURCE) return false;
  const notes = String(task.notes || "").match(STALE_OVERDUE_NOTES_RE);
  if (notes) return Number(notes[1] === undefined ? notes[2] : notes[1]) <= 0;
  const title = String(task.title || "").match(STALE_OVERDUE_TITLE_RE);
  return Boolean(title && Number(title[1]) <= 0);
}

export {
  OVERDUE_SOURCE, OVERDUE_LIMIT, ORDER_MAX_AGE_MS,
  readDays, rowDays, parseOrderCreatedAt, isRecentOrder,
  findOverdueRows, makeOverdueTask, isStaleZeroOverdueTask
};
