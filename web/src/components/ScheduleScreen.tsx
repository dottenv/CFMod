import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, errorText, isRetryableError } from "../api";
import { DIRECTORY_CACHE_KEY, loadCache, saveCache } from "../offline";
import { writeSessionValue } from "../roles";
import type { AccountUser, CourierDirectory, ScheduleShift } from "../types";
import { ChevronIcon, CloseIcon } from "./Icons";
import { Skeleton } from "./Skeleton";

const WEEKDAYS = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];

interface ShiftDraft {
  start: string;
  end: string;
  code: string;
}

/** Быстрые варианты для телефона: тап по дню — тап по пресету. */
const PRESETS: Array<{ label: string; shift: ShiftDraft | null }> = [
  { label: "9–18", shift: { start: "09:00", end: "18:00", code: "" } },
  { label: "10–19", shift: { start: "10:00", end: "19:00", code: "" } },
  { label: "12–21", shift: { start: "12:00", end: "21:00", code: "" } },
  { label: "В", shift: { start: "", end: "", code: "В" } },
  { label: "О", shift: { start: "", end: "", code: "О" } },
  { label: "Убрать", shift: null }
];

interface Editing {
  serviceCenterId: string;
  employeeId: string;
  name: string;
  day: number;
}

const EMPTY_FORM: ShiftDraft = { start: "", end: "", code: "" };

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
function enqueueShift(op: QueuedShift): number {
  const queue = readQueue().filter(
    (item) =>
      !(
        item.month === op.month &&
        item.serviceCenterId === op.serviceCenterId &&
        item.employeeId === op.employeeId &&
        item.day === op.day
      )
  );
  queue.push(op);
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
 * «График работы»: табель смен по всем сервисам сразу — редактор веб-клиента.
 * Просмотр на весь экран открывает расширение кнопкой «График» рядом с
 * «Маркетом»; здесь администратор ставит смены тапом по дню, остальные видят
 * только чтение — это же правило проверяет сервер на PUT /api/schedule.
 */
export function ScheduleScreen({ user, onClose }: Props) {
  // Редактировать график могут администратор и управляющий (manager).
  const canEdit = user.role === "admin" || user.role === "manager";
  const [month, setMonth] = useState(() => monthKey(new Date()));
  // По умолчанию показываем все сервисы, чтобы в табеле были видны все сотрудники.
  const [centerId, setCenterId] = useState("");
  const [directory, setDirectory] = useState<CourierDirectory | null>(null);
  const [shifts, setShifts] = useState<Map<string, ScheduleShift>>(new Map());
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<Editing | null>(null);
  const [form, setForm] = useState<ShiftDraft>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [pendingCount, setPendingCount] = useState(() => readQueue().length);
  const [info, setInfo] = useState("");
  const flushingRef = useRef(false);

  // Филиалы и сотрудники приходят из того же справочника, что и у курьера.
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

  useEffect(() => {
    void loadDirectory();
  }, [loadDirectory]);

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
  }, [flushQueue, loadDirectory, load]);

  const retry = useCallback(() => {
    setError("");
    void flushQueue().then(() => {
      void loadDirectory();
      void load();
    });
  }, [flushQueue, loadDirectory, load]);

  const dayCount = useMemo(() => {
    const [year, m] = month.split("-").map(Number);
    return new Date(year, m, 0).getDate();
  }, [month]);
  const days = useMemo(() => Array.from({ length: dayCount }, (_, index) => index + 1), [dayCount]);

  const groups = useMemo(() => {
    const centers = directory?.serviceCenters ?? [];
    const people = directory?.employees ?? [];
    const list = centers
      .filter((center) => !centerId || center.id === centerId)
      .map((center) => ({
        id: center.id,
        title: center.code ? `${center.code} · ${center.name}` : center.name,
        employees: people.filter((person) => person.serviceCenterId === center.id)
      }))
      .filter((group) => group.employees.length > 0);
    // Сотрудники без сервиса не должны молча выпадать из табеля.
    if (!centerId) {
      const known = new Set(centers.map((center) => center.id));
      const orphans = people.filter((person) => !known.has(person.serviceCenterId));
      if (orphans.length) list.push({ id: "", title: "Без сервиса", employees: orphans });
    }
    return list;
  }, [directory, centerId]);

  function stepMonth(delta: number): void {
    const [year, m] = month.split("-").map(Number);
    setMonth(monthKey(new Date(year, m - 1 + delta, 1)));
  }

  function openEditor(serviceCenterId: string, employeeId: string, name: string, day: number): void {
    if (!canEdit || !serviceCenterId) return;
    const current = shifts.get(cellKey(serviceCenterId, employeeId, day));
    setEditing({ serviceCenterId, employeeId, name, day });
    setForm({
      start: current?.start ?? "",
      end: current?.end ?? "",
      code: current?.code ?? ""
    });
  }

  async function applyShift(shift: ShiftDraft | null): Promise<void> {
    const target = editing;
    if (!target || !canEdit || saving) return;
    setSaving(true);
    setError("");
    setInfo("");
    const body: QueuedShift = {
      month,
      serviceCenterId: target.serviceCenterId,
      employeeId: target.employeeId,
      day: target.day,
      shift
    };
    const applyOptimistic = (stamp: string): void => {
      setShifts((current) => {
        const next = new Map(current);
        const key = cellKey(target.serviceCenterId, target.employeeId, target.day);
        if (shift) {
          next.set(key, {
            serviceCenterId: target.serviceCenterId,
            employeeId: target.employeeId,
            day: target.day,
            ...shift
          });
        } else {
          next.delete(key);
        }
        writeShiftsCache(month, centerId, Array.from(next.values()), stamp);
        return next;
      });
      setUpdatedAt(stamp);
      setEditing(null);
      setForm(EMPTY_FORM);
    };
    try {
      await api.schedule.set(body);
      applyOptimistic(new Date().toISOString());
    } catch (reason) {
      if (isRetryableError(reason)) {
        const count = enqueueShift(body);
        setPendingCount(count);
        applyOptimistic(new Date().toISOString());
        setInfo("Нет связи. Смена сохранена в очередь и отправится автоматически.");
      } else {
        setError(errorText(reason));
      }
    } finally {
      setSaving(false);
    }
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
        <div className="px-cf-3 pb-cf-2 pt-cf-2">
          <p className="mb-cf-1 text-[11px] text-cf-muted">
            {canEdit
              ? "Табель смен: нажмите на день сотрудника, чтобы поставить смену."
              : "Табель смен. Изменять график может администратор или управляющий."}
          </p>
          <div className="flex flex-wrap items-end gap-cf-2">
          <div className="flex items-center gap-cf-1">
            <button
              type="button"
              onClick={() => stepMonth(-1)}
              aria-label="Предыдущий месяц"
              className="cf-icon-btn"
            >
              <ChevronIcon className="h-4 w-4 rotate-180" />
            </button>
            <span className="min-w-[140px] text-center text-[13px] font-medium capitalize">
              {monthLabel(month)}
            </span>
            <button
              type="button"
              onClick={() => stepMonth(1)}
              aria-label="Следующий месяц"
              className="cf-icon-btn"
            >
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
                writeSessionValue("serviceCenter", event.target.value);
              }}
            >
              <option value="">Все сервисы</option>
              {(directory?.serviceCenters ?? []).map((center) => (
                <option key={center.id} value={center.id}>
                  {center.code ? `${center.code} · ` : ""}
                  {center.name}
                </option>
              ))}
            </select>
          </label>

          {updatedAt && (
            <span className="text-[10px] text-cf-muted-2">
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
            <button
              type="button"
              onClick={onClose}
              aria-label="Закрыть график работы"
              className="cf-icon-btn shrink-0"
            >
              <CloseIcon className="h-5 w-5" />
            </button>
          )}
          </div>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-x-auto">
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
              Смен в очереди: {pendingCount}. Они отправятся на сервер по порядку, когда он будет
              доступен.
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
          <table className="w-full border-collapse text-[11px]">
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
                        <span className="block truncate text-[12px] font-medium text-cf-text">
                          {person.name}
                        </span>
                        <span className="block truncate text-[10px] text-cf-muted-2">
                          {person.position ? `${person.position} · ` : ""}
                          {total} смен
                        </span>
                      </th>
                      {days.map((day) => {
                        const shift = shifts.get(cellKey(center, person.id, day));
                        const weekend = isWeekend(month, day);
                        const label = shiftLabel(shift);
                        const tone = shiftTone(shift);
                        return (
                          <td
                            key={day}
                            className={`border-b border-l border-cf-border-soft px-0 py-0 text-center ${
                              weekend ? "bg-cf-soft-2" : ""
                            }`}
                          >
                            {canEdit && center ? (
                              <button
                                type="button"
                                onClick={() => openEditor(center, person.id, person.name, day)}
                                aria-label={
                                  label
                                    ? `${person.name}, ${day} число: ${label}. Изменить смену`
                                    : `${person.name}, ${day} число: поставить смену`
                                }
                                className={`flex w-full items-center justify-center text-[10px] leading-none transition-colors hover:bg-cf-soft ${tone}`}
                                style={{ minWidth: 44, height: 40 }}
                              >
                                {label || "+"}
                              </button>
                            ) : (
                              <div
                                className={`flex items-center justify-center text-[10px] leading-none ${tone}`}
                                style={{ minWidth: 44, height: 36 }}
                              >
                                {label || "—"}
                              </div>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            ))}
          </table>
        )}
      </div>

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
                <p className="truncate text-[13px] font-medium text-cf-text">{editing.name}</p>
                <p className="truncate text-[11px] text-cf-muted">{editingDate}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditing(null)}
                aria-label="Закрыть смену"
                className="cf-icon-btn shrink-0"
              >
                <CloseIcon className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-cf-3 grid grid-cols-3 gap-cf-2">
              {PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  disabled={saving}
                  onClick={() => void applyShift(preset.shift)}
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
                  onChange={(event) =>
                    setForm((current) => ({ ...current, start: event.target.value, code: "" }))
                  }
                />
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-cf-muted">
                До
                <input
                  type="time"
                  className="cf-field"
                  value={form.end}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, end: event.target.value, code: "" }))
                  }
                />
              </label>
            </div>

            <button
              type="button"
              disabled={saving || !form.start || !form.end}
              onClick={() =>
                void applyShift({ start: form.start, end: form.end, code: form.code })
              }
              className="cf-btn cf-btn--primary mt-cf-2 w-full"
              style={{ minHeight: 44 }}
            >
              {saving ? "Сохраняю…" : "Сохранить смену"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
