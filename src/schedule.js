/**
 * График работы: табель смен сотрудников по сервисным центрам.
 * Смена — это либо интервал start-end, либо короткий код («В» — выходной,
 * «О» — отпуск). Читают все сотрудники, пишет только администратор
 * (проверка прав в app.js), поэтому модель данных не знает про роли.
 */
import { HttpError, newId, nowIso } from "./util.js";

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isMonth(value) {
  return typeof value === "string" && MONTH.test(value);
}

function daysInMonth(month) {
  const [year, m] = month.split("-").map(Number);
  return new Date(Date.UTC(year, m, 0)).getUTCDate();
}

/** null — ячейка пустая: смены в этот день нет. */
function normalizeShift(raw) {
  if (!raw || typeof raw !== "object") return null;
  const start = String(raw.start ?? "").trim();
  const end = String(raw.end ?? "").trim();
  const code = String(raw.code ?? "").trim().slice(0, 8);
  if (start && end) {
    if (!TIME.test(start) || !TIME.test(end) || start >= end) {
      throw new HttpError(400, "Некорректное время смены");
    }
    return { start, end, code: code || "" };
  }
  return code ? { start: "", end: "", code } : null;
}

export function createSchedule({ store, now = Date.now } = {}) {
  function monthStore(state, month) {
    const months = state?.schedule?.months;
    const value = months && months[month];
    return value && typeof value === "object" ? value : {};
  }

  /** Табель за месяц: сразу по всем сервисам или по одному. */
  async function readMonth(month, { serviceCenterId = "" } = {}) {
    if (!isMonth(month)) throw new HttpError(400, "Некорректный месяц графика");
    const state = await store.read();
    const shifts = [];
    for (const [centerId, employees] of Object.entries(monthStore(state, month))) {
      if (serviceCenterId && centerId !== serviceCenterId) continue;
      for (const [employeeId, days] of Object.entries(employees || {})) {
        for (const [day, shift] of Object.entries(days || {})) {
          if (!shift) continue;
          shifts.push({ serviceCenterId: centerId, employeeId, day: Number(day), ...shift });
        }
      }
    }
    return { ok: true, month, shifts, updatedAt: state?.schedule?.updatedAt ?? null };
  }

  /**
   * Точечная запись одной смены: телефон не присылает всю таблицу и не
   * затирает правки, сделанные параллельно с другого устройства.
   */
  async function setShift(input = {}) {
    const month = String(input.month ?? "");
    if (!isMonth(month)) throw new HttpError(400, "Некорректный месяц графика");
    const serviceCenterId = String(input.serviceCenterId ?? "").trim().slice(0, 100);
    const employeeId = String(input.employeeId ?? "").trim().slice(0, 100);
    if (!serviceCenterId || !employeeId) throw new HttpError(400, "Нужны сервис и сотрудник");
    const day = Math.trunc(Number(input.day));
    if (!(day >= 1 && day <= daysInMonth(month))) throw new HttpError(400, "Некорректный день");
    const shift = normalizeShift(input.shift);
    const at = nowIso(now());

    return store.update((draft, events) => {
      draft.schedule = draft.schedule && typeof draft.schedule === "object" ? draft.schedule : { months: {} };
      draft.schedule.months =
        draft.schedule.months && typeof draft.schedule.months === "object" ? draft.schedule.months : {};
      const monthData = (draft.schedule.months[month] = draft.schedule.months[month] || {});
      const center = (monthData[serviceCenterId] = monthData[serviceCenterId] || {});
      const days = (center[employeeId] = center[employeeId] || {});
      if (shift) days[day] = shift;
      else delete days[day];
      // Пустые ветки не держим: очищенные ячейки не должны распухать хранилище.
      if (!Object.keys(days).length) delete center[employeeId];
      if (!Object.keys(center).length) delete monthData[serviceCenterId];
      if (!Object.keys(monthData).length) delete draft.schedule.months[month];
      draft.schedule.updatedAt = at;
      events.push({ type: "schedule", payload: { month } });
      return { ok: true, month, serviceCenterId, employeeId, day, shift };
    });
  }

  /** Множественная правка: одна транзакция на все выделенные ячейки. */
  async function setShifts(input = {}) {
    const month = String(input.month ?? "");
    if (!isMonth(month)) throw new HttpError(400, "Некорректный месяц графика");
    const cells = Array.isArray(input.cells) ? input.cells : [];
    if (!cells.length) throw new HttpError(400, "Не выбраны ячейки");
    if (cells.length > 1000) throw new HttpError(413, "Слишком много ячеек");
    const maxDay = daysInMonth(month);
    const prepared = cells.map((cell) => {
      const serviceCenterId = String(cell?.serviceCenterId ?? "").trim().slice(0, 100);
      const employeeId = String(cell?.employeeId ?? "").trim().slice(0, 100);
      if (!serviceCenterId || !employeeId) throw new HttpError(400, "Нужны сервис и сотрудник");
      const day = Math.trunc(Number(cell?.day));
      if (!(day >= 1 && day <= maxDay)) throw new HttpError(400, "Некорректный день");
      return { serviceCenterId, employeeId, day, shift: normalizeShift(cell.shift) };
    });
    const at = nowIso(now());

    return store.update((draft, events) => {
      draft.schedule = draft.schedule && typeof draft.schedule === "object" ? draft.schedule : { months: {}, templates: [] };
      draft.schedule.months =
        draft.schedule.months && typeof draft.schedule.months === "object" ? draft.schedule.months : {};
      const monthData = (draft.schedule.months[month] = draft.schedule.months[month] || {});
      for (const cell of prepared) {
        const center = (monthData[cell.serviceCenterId] = monthData[cell.serviceCenterId] || {});
        const days = (center[cell.employeeId] = center[cell.employeeId] || {});
        if (cell.shift) days[cell.day] = cell.shift;
        else delete days[cell.day];
        if (!Object.keys(days).length) delete center[cell.employeeId];
        if (!Object.keys(center).length) delete monthData[cell.serviceCenterId];
      }
      if (!Object.keys(monthData).length) delete draft.schedule.months[month];
      draft.schedule.updatedAt = at;
      events.push({ type: "schedule", payload: { month } });
      return { ok: true, month, count: prepared.length };
    });
  }

  /** Шаблоны смен живут на сервере, чтобы их видели все рабочие места. */
  async function listTemplates() {
    const state = await store.read();
    const templates = Array.isArray(state?.schedule?.templates) ? state.schedule.templates : [];
    return { ok: true, templates };
  }

  async function saveTemplate(input = {}) {
    const name = String(input.name ?? "").trim().slice(0, 60);
    if (!name) throw new HttpError(400, "Укажите название шаблона");
    const shift = normalizeShift(input.shift);
    if (!shift) throw new HttpError(400, "Шаблон не может быть пустым");
    const template = {
      id: String(input.id ?? "").trim().slice(0, 100) || newId(),
      name,
      shift
    };
    return store.update((draft) => {
      draft.schedule = draft.schedule && typeof draft.schedule === "object" ? draft.schedule : { months: {}, templates: [] };
      const list = Array.isArray(draft.schedule.templates) ? draft.schedule.templates : [];
      const index = list.findIndex((item) => item.id === template.id);
      if (index >= 0) list[index] = template;
      else list.push(template);
      draft.schedule.templates = list.slice(-100);
      return { ok: true, template };
    });
  }

  async function removeTemplate(id) {
    const value = String(id ?? "").trim();
    if (!value) throw new HttpError(400, "Не указан шаблон");
    return store.update((draft) => {
      const list = Array.isArray(draft.schedule?.templates) ? draft.schedule.templates : [];
      draft.schedule.templates = list.filter((item) => item.id !== value);
      return { ok: true };
    });
  }

  return { readMonth, setShift, setShifts, listTemplates, saveTemplate, removeTemplate };
}
