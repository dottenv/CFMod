import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, errorText, isRetryableError } from "../api";
import { ConfirmDialog } from "./ConfirmDialog";
import { DIRECTORY_CACHE_KEY, loadCache, saveCache } from "../offline";
import { writeSessionValue } from "../roles";
import type {
  AccountUser,
  CourierDirectory,
  ScheduleShift,
  ScheduleShiftInput,
  ScheduleTemplate
} from "../types";
import { CheckIcon, ChevronIcon, CloseIcon } from "./Icons";
import { Skeleton } from "./Skeleton";

const WEEKDAYS = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];
const BULK_CHUNK = 500;

interface ShiftDraft {
  start: string;
  end: string;
  code: string;
}

type QuickValue = ShiftDraft | null | "custom";

/** Быстрые варианты: тап по дню — тап по пресету, без открытия формы. */
const PRESETS: Array<{ label: string; shift: QuickValue }> = [
  { label: "9–18", shift: { start: "09:00", end: "18:00", code: "" } },
  { label: "10–19", shift: { start: "10:00", end: "19:00", code: "" } },
  { label: "12–21", shift: { start: "12:00", end: "21:00", code: "" } },
  { label: "В", shift: { start: "", end: "", code: "В" } },
  { label: "О", shift: { start: "", end: "", code: "О" } },
  { label: "Убрать", shift: null }
];

const QUICK_CHIPS: Array<{ label: string; shift: QuickValue }> = [
  ...PRESETS.slice(0, 4),
  { label: "Своё", shift: "custom" }
];

interface CellRef {
  serviceCenterId: string;
  employeeId: string;
  name: string;
  day: number;
}

const EMPTY_FORM: ShiftDraft = { start: "", end: "", code: "" };

function shiftDraft(value: QuickValue): ShiftDraft {
  if (!value || value === "custom") return { ...EMPTY_FORM };
  return { ...value };
}

interface QueuedShift {
  month: string;
  serviceCenterId: string;
  employeeId: string;
  day: number;
  shift: ShiftDraft | null;
}

interface ShiftsCacheEntry {
  shifts: ScheduleShift[];
  updatedAt: string | null;
}

const SHIFTS_CACHE_KEY = "cfmod.client.schedule.shifts.v1";
const QUEUE_KEY = "cfmod.client.schedule.queue.v1";
const TEMPLATES_CACHE_KEY = "cfmod.client.schedule.templates.v1";

function shiftsCacheKey(month: string, centerId: string): string {
  return `${month}|${centerId}`;
}

function readShiftsCache(month: string, centerId: string): ShiftsCacheEntry | null {
  const map = loadCache<Record<string, ShiftsCacheEntry>>(SHIFTS_CACHE_KEY);
  const entry = map?.[shiftsCacheKey(month, centerId)];
  return entry && Array.isArray(entry.shifts) ? entry : null;
}

function writeShiftsCache(
  month: string,
  centerId: string,
  shifts: ScheduleShift[],
  updatedAt: string | null
): void {
  const map = loadCache<Record<string, ShiftsCacheEntry>>(SHIFTS_CACHE_KEY) ?? {};
  map[shiftsCacheKey(month, centerId)] = { shifts, updatedAt };
  saveCache(SHIFTS_CACHE_KEY, map);
}

function readQueue(): QueuedShift[] {
  const stored = loadCache<unknown>(QUEUE_KEY);
  if (!Array.isArray(stored)) return [];
  return stored.filter((item): item is QueuedShift => {
    if (!item || typeof item !== "object") return false;
    const op = item as Partial<QueuedShift>;
    return (
      typeof op.month === "string" &&
      typeof op.serviceCenterId === "string" &&
      typeof op.employeeId === "string" &&
      typeof op.day === "number"
    );
  });
}

function writeQueue(queue: QueuedShift[]): void {
  saveCache(QUEUE_KEY, queue);
}

/** Одна ячейка — одна последняя смена: повторные правки не копят очередь. */
function enqueueShifts(ops: QueuedShift[]): number {
  const keys = new Set(ops.map((op) => cellKey(op.serviceCenterId, op.employeeId, op.day)));
  const queue = readQueue().filter((item) => !keys.has(cellKey(item.serviceCenterId, item.employeeId, item.day)));
  queue.push(...ops);
  writeQueue(queue);
  return queue.length;
}

/** Успешная запись делает более ранние отложенные правки той же ячейки бессмысленными. */
function clearQueuedCells(ops: QueuedShift[]): number {
  const keys = new Set(ops.map((op) => cellKey(op.serviceCenterId, op.employeeId, op.day)));
  const queue = readQueue().filter((item) => !keys.has(cellKey(item.serviceCenterId, item.employeeId, item.day)));
  writeQueue(queue);
  return queue.length;
}

function monthKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function monthLabel(month: string): string {
  const [year, m] = month.split("-").map(Number);
  return new Date(year, m - 1, 1).toLocaleDateString("ru-RU", { month: "long", year: "numeric" });
}

function cellKey(serviceCenterId: string, employeeId: string, day: number): string {
  return `${serviceCenterId}|${employeeId}|${day}`;
}

function hourLabel(time: string): string {
  return time.replace(/:00$/, "").replace(/^0/, "");
}

function shiftLabel(shift: ScheduleShift | undefined): string {
  if (!shift) return "";
  if (shift.start && shift.end) return `${hourLabel(shift.start)}–${hourLabel(shift.end)}`;
  return shift.code;
}

function shiftTone(shift: ScheduleShift | undefined): string {
  if (!shift) return "text-cf-muted-2";
  if (shift.code === "В") return "text-cf-muted";
  if (shift.code === "О") return "text-cf-warn";
  return "text-cf-text";
}

function validShift(shift: QuickValue): shift is ShiftDraft | null {
  if (shift === null || shift === "custom") return shift === null;
  return Boolean((shift.start && shift.end) || shift.code.trim());
}

function sameShift(left: QuickValue, right: QuickValue): boolean {
  if (left === "custom" || right === "custom") return false;
  return JSON.stringify(left) === JSON.stringify(right);
}

function isWeekend(month: string, day: number): boolean {
  const [year, m] = month.split("-").map(Number);
  const weekday = new Date(year, m - 1, day).getDay();
  return weekday === 0 || weekday === 6;
}

interface Props {
  user: AccountUser;
  /** Закрытие нужно только если экран открыт отдельно (полноэкранно). */
  onClose?: () => void;
}

/**
 * «График работы»: массовый выбор ячеек, шаблоны и quick edit.
 * На компьютере — таблица на месяц, на телефоне — карточки по неделям.
 */
export function ScheduleScreen({ user, onClose }: Props) {
  // Редактировать график могут администратор и управляющий (manager).
  const canEdit = user.role === "admin" || user.role === "manager";
  const [month, setMonth] = useState(() => monthKey(new Date()));
  const [centerId, setCenterId] = useState("");
  const [directory, setDirectory] = useState<CourierDirectory | null>(null);
  const [shifts, setShifts] = useState<Map<string, ScheduleShift>>(new Map());
  const [templates, setTemplates] = useState<ScheduleTemplate[]>(() =>
    loadCache<ScheduleTemplate[]>(TEMPLATES_CACHE_KEY) ?? []
  );
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [saving, setSaving] = useState(false);
  const [pendingCount, setPendingCount] = useState(() => readQueue().length);
  const [quickShift, setQuickShift] = useState<QuickValue>(PRESETS[0].shift);
  const [templateId, setTemplateId] = useState("");
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Map<string, CellRef>>(new Map());
  const [week, setWeek] = useState(0);
  const [editing, setEditing] = useState<CellRef | null>(null);
  const [form, setForm] = useState<ShiftDraft>({ ...PRESETS[0].shift as ShiftDraft });
  const [templateDialog, setTemplateDialog] = useState(false);
  const [templateName, setTemplateName] = useState("");
  const [templateShift, setTemplateShift] = useState<ShiftDraft>({ ...PRESETS[0].shift as ShiftDraft });
  const [confirmClear, setConfirmClear] = useState(false);
  const flushingRef = useRef(false);

  const loadDirectory = useCallback(async () => {
    try {
      const data = await api.courier.directory();
      setDirectory(data);
      saveCache(DIRECTORY_CACHE_KEY, data);
    } catch (reason) {
      const cached = loadCache<CourierDirectory>(DIRECTORY_CACHE_KEY);
      if (cached && Array.isArray(cached.serviceCenters)) setDirectory(cached);
      else setError(errorText(reason));
    }
  }, []);

  const loadTemplates = useCallback(async () => {
    try {
      const list = await api.schedule.templates();
      setTemplates(list);
      saveCache(TEMPLATES_CACHE_KEY, list);
    } catch {
      const cached = loadCache<ScheduleTemplate[]>(TEMPLATES_CACHE_KEY);
      if (Array.isArray(cached)) setTemplates(cached);
    }
  }, []);

  useEffect(() => {
    void loadDirectory();
    void loadTemplates();
  }, [loadDirectory, loadTemplates]);

  const load = useCallback(async () => {
    setLoading(true);
    const overlayQueue = (map: Map<string, ScheduleShift>): Map<string, ScheduleShift> => {
      for (const op of readQueue()) {
        if (op.month !== month) continue;
        if (centerId && op.serviceCenterId !== centerId) continue;
        const key = cellKey(op.serviceCenterId, op.employeeId, op.day);
        if (op.shift) {
          map.set(key, {
            serviceCenterId: op.serviceCenterId,
            employeeId: op.employeeId,
            day: op.day,
            ...op.shift
          });
        } else {
          map.delete(key);
        }
      }
      return map;
    };
    try {
      const data = await api.schedule.get(month, centerId);
      const map = new Map<string, ScheduleShift>();
      for (const shift of data.shifts) {
        map.set(cellKey(shift.serviceCenterId, shift.employeeId, shift.day), shift);
      }
      overlayQueue(map);
      setShifts(map);
      setUpdatedAt(data.updatedAt);
      writeShiftsCache(month, centerId, Array.from(map.values()), data.updatedAt);
      setError("");
    } catch (reason) {
      const cached = readShiftsCache(month, centerId);
      if (cached) {
        const map = new Map<string, ScheduleShift>();
        for (const shift of cached.shifts) {
          map.set(cellKey(shift.serviceCenterId, shift.employeeId, shift.day), shift);
        }
        overlayQueue(map);
        setShifts(map);
        setUpdatedAt(cached.updatedAt);
      } else {
        setError(errorText(reason));
      }
    } finally {
      setLoading(false);
    }
  }, [month, centerId]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Отправляет накопленные смены строго по порядку. */
  const flushQueue = useCallback(async (): Promise<void> => {
    if (flushingRef.current) return;
    flushingRef.current = true;
    try {
      let queue = readQueue();
      let sentAny = false;
      while (queue.length > 0) {
        const op = queue[0];
        try {
          await api.schedule.set(op);
        } catch (reason) {
          if (isRetryableError(reason)) {
            setPendingCount(queue.length);
            return;
          }
          setError(errorText(reason));
          queue = queue.slice(1);
          writeQueue(queue);
          setPendingCount(queue.length);
          continue;
        }
        queue = queue.slice(1);
        writeQueue(queue);
        setPendingCount(queue.length);
        sentAny = true;
      }
      if (sentAny) {
        setInfo("Очередь графика отправлена на сервер.");
        setError("");
      }
    } finally {
      flushingRef.current = false;
    }
  }, []);

  useEffect(() => {
    void flushQueue();
    const handleOnline = (): void => {
      void flushQueue().then(() => {
        void loadDirectory();
        void loadTemplates();
        void load();
      });
    };
    window.addEventListener("online", handleOnline);
    const timer = window.setInterval(() => {
      if (readQueue().length > 0) void flushQueue();
    }, 15000);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.clearInterval(timer);
    };
  }, [flushQueue, loadDirectory, loadTemplates, load]);

  const retry = useCallback(() => {
    setError("");
    void flushQueue().then(() => {
      void loadDirectory();
      void loadTemplates();
      void load();
    });
  }, [flushQueue, loadDirectory, loadTemplates, load]);

  const dayCount = useMemo(() => {
    const [year, m] = month.split("-").map(Number);
    return new Date(year, m, 0).getDate();
  }, [month]);
  const days = useMemo(() => Array.from({ length: dayCount }, (_, index) => index + 1), [dayCount]);
  const weeks = useMemo(() => {
    const list: number[][] = [];
    for (let index = 0; index < days.length; index += 7) list.push(days.slice(index, index + 7));
    return list;
  }, [days]);
  const weekDays = weeks[week] ?? weeks[0] ?? [];

  const groups = useMemo(() => {
    const centers = directory?.serviceCenters ?? [];
    const people = directory?.employees ?? [];
    const list = centers
      .filter((item) => !centerId || item.id === centerId)
      .map((item) => ({
        id: item.id,
        title: item.code ? `${item.code} · ${item.name}` : item.name,
        employees: people.filter((person) => person.serviceCenterId === item.id)
      }))
      .filter((group) => group.employees.length > 0);
    if (!centerId) {
      const known = new Set(centers.map((item) => item.id));
      const orphans = people.filter((person) => !known.has(person.serviceCenterId));
      if (orphans.length) list.push({ id: "", title: "Без сервиса", employees: orphans });
    }
    return list;
  }, [directory, centerId]);

  function stepMonth(delta: number): void {
    const [year, m] = month.split("-").map(Number);
    setMonth(monthKey(new Date(year, m - 1 + delta, 1)));
    setWeek(0);
    setSelected(new Map());
  }

  function toggleSelected(ref: CellRef): void {
    if (!ref.serviceCenterId) return;
    setSelected((current) => {
      const next = new Map(current);
      const key = cellKey(ref.serviceCenterId, ref.employeeId, ref.day);
      if (next.has(key)) next.delete(key);
      else next.set(key, ref);
      return next;
    });
  }

  function selectAll(): void {
    const next = new Map<string, CellRef>();
    for (const group of groups) {
      for (const person of group.employees) {
        if (!person.serviceCenterId) continue;
        for (const day of days) {
          const ref = { serviceCenterId: person.serviceCenterId, employeeId: person.id, name: person.name, day };
          next.set(cellKey(ref.serviceCenterId, ref.employeeId, ref.day), ref);
        }
      }
    }
    setSelected(next);
    setInfo(next.size ? `Выбрано ячеек: ${next.size}.` : "Нечего выбирать.");
  }

  function openEditor(ref: CellRef | null): void {
    if (!canEdit) return;
    const current = ref ? shifts.get(cellKey(ref.serviceCenterId, ref.employeeId, ref.day)) : null;
    const source = current ?? templateShift;
    setForm({ start: source?.start ?? "", end: source?.end ?? "", code: source?.code ?? "" });
    setEditing(ref);
  }

  const applyOptimistic = (cells: CellRef[], shift: ShiftDraft | null, stamp: string): void => {
    setShifts((current) => {
      const next = new Map(current);
      for (const cell of cells) {
        const key = cellKey(cell.serviceCenterId, cell.employeeId, cell.day);
        if (shift) {
          next.set(key, {
            serviceCenterId: cell.serviceCenterId,
            employeeId: cell.employeeId,
            day: cell.day,
            ...shift
          });
        } else {
          next.delete(key);
        }
      }
      writeShiftsCache(month, centerId, Array.from(next.values()), stamp);
      return next;
    });
    setUpdatedAt(stamp);
    setSelected(new Map());
    setEditing(null);
    setForm(EMPTY_FORM);
  };

  /** Одна транзакция на выделенные ячейки; при потере связи — та же операция в очередь. */
  async function applyCells(cells: CellRef[], shift: ShiftDraft | null): Promise<void> {
    if (!canEdit || saving || !cells.length) return;
    if (shift && !validShift(shift)) {
      setError("Укажите время или код смены.");
      return;
    }
    const ops: QueuedShift[] = cells
      .filter((cell) => cell.serviceCenterId)
      .map((cell) => ({
        month,
        serviceCenterId: cell.serviceCenterId,
        employeeId: cell.employeeId,
        day: cell.day,
        shift
      }));
    if (!ops.length) return;
    setSaving(true);
    setError("");
    setInfo("");
    applyOptimistic(cells, shift, new Date().toISOString());
    try {
      for (let index = 0; index < ops.length; index += BULK_CHUNK) {
        const chunk = ops.slice(index, index + BULK_CHUNK);
        const body: ScheduleShiftInput | null = chunk[0].shift
          ? { ...chunk[0].shift }
          : null;
        await api.schedule.bulk({
          month,
          cells: chunk.map((op) => ({
            serviceCenterId: op.serviceCenterId,
            employeeId: op.employeeId,
            day: op.day,
            shift: body
          }))
        });
        setPendingCount(clearQueuedCells(chunk));
      }
      setInfo(ops.length === 1 ? "Смена сохранена." : `Изменено ячеек: ${ops.length}.`);
    } catch (reason) {
      if (isRetryableError(reason)) {
        setPendingCount(enqueueShifts(ops));
        setInfo("Нет связи. Изменения в очереди и отправятся автоматически.");
      } else {
        setError(errorText(reason));
        void load();
      }
    } finally {
      setSaving(false);
    }
  }

  function handleCell(ref: CellRef): void {
    if (!canEdit || !ref.serviceCenterId) return;
    if (selectMode) {
      toggleSelected(ref);
      return;
    }
    if (quickShift === "custom") {
      openEditor(ref);
      return;
    }
    void applyCells([ref], quickShift);
  }

  function chooseQuick(shift: QuickValue): void {
    setQuickShift(shift);
    setTemplateId("");
    setInfo(shift === "custom" ? "Тапните день для ручного ввода." : "");
  }

  function chooseTemplate(id: string): void {
    setTemplateId(id);
    const selectedTemplate = templates.find((item) => item.id === id);
    if (!selectedTemplate) return;
    setQuickShift({ ...selectedTemplate.shift });
    setInfo(`Шаблон «${selectedTemplate.name}» выбран. Тапните нужные дни.`);
  }

  async function saveTemplate(): Promise<void> {
    if (!templateName.trim() || !validShift(templateShift)) return;
    setSaving(true);
    try {
      const saved = await api.schedule.saveTemplate({
        ...(templateId ? { id: templateId } : {}),
        name: templateName.trim(),
        shift: { ...templateShift }
      });
      const next = [...templates.filter((item) => item.id !== saved.id), saved];
      setTemplates(next);
      saveCache(TEMPLATES_CACHE_KEY, next);
      setTemplateDialog(false);
      setTemplateName("");
      setInfo(`Шаблон «${saved.name}» сохранён.`);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setSaving(false);
    }
  }

  async function removeTemplate(id: string): Promise<void> {
    setSaving(true);
    try {
      await api.schedule.removeTemplate(id);
      const next = templates.filter((item) => item.id !== id);
      setTemplates(next);
      saveCache(TEMPLATES_CACHE_KEY, next);
      if (templateId === id) {
        setTemplateId("");
        setQuickShift(PRESETS[0].shift);
      }
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setSaving(false);
    }
  }

  function clearMonth(): void {
    setConfirmClear(false);
    const cells: CellRef[] = [];
    for (const group of groups) {
      for (const person of group.employees) {
        if (!person.serviceCenterId) continue;
        for (const day of days) {
          if (!shifts.has(cellKey(person.serviceCenterId, person.id, day))) continue;
          cells.push({
            serviceCenterId: person.serviceCenterId,
            employeeId: person.id,
            name: person.name,
            day
          });
        }
      }
    }
    if (!cells.length) {
      setInfo("В этом месяце нечего удалять.");
      return;
    }
    void applyCells(cells, null);
  }

  function renderCell(ref: CellRef, compact: boolean): React.ReactNode {
    const key = cellKey(ref.serviceCenterId, ref.employeeId, ref.day);
    const shift = shifts.get(key);
    const label = shiftLabel(shift);
    const active = selected.has(key);
    const editable = canEdit && Boolean(ref.serviceCenterId);
    const weekend = isWeekend(month, ref.day);
    const className = `flex w-full items-center justify-center border-0 text-[11px] leading-none transition-colors ${
      compact ? "h-11" : "h-10"
    } ${active ? "bg-cf-primary-soft text-cf-primary" : weekend ? "bg-cf-soft-2" : ""} ${
      active ? "" : shiftTone(shift)
    } ${!active ? "hover:bg-cf-soft" : ""}`;
    const ariaLabel = `${ref.name}, ${ref.day} число: ${label || "нет смены"}${
      selectMode ? (active ? ". Снято выделение" : ". Выделено") : ". Изменить"
    }`;
    const content = active ? <CheckIcon className="h-4 w-4" /> : label || (selectMode ? "·" : "+");
    if (editable) {
      return (
        <button
          type="button"
          onClick={() => handleCell(ref)}
          aria-pressed={selectMode ? active : undefined}
          aria-label={ariaLabel}
          className={className}
        >
          {content}
        </button>
      );
    }
    return (
      <div className={`${className} justify-center text-cf-muted-2`} aria-label={ariaLabel}>
        {label || "—"}
      </div>
    );
  }

  const editingDate = editing
    ? (() => {
        const [year, m] = month.split("-").map(Number);
        return new Date(year, m - 1, editing.day).toLocaleDateString("ru-RU", {
          weekday: "short",
          day: "numeric",
          month: "long"
        });
      })()
    : "";

  return (
    <div className="flex min-h-full flex-col bg-cf-bg text-cf-text">
      <header className="shrink-0 border-b border-cf-border bg-cf-card">
        <div className="space-y-cf-2 px-cf-3 pb-cf-2 pt-cf-2">
          <div className="flex flex-wrap items-center gap-cf-2">
            <div className="flex items-center gap-cf-1">
              <button type="button" onClick={() => stepMonth(-1)} aria-label="Предыдущий месяц" className="cf-icon-btn">
                <ChevronIcon className="h-4 w-4 rotate-180" />
              </button>
              <span className="min-w-[140px] text-center text-[13px] font-medium capitalize">
                {monthLabel(month)}
              </span>
              <button type="button" onClick={() => stepMonth(1)} aria-label="Следующий месяц" className="cf-icon-btn">
                <ChevronIcon className="h-4 w-4" />
              </button>
            </div>

            <label className="flex min-w-[170px] flex-1 flex-col gap-1 text-[11px] text-cf-muted">
              Сервисный центр
              <select
                className="cf-field"
                style={{ minHeight: 36 }}
                value={centerId}
                onChange={(event) => {
                  setCenterId(event.target.value);
                  setSelected(new Map());
                  writeSessionValue("serviceCenter", event.target.value);
                }}
              >
                <option value="">Все сервисы</option>
                {(directory?.serviceCenters ?? []).map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.code ? `${item.code} · ` : ""}
                    {item.name}
                  </option>
                ))}
              </select>
            </label>

            {updatedAt && (
              <span className="hidden text-[10px] text-cf-muted-2 sm:inline">
                Обновлено{" "}
                {new Date(updatedAt).toLocaleString("ru-RU", {
                  day: "numeric",
                  month: "short",
                  hour: "2-digit",
                  minute: "2-digit"
                })}
              </span>
            )}
            {onClose && (
              <button type="button" onClick={onClose} aria-label="Закрыть график работы" className="cf-icon-btn shrink-0">
                <CloseIcon className="h-5 w-5" />
              </button>
            )}
          </div>

          {canEdit && (
            <div className="-mx-cf-1 flex items-center gap-cf-1 overflow-x-auto px-cf-1 pb-cf-1">
              {QUICK_CHIPS.map((chip) => (
                <button
                  key={chip.label}
                  type="button"
                  disabled={saving}
                  onClick={() => chooseQuick(chip.shift)}
                  className={`shrink-0 rounded-cf-pill border px-cf-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 ${
                    sameShift(quickShift, chip.shift) && !templateId
                      ? "border-cf-primary bg-cf-primary-soft text-cf-primary"
                      : "border-cf-border bg-cf-card text-cf-muted"
                  }`}
                  style={{ minHeight: 32 }}
                >
                  {chip.label}
                </button>
              ))}
              <select
                className="cf-field shrink-0"
                style={{ minHeight: 32, maxWidth: 150 }}
                value={templateId}
                onChange={(event) => chooseTemplate(event.target.value)}
                aria-label="Шаблон смены"
              >
                <option value="">Шаблон…</option>
                {templates.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}: {shiftLabel({ ...item.shift, serviceCenterId: "", employeeId: "", day: 1 })}
                  </option>
                ))}
              </select>
            </div>
          )}

          {canEdit && (
            <div className="flex flex-wrap items-center gap-cf-2">
              <button
                type="button"
                onClick={() => setSelectMode((value) => !value)}
                className={`cf-btn ${selectMode ? "cf-btn--primary" : "cf-btn--ghost"}`}
                style={{ minHeight: 32 }}
              >
                {selectMode ? `Выбрано: ${selected.size} · Готово` : "Выбрать несколько"}
              </button>
              {selectMode && (
                <button type="button" onClick={selectAll} className="cf-btn cf-btn--ghost" style={{ minHeight: 32 }}>
                  Всё
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setTemplateShift(quickShift === "custom" || quickShift === null ? { ...EMPTY_FORM } : { ...quickShift });
                  setTemplateId("");
                  setTemplateDialog(true);
                }}
                className="cf-btn cf-btn--ghost"
                style={{ minHeight: 32 }}
              >
                Шаблоны
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                className="cf-btn cf-btn--ghost text-cf-err"
                style={{ minHeight: 32 }}
              >
                Очистить месяц
              </button>
              <span className="text-[10px] text-cf-muted">
                {canEdit
                  ? selectMode
                    ? "Тап — выделить, затем применьте пресет или очистите."
                    : quickShift === "custom"
                      ? "Тап по дню откроет ручной ввод."
                      : "Тап по дню применит выбранный пресет."
                  : "Изменять график может администратор или управляющий."}
              </span>
            </div>
          )}
        </div>
      </header>

      <div className={`min-h-0 flex-1 overflow-x-auto ${selectMode ? "pb-20" : ""}`}>
        {error && (
          <div
            role="alert"
            className="m-cf-3 flex flex-wrap items-center gap-cf-2 rounded-cf border border-cf-border bg-cf-card p-cf-2 text-[12px] text-cf-err"
          >
            <span className="min-w-0 flex-1">{error}</span>
            <button type="button" className="cf-btn cf-btn--ghost" disabled={loading} onClick={retry}>
              Повторить
            </button>
          </div>
        )}

        {pendingCount > 0 && (
          <div
            role="status"
            className="m-cf-3 mt-0 flex flex-wrap items-center gap-cf-2 rounded-cf border border-cf-border bg-cf-warn-bg p-cf-2 text-[12px] text-cf-warn"
          >
            <span className="min-w-0 flex-1">
              Смен в очереди: {pendingCount}. Они отправятся на сервер по порядку, когда он будет доступен.
            </span>
            <button type="button" className="cf-btn cf-btn--ghost" onClick={() => void flushQueue()}>
              Отправить
            </button>
          </div>
        )}

        {info && (
          <div
            role="status"
            className="m-cf-3 mt-0 flex flex-wrap items-center gap-cf-2 rounded-cf border border-cf-border bg-cf-soft p-cf-2 text-[12px] text-cf-muted"
          >
            <span className="min-w-0 flex-1">{info}</span>
            <button type="button" className="text-cf-text underline" onClick={() => setInfo("")}>
              Скрыть
            </button>
          </div>
        )}

        {loading ? (
          <div className="p-cf-4">
            <Skeleton count={4} />
          </div>
        ) : groups.length === 0 ? (
          <p className="p-cf-4 text-[13px] text-cf-muted">
            Справочник сотрудников пуст. Откройте CrmFix с установленным CFMod и обновите
            настройки расширения — филиалы и сотрудники сохранятся на сервере.
          </p>
        ) : (
          <>
            {/* Компактный телефон: одна неделя, карточки сотрудников, крупные ячейки. */}
            <div className="space-y-cf-2 p-cf-3 md:hidden">
              <div className="flex items-center justify-between gap-cf-2">
                <button
                  type="button"
                  className="cf-icon-btn"
                  disabled={week === 0}
                  onClick={() => setWeek((value) => Math.max(0, value - 1))}
                  aria-label="Предыдущая неделя"
                >
                  <ChevronIcon className="h-4 w-4 rotate-180" />
                </button>
                <span className="text-[12px] font-medium text-cf-text">
                  {weekDays[0]}–{weekDays[weekDays.length - 1]} · неделя {week + 1}/{weeks.length}
                </span>
                <button
                  type="button"
                  className="cf-icon-btn"
                  disabled={week >= weeks.length - 1}
                  onClick={() => setWeek((value) => Math.min(weeks.length - 1, value + 1))}
                  aria-label="Следующая неделя"
                >
                  <ChevronIcon className="h-4 w-4" />
                </button>
              </div>

              {groups.map((group) => (
                <section key={group.id || "orphans"} className="cf-card-app p-cf-3">
                  <h3 className="mb-cf-2 text-[10px] font-medium uppercase tracking-[0.06em] text-cf-muted">
                    {group.title}
                  </h3>
                  <div className="space-y-cf-3">
                    {group.employees.map((person) => {
                      const center = person.serviceCenterId;
                      const total = days.reduce((sum, day) => {
                        const shift = shifts.get(cellKey(center, person.id, day));
                        return sum + (shift && shift.start ? 1 : 0);
                      }, 0);
                      return (
                        <div key={`${center}-${person.id}`}>
                          <div className="mb-cf-1 flex items-baseline justify-between gap-cf-2">
                            <span className="truncate text-[12px] font-medium text-cf-text">{person.name}</span>
                            <span className="shrink-0 text-[10px] text-cf-muted-2">{total} смен</span>
                          </div>
                          <div className="grid grid-cols-7 gap-cf-1">
                            {weekDays.map((day) => (
                              <div key={day} className="text-center">
                                <span className="block text-[9px] text-cf-muted-2">
                                  {WEEKDAYS[new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, day).getDay()]}
                                </span>
                                {renderCell(
                                  { serviceCenterId: center, employeeId: person.id, name: person.name, day },
                                  true
                                )}
                                <span className="block text-[9px] text-cf-muted-2">{day}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>

            {/* Компьютер: вся таблица месяца с закреплёнными заголовками. */}
            <table className="hidden w-full border-collapse text-[11px] md:table">
              <thead>
                <tr>
                  <th
                    scope="col"
                    className="sticky left-0 top-0 z-20 border-b border-r border-cf-border bg-cf-card px-cf-2 py-cf-2 text-left font-medium text-cf-muted"
                    style={{ minWidth: 148 }}
                  >
                    Сотрудник
                  </th>
                  {days.map((day) => (
                    <th
                      key={day}
                      scope="col"
                      className={`sticky top-0 z-10 border-b border-l border-cf-border-soft px-0 py-1 text-center font-medium ${
                        isWeekend(month, day) ? "bg-cf-soft-2 text-cf-muted" : "bg-cf-card text-cf-muted"
                      }`}
                      style={{ minWidth: 44 }}
                    >
                      <span className="block text-[11px] text-cf-text">{day}</span>
                      <span className="block text-[9px] uppercase text-cf-muted-2">
                        {WEEKDAYS[new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, day).getDay()]}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              {groups.map((group) => (
                <tbody key={group.id || "orphans"}>
                  <tr>
                    <th
                      scope="colgroup"
                      colSpan={days.length + 1}
                      className="sticky left-0 border-b border-cf-border-soft bg-cf-soft-2 px-cf-3 py-cf-1 text-left text-[10px] font-medium uppercase tracking-[0.06em] text-cf-muted"
                    >
                      {group.title}
                    </th>
                  </tr>
                  {group.employees.map((person) => {
                    const center = person.serviceCenterId;
                    const total = days.reduce((sum, day) => {
                      const shift = shifts.get(cellKey(center, person.id, day));
                      return sum + (shift && shift.start ? 1 : 0);
                    }, 0);
                    return (
                      <tr key={`${center}-${person.id}`}>
                        <th
                          scope="row"
                          className="sticky left-0 z-10 border-b border-r border-cf-border-soft bg-cf-card px-cf-2 py-cf-1 text-left align-middle font-normal"
                          style={{ minWidth: 148 }}
                        >
                          <span className="block truncate text-[12px] font-medium text-cf-text">{person.name}</span>
                          <span className="block truncate text-[10px] text-cf-muted-2">
                            {person.position ? `${person.position} · ` : ""}
                            {total} смен
                          </span>
                        </th>
                        {days.map((day) => (
                          <td
                            key={day}
                            className={`border-b border-l border-cf-border-soft px-0 py-0 text-center ${
                              isWeekend(month, day) ? "bg-cf-soft-2" : ""
                            }`}
                            style={{ minWidth: 44 }}
                          >
                            {renderCell(
                              { serviceCenterId: center, employeeId: person.id, name: person.name, day },
                              false
                            )}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              ))}
            </table>
          </>
        )}
      </div>

      {selectMode && selected.size > 0 && (
        <div
          className="fixed inset-x-0 bottom-0 z-40 border-t border-cf-border bg-cf-card p-cf-2"
          style={{ paddingBottom: "max(0.5rem, env(safe-area-inset-bottom, 0px))" }}
        >
          <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-cf-2">
            <span className="text-[12px] font-medium text-cf-text">Выбрано: {selected.size}</span>
            <button
              type="button"
              className="cf-btn cf-btn--primary"
              disabled={saving || quickShift === "custom"}
              onClick={() => void applyCells(Array.from(selected.values()), quickShift === "custom" ? null : quickShift)}
            >
              Применить
            </button>
            <button
              type="button"
              className="cf-btn cf-btn--ghost"
              disabled={saving}
              onClick={() => void applyCells(Array.from(selected.values()), null)}
            >
              Очистить смены
            </button>
            <button type="button" className="cf-btn cf-btn--ghost" onClick={() => setSelected(new Map())}>
              Снять выделение
            </button>
          </div>
        </div>
      )}

      {editing && (
        <div className="fixed inset-0 z-[60] flex items-end justify-center" role="presentation">
          <div
            aria-hidden="true"
            onClick={() => {
              if (!saving) setEditing(null);
            }}
            className="absolute inset-0"
            style={{ background: "var(--cf-overlay)" }}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Смена сотрудника"
            className="relative w-full max-w-md rounded-t-cf border border-cf-border bg-cf-surface p-cf-3"
            style={{
              paddingBottom: "max(0.75rem, env(safe-area-inset-bottom, 0px))",
              boxShadow: "var(--cf-shadow-2)"
            }}
          >
            <div className="flex items-start justify-between gap-cf-2">
              <div className="min-w-0">
                <p className="truncate text-[13px] font-medium text-cf-text">
                  {editing ? editing.name : `Выбранные ячейки: ${selected.size}`}
                </p>
                <p className="truncate text-[11px] text-cf-muted">
                  {editing ? `${editing.day} ${editingDate}` : "Применим одну смену ко всем выделенным дням"}
                </p>
              </div>
              <button type="button" onClick={() => setEditing(null)} aria-label="Закрыть смену" className="cf-icon-btn shrink-0">
                <CloseIcon className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-cf-3 grid grid-cols-3 gap-cf-2">
              {PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    const cells = editing ? [editing] : Array.from(selected.values());
                    void applyCells(cells, preset.shift === "custom" ? null : preset.shift);
                  }}
                  className="rounded-cf border border-cf-border px-cf-2 text-[12px] font-medium text-cf-text transition-colors hover:bg-cf-soft disabled:opacity-50"
                  style={{ minHeight: 44, background: "var(--cf-glass)" }}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div className="mt-cf-3 grid grid-cols-2 gap-cf-2">
              <label className="flex flex-col gap-1 text-[11px] text-cf-muted">
                С
                <input
                  type="time"
                  className="cf-field"
                  value={form.start}
                  onChange={(event) => setForm((current) => ({ ...current, start: event.target.value, code: "" }))}
                />
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-cf-muted">
                До
                <input
                  type="time"
                  className="cf-field"
                  value={form.end}
                  onChange={(event) => setForm((current) => ({ ...current, end: event.target.value, code: "" }))}
                />
              </label>
            </div>
            <label className="mt-cf-2 block text-[11px] text-cf-muted">
              Код (В, О)
              <input
                className="cf-field mt-cf-1"
                value={form.code}
                maxLength={8}
                onChange={(event) => setForm((current) => ({ ...current, code: event.target.value, start: "", end: "" }))}
              />
            </label>

            <button
              type="button"
              disabled={saving || !validShift(form)}
              onClick={() => {
                const cells = editing ? [editing] : Array.from(selected.values());
                void applyCells(cells, { ...form });
              }}
              className="cf-btn cf-btn--primary mt-cf-2 w-full"
              style={{ minHeight: 44 }}
            >
              {saving ? "Сохраняю…" : "Сохранить смену"}
            </button>
          </div>
        </div>
      )}

      {templateDialog && (
        <div className="fixed inset-0 z-[70] flex items-end justify-center" role="presentation">
          <div
            aria-hidden="true"
            onClick={() => {
              if (!saving) setTemplateDialog(false);
            }}
            className="absolute inset-0"
            style={{ background: "var(--cf-overlay)" }}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Шаблоны смен"
            className="relative max-h-[80dvh] w-full max-w-md overflow-y-auto rounded-t-cf border border-cf-border bg-cf-surface p-cf-3"
            style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom, 0px))" }}
          >
            <div className="flex items-start justify-between gap-cf-2">
              <div>
                <h2 className="text-[14px] font-medium text-cf-text">Шаблоны смен</h2>
                <p className="text-[11px] text-cf-muted">Сохраните текущий вариант и применяйте тапом.</p>
              </div>
              <button type="button" onClick={() => setTemplateDialog(false)} aria-label="Закрыть" className="cf-icon-btn">
                <CloseIcon className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-cf-3 grid grid-cols-3 gap-cf-2">
              {PRESETS.filter((item) => item.shift !== "custom").map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => setTemplateShift(shiftDraft(preset.shift))}
                  className="rounded-cf border border-cf-border px-cf-2 text-[12px] text-cf-text"
                  style={{ minHeight: 40 }}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <div className="mt-cf-2 grid grid-cols-2 gap-cf-2">
              <label className="flex flex-col gap-1 text-[11px] text-cf-muted">
                С
                <input
                  type="time"
                  className="cf-field"
                  value={templateShift.start}
                  onChange={(event) => setTemplateShift((current) => ({ ...current, start: event.target.value, code: "" }))}
                />
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-cf-muted">
                До
                <input
                  type="time"
                  className="cf-field"
                  value={templateShift.end}
                  onChange={(event) => setTemplateShift((current) => ({ ...current, end: event.target.value, code: "" }))}
                />
              </label>
            </div>
            <input
              className="cf-field mt-cf-2"
              placeholder="Название шаблона"
              value={templateName}
              maxLength={60}
              onChange={(event) => setTemplateName(event.target.value)}
            />
            <button
              type="button"
              className="cf-btn cf-btn--primary mt-cf-2 w-full"
              disabled={saving || !templateName.trim() || !validShift(templateShift)}
              onClick={() => void saveTemplate()}
            >
              Сохранить шаблон
            </button>

            <div className="mt-cf-4 space-y-cf-1 border-t border-cf-border-soft pt-cf-2">
              {templates.length === 0 && <p className="text-[12px] text-cf-muted">Шаблонов пока нет.</p>}
              {templates.map((item) => (
                <div key={item.id} className="flex items-center gap-cf-2 rounded-cf bg-cf-soft px-cf-2 py-cf-2">
                  <button
                    type="button"
                    className="min-w-0 flex-1 text-left text-[12px] text-cf-text"
                    onClick={() => {
                      chooseTemplate(item.id);
                      setTemplateDialog(false);
                    }}
                  >
                    <span className="block truncate font-medium">{item.name}</span>
                    <span className="block text-[11px] text-cf-muted">
                      {shiftLabel({ ...item.shift, serviceCenterId: "", employeeId: "", day: 1 }) || "Пустой"}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="cf-icon-btn shrink-0 text-cf-err"
                    disabled={saving}
                    aria-label={`Удалить шаблон ${item.name}`}
                    onClick={() => void removeTemplate(item.id)}
                  >
                    <CloseIcon className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {confirmClear && (
        <ConfirmDialog
          title="Очистить все смены?"
          description={`Удалятся смены в выбранном месяце (${days.length} дней) у всех сотрудников текущего списка. Операцию можно повторить через очередь, если сервер недоступен.`}
          confirmLabel="Очистить"
          tone="danger"
          busy={saving}
          onCancel={() => setConfirmClear(false)}
          onConfirm={clearMonth}
        />
      )}
    </div>
  );
}
