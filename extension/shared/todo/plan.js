// CFMod Todo — сканер план-графика. Чистые функции разбора и стабильного ключа.
import { normalizeTask, makeChecklistId } from "./tasks.js";

const PLAN_RE = /план[-\s]?график/i;
// Aggregate-задача «Прозвонить план-график» УДАЛЕНА: её создавал старый
// DOM-сканер при каждом обновлении страницы. Реальные задачи приходят из
// /odata/enrollments (plan-entries.js → makeEnrollmentTasks). Никакий код
// не должен больше конструировать эту задачу.

function findPlanLines(text, limit = 30) {
  const rows = String(text || "").split(/\r?\n/);
  const seen = new Set();
  const out = [];
  for (const raw of rows) {
    const line = raw.replace(/\s+/g, " ").trim();
    if (line.length < 5 || line.length > 300 || !PLAN_RE.test(line)) continue;
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(line);
    if (out.length >= limit) break;
  }
  return out;
}

function scanPlanSources(sources, limit = 30) {
  const rows = Array.isArray(sources) ? sources : [];
  const seen = new Set();
  const out = [];
  for (const source of rows) {
    for (const line of findPlanLines(source, limit)) {
      const key = line.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(line);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

function hashString(value) {
  let hash = 0x811c9dc5;
  const src = String(value === null || value === undefined ? "" : value);
  for (let i = 0; i < src.length; i += 1) {
    hash ^= src.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

// Блок «Сегодня» внутри план-графика: заголовок сам в задачи не попадает.
const TODAY_HEADER_RE = /^\s*(?:[•*\u2013\u2014-]\s*)?(?:(?:план(?:[-\s]?график)?\s*)?(?:на\s+)?)?(?:сегодня|today)(?=\s|$|:|\.|,)\s*[:\-–—.]?\s*(.*)$/i;
const TODAY_END_RE = /^\s*(?:[•*\u2013\u2014-]\s*)?(?:завтра|tomorrow|послезавтра|на\s+неделю|неделя|week|итого|total|план(?:[-\s]?график)?)\s*(?::|$|\s)/i;
const TODAY_SOURCE = "plan-graph-today";

function localDayKey(now = Date.now()) {
  const value = Number(now) > 0 ? Number(now) : Date.now();
  const date = new Date(value);
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0")
  ].join("-");
}

function todayEntryText(raw) {
  return String(raw === null || raw === undefined ? "" : raw)
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[•*\u2013\u2014\-\s]+/, "")
    .replace(/^\d+[.)]\s*/, "")
    .trim()
    .slice(0, 300);
}

function findTodayPlanEntries(sources, limit = 50) {
  const rows = Array.isArray(sources) ? sources : [sources];
  const max = Number(limit) > 0 ? Number(limit) : 50;
  const seen = new Set();
  const out = [];
  let inToday = false;
  for (const rawSource of rows) {
    if (out.length >= max) break;
    const source = typeof rawSource === "string"
      ? rawSource
      : rawSource && typeof rawSource === "object"
        ? String(rawSource.text || rawSource.innerText || rawSource.label || "")
        : String(rawSource === null || rawSource === undefined ? "" : rawSource);
    for (const raw of source.split(/\r?\n/)) {
      if (out.length >= max) break;
      const line = String(raw).replace(/\s+/g, " ").trim();
      const header = line.match(TODAY_HEADER_RE);
      if (header) {
        inToday = true;
        const inline = todayEntryText(header[1]);
        if (inline.length >= 4 && !TODAY_END_RE.test(inline) && !seen.has(inline.toLowerCase())) {
          seen.add(inline.toLowerCase());
          out.push(inline);
        }
        continue;
      }
      if (!inToday || !line) continue;
      if (TODAY_END_RE.test(line)) {
        inToday = false;
        continue;
      }
      const text = todayEntryText(line);
      if (text.length < 4 || (PLAN_RE.test(text) && text.length < 40)) continue;
      const key = text.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(text);
    }
  }
  return out;
}

function makeTodayPlanTask(entry, options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  const serviceCenterId = String(opts.serviceCenterId || "default");
  const raw = entry && typeof entry === "object"
    ? String(entry.text || entry.label || "")
    : String(entry === null || entry === undefined ? "" : entry);
  const text = todayEntryText(raw);
  const id = `today-${hashString(`${text}|${serviceCenterId}`)}`;
  const planKey = `today-${hashString(JSON.stringify([text, serviceCenterId, localDayKey(now)]))}`;
  const title = text ? text.slice(0, 80) : "Пункт плана: без текста";
  return normalizeTask({
    id,
    kind: "system",
    title,
    notes: text,
    status: "todo",
    priority: "normal",
    dueAt: null,
    checklist: [{ id: makeChecklistId(), text: (text || "Пункт плана").slice(0, 300), done: false }],
    orderRef: null,
    source: TODAY_SOURCE,
    planKey,
    createdAt: now,
    updatedAt: now
  }, now);
}

function serviceCenterKey(ctx = {}) {
  const src = ctx && typeof ctx === "object" ? ctx : {};
  if (src.serviceCenterId) return String(src.serviceCenterId);
  const keys = Array.isArray(src.keys) ? src.keys : [];
  const key =
    keys.find((item) => String(item).startsWith("ORDERS_CONTROL_LAST_OPENING_DAY_")) ||
    keys.find((item) => /^PHOTOMONITORING_[0-9a-f-]{36}$/i.test(String(item)));
  if (key) {
    return String(key)
      .replace("ORDERS_CONTROL_LAST_OPENING_DAY_", "")
      .replace("PHOTOMONITORING_", "");
  }
  return String(src.host || src.href || "default");
}

export {
  PLAN_RE, TODAY_HEADER_RE, TODAY_END_RE, TODAY_SOURCE,
  findPlanLines, scanPlanSources, hashString, localDayKey, todayEntryText,
  findTodayPlanEntries, makeTodayPlanTask, serviceCenterKey
};
