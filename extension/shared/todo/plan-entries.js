// CFMod Todo — записи план-графика CrmFix: одна запись = одна задача.
// Чистые функции: никаких chrome API, DOM и сетевых вызовов.
// Источник — /odata/enrollments (см. background.js: PLAN_ENROLLMENTS).
import { normalizeTask } from "./tasks.js";

const PLAN_ENTRY_SOURCE = "plan-graph";
const PLAN_HREF = "https://crmfix.ru/schedule";

function hashString(value) {
  let hash = 0x811c9dc5;
  const src = String(value === null || value === undefined ? "" : value);
  for (let i = 0; i < src.length; i += 1) {
    hash ^= src.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

function field(value, limit = 200) {
  return String(value === null || value === undefined ? "" : value)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit);
}

function nestedName(value) {
  if (!value || typeof value !== "object") return "";
  return field(value.Name || value.name || value.FullName || value.title || "", 200);
}

function formatDate(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return field(iso, 40);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * У записи уже есть отметка обзвона «Придет» или «Пришел»? В CrmFix это
 * IsNotCame = «Придет» и IsCame = «Приш.». Такие записи в планер не тащим:
 * они только засоряют список.
 */
export function isEnrollmentAlreadyHandled(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const came = field(src.IsCame, 40).toLocaleLowerCase("ru-RU");
  const notCame = field(src.IsNotCame, 40).toLocaleLowerCase("ru-RU");
  return came.startsWith("приш") || notCame.startsWith("прид");
}

/**
 * Приводит одну запись /odata/enrollments к задаче планера.
 * Стабильный id по Id записи: повторное сканирование не дублирует задачи.
 */
export function makeEnrollmentTask(raw, options = {}) {
  const src = raw && typeof raw === "object" ? raw : {};
  const opts = options && typeof options === "object" ? options : {};
  const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  const serviceCenterId = field(opts.serviceCenterId || src.ServiceCenterId, 100) || "default";

  const id = field(src.Id || src.id, 100);
  if (!id) return null;
  if (isEnrollmentAlreadyHandled(src)) return null;

  const name = field(src.CustomerName || src.customerName, 120) || "Клиент без имени";
  const phone = field(src.CustomerPhone || src.CleanCustomerPhone || src.customerPhone, 40);
  const model = nestedName(src.Model);
  const service = nestedName(src.Service);
  const target = nestedName(src.Target);
  const color = nestedName(src.Color);
  const master = nestedName(src.User);
  const dateBegin = field(src.DateBegin || src.dateBegin, 40);
  const dateEnd = field(src.DateEnd || src.dateEnd, 40);
  const comment = field(src.Comment || src.Reason, 400);
  const confirmed = Boolean(src.Confirmed);
  const warranted = Boolean(src.IsWarranted);
  const type = field(src.Type, 60);

  const parts = [name, model, service].filter(Boolean);
  const title = (parts.join(" · ") || "Запись в плане-графике").slice(0, 300);

  const lines = [
    "Запись из плана-графика CrmFix",
    `Дата: ${formatDate(dateBegin)}${dateEnd ? ` — ${formatDate(dateEnd)}` : ""}`,
    `Клиент: ${name}`,
    phone ? `Телефон: ${phone}` : "",
    model ? `Устройство: ${model}` : "",
    color ? `Цвет: ${color}` : "",
    service ? `Работа: ${service}` : "",
    target ? `Цель записи: ${target}` : "",
    master ? `Мастер: ${master}` : "",
    `Подтверждено: ${confirmed ? "да" : "нет"}`,
    warranted ? "Гарантийный: да" : "",
    comment ? `Комментарий: ${comment}` : "",
    type ? `Тип записи: ${type}` : "",
    `План-график: ${PLAN_HREF}`
  ].filter(Boolean);

  const beginMs = dateBegin ? new Date(dateBegin).getTime() : NaN;
  const soon = Number.isFinite(beginMs) && beginMs - now <= 24 * 60 * 60 * 1000;
  const priority = !confirmed || soon ? "high" : "normal";

  const planKey = `enroll-${hashString(JSON.stringify([id, dateBegin, phone, service, updatedStamp(src), serviceCenterId]))}`;

  return normalizeTask({
    id: `enroll-${hashString(`${id}|${serviceCenterId}`)}`,
    kind: "system",
    title,
    notes: lines.join("\n"),
    status: "todo",
    priority,
    dueAt: dateBegin || null,
    checklist: [
      { text: "Позвонить клиенту", done: false },
      { text: "Подтвердить запись", done: false }
    ],
    orderRef: null,
    callRef: {
      entityId: id,
      entityType: "Enrollment",
      phone,
      customerName: name
    },
    source: PLAN_ENTRY_SOURCE,
    planKey,
    createdAt: now,
    updatedAt: now
  }, now);
}

function updatedStamp(src) {
  return field(src.DwhModifiedAt || src.DateUpdate || src.Created || "", 40);
}

/** Все задачи из ответа /odata/enrollments. Битые записи пропускаем. */
export function makeEnrollmentTasks(rows, options = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const seen = new Set();
  const out = [];
  for (const row of list) {
    const task = makeEnrollmentTask(row, options);
    if (!task || seen.has(task.id)) continue;
    seen.add(task.id);
    out.push(task);
  }
  return out;
}

/** Старая aggregate-задача «Прозвонить план-график» — её больше не создаём. */
export function isLegacyPlanTask(task) {
  if (!task || typeof task !== "object") return false;
  return task.source === "plan-graph" &&
    String(task.title || "").trim().toLowerCase() === "прозвонить план-график" &&
    /^plan-graph-/.test(String(task.id || ""));
}

/** Окно план-графика: с начала сегодня до конца today+7. */
const PLAN_WINDOW_DAYS = 7;

export function isEnrollmentInPlanWindow(raw, now = Date.now()) {
  const value = raw && typeof raw === "object"
    ? (raw.DateBegin || raw.dateBegin || raw.date)
    : raw;
  const at = Date.parse(String(value === null || value === undefined ? "" : value));
  if (!Number.isFinite(at)) return false;
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + PLAN_WINDOW_DAYS + 1);
  return at >= start.getTime() && at < end.getTime();
}

export { PLAN_ENTRY_SOURCE, PLAN_HREF, PLAN_WINDOW_DAYS, hashString };
