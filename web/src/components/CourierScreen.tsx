import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, errorText, isRetryableError } from "../api";
import { DIRECTORY_CACHE_KEY, loadCache, saveCache } from "../offline";
import { readSessionValue, writeSessionValue } from "../roles";
import type { CourierDirectory, CourierJob, CourierStatus, Role } from "../types";
import { Skeleton } from "./Skeleton";

const STATUS_LABEL: Record<CourierStatus, string> = {
  new: "Новое",
  picked_up: "Забрал",
  delivering: "Ожидает прихода",
  delivered: "Принято в склад",
  cancelled: "Отменено",
  failed: "Ошибка прихода"
};

const STATUS_TONE: Record<CourierStatus, string> = {
  new: "text-cf-primary",
  picked_up: "text-cf-text",
  delivering: "text-cf-muted",
  delivered: "text-cf-ok",
  cancelled: "text-cf-muted",
  failed: "text-cf-err"
};

interface Props {
  role: Role;
  onChangeRole: (role: Role) => void;
  /** Встроенный режим: без своей шапки и внешнего контейнера. */
  embedded?: boolean;
  /** Курьеру выбор сотрудника не нужен. */
  hideEmployee?: boolean;
}

type ActionStatus = "picked_up" | "delivered" | "cancelled" | "correction" | "retry";

interface QueuedAction {
  id: string;
  jobId: string;
  body: {
    status: ActionStatus;
    courierId?: string;
    courierName?: string;
    removedItemIds?: string[];
  };
}

const JOBS_CACHE_KEY = "cfmod.client.courier.jobs.v1";
const QUEUE_KEY = "cfmod.client.courier.queue.v1";

function readQueue(): QueuedAction[] {
  const stored = loadCache<unknown>(QUEUE_KEY);
  if (!Array.isArray(stored)) return [];
  return stored.filter((item): item is QueuedAction => {
    if (!item || typeof item !== "object") return false;
    const action = item as Partial<QueuedAction>;
    return (
      typeof action.id === "string" &&
      typeof action.jobId === "string" &&
      Boolean(action.body) &&
      typeof action.body?.status === "string"
    );
  });
}

function writeQueue(queue: QueuedAction[]): void {
  saveCache(QUEUE_KEY, queue);
}

function jobsCacheKey(serviceCenterId: string, statusFilter: string): string {
  return `${serviceCenterId}|${statusFilter}`;
}

function readJobsCache(serviceCenterId: string, statusFilter: string): CourierJob[] | null {
  const map = loadCache<Record<string, CourierJob[]>>(JOBS_CACHE_KEY);
  const list = map?.[jobsCacheKey(serviceCenterId, statusFilter)];
  return Array.isArray(list) ? list : null;
}

function writeJobsCache(serviceCenterId: string, statusFilter: string, jobs: CourierJob[]): void {
  const map = loadCache<Record<string, CourierJob[]>>(JOBS_CACHE_KEY) ?? {};
  map[jobsCacheKey(serviceCenterId, statusFilter)] = jobs;
  saveCache(JOBS_CACHE_KEY, map);
}

/** Оптимистичное состояние задания, повторяющее правила сервера. */
function applyLocalStatus(
  job: CourierJob,
  status: ActionStatus,
  removedItemIds?: string[]
): CourierJob {
  const now = new Date().toISOString();
  if (status === "picked_up" || status === "retry") {
    return { ...job, status: "picked_up", result: null, updatedAt: now };
  }
  if (status === "delivered") {
    return { ...job, status: "delivering", result: null, updatedAt: now };
  }
  if (status === "cancelled") {
    return { ...job, status: "cancelled", updatedAt: now };
  }
  const remove = new Set(removedItemIds ?? []);
  const items = job.items.filter((item) => !remove.has(item.id));
  const nextStatus: CourierStatus = !items.length
    ? "cancelled"
    : job.status === "delivering"
      ? "picked_up"
      : job.status;
  return { ...job, items, status: nextStatus, result: null, updatedAt: now };
}

/**
 * Экран курьера/диспетчера: филиал и сотрудник из справочника CrmFix,
 * задания доставки и действия, которые меняют статус на локальном сервере.
 * Реальный приход в склад CrmFix выполняет расширение по команде сервера.
 */
export function CourierScreen({ role, onChangeRole, embedded = false, hideEmployee = false }: Props) {
  const [directory, setDirectory] = useState<CourierDirectory | null>(null);
  const [serviceCenterId, setServiceCenterId] = useState(() => readSessionValue("serviceCenter"));
  const [employeeId, setEmployeeId] = useState(() => readSessionValue("employee"));
  const [jobs, setJobs] = useState<CourierJob[]>([]);
  const [statusFilter, setStatusFilter] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState("");
  const [correctionId, setCorrectionId] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pendingCount, setPendingCount] = useState(() => readQueue().length);
  const [info, setInfo] = useState("");
  const flushingRef = useRef(false);

  const loadDirectory = useCallback(async () => {
    try {
      const data = await api.courier.directory();
      setDirectory(data);
      saveCache(DIRECTORY_CACHE_KEY, data);
      setServiceCenterId((current) => {
        if (current) return current;
        const first = data.serviceCenters[0]?.id || "";
        if (first) writeSessionValue("serviceCenter", first);
        return first;
      });
    } catch (err) {
      const cached = loadCache<CourierDirectory>(DIRECTORY_CACHE_KEY);
      if (cached && Array.isArray(cached.serviceCenters)) {
        setDirectory(cached);
        setServiceCenterId((current) => {
          if (current) return current;
          const first = cached.serviceCenters[0]?.id || "";
          if (first) writeSessionValue("serviceCenter", first);
          return first;
        });
      } else {
        setError(errorText(err));
      }
    }
  }, []);

  const effectiveStatus = role === "dispatcher" ? statusFilter : "";

  const loadJobs = useCallback(async () => {
    if (!serviceCenterId) {
      setJobs([]);
      setLoading(false);
      return;
    }
    try {
      const list = await api.courier.jobs({ serviceCenterId, status: effectiveStatus });
      setJobs(list);
      writeJobsCache(serviceCenterId, effectiveStatus, list);
      setError("");
    } catch (err) {
      const cached = readJobsCache(serviceCenterId, effectiveStatus);
      if (cached) setJobs(cached);
      else setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [serviceCenterId, effectiveStatus]);

  /** Отправляет накопленные действия курьера строго по порядку. */
  const flushQueue = useCallback(async (): Promise<void> => {
    if (flushingRef.current) return;
    flushingRef.current = true;
    try {
      let queue = readQueue();
      let sentAny = false;
      while (queue.length > 0) {
        const action = queue[0];
        try {
          await api.courier.setStatus(action.jobId, action.body);
        } catch (err) {
          if (isRetryableError(err)) {
            setPendingCount(queue.length);
            return;
          }
          // Сервер отклонил действие окончательно: убираем его, чтобы не блокировать остальные.
          setError(errorText(err));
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
        setInfo("Очередь действий отправлена на сервер.");
        setError("");
        await loadJobs();
      }
    } finally {
      flushingRef.current = false;
    }
  }, [loadJobs]);

  const reload = useCallback(async () => {
    setError("");
    setLoading(true);
    await flushQueue();
    await loadDirectory();
    await loadJobs();
  }, [flushQueue, loadDirectory, loadJobs]);

  useEffect(() => {
    void loadDirectory();
    void flushQueue();
    const handleOnline = (): void => {
      void flushQueue();
      void loadDirectory();
    };
    window.addEventListener("online", handleOnline);
    return () => window.removeEventListener("online", handleOnline);
  }, [loadDirectory, flushQueue]);

  useEffect(() => {
    setLoading(true);
    void loadJobs();
  }, [loadJobs]);

  // Веб-клиент не получает push из расширения: обновляем список нечасто.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (readQueue().length > 0) void flushQueue();
      else if (!busyId) void loadJobs();
    }, 15000);
    return () => window.clearInterval(timer);
  }, [busyId, flushQueue, loadJobs]);

  const employees = useMemo(() => {
    const list = directory?.employees ?? [];
    return serviceCenterId
      ? list.filter((person) => person.serviceCenterId === serviceCenterId)
      : list;
  }, [directory, serviceCenterId]);

  const employee = employees.find((person) => person.id === employeeId) || null;

  async function act(
    job: CourierJob,
    status: ActionStatus,
    extra: { removedItemIds?: string[] } = {}
  ) {
    if (busyId) return;
    setBusyId(job.id);
    setError("");
    setInfo("");
    const body = {
      status,
      courierId: employee?.id || "",
      courierName: employee?.name || "",
      ...extra
    };
    try {
      await api.courier.setStatus(job.id, body);
      setCorrectionId("");
      setSelected(new Set());
      await loadJobs();
    } catch (err) {
      if (isRetryableError(err)) {
        const queue = [
          ...readQueue(),
          { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, jobId: job.id, body }
        ];
        writeQueue(queue);
        setPendingCount(queue.length);
        const update = (item: CourierJob): CourierJob =>
          item.id === job.id ? applyLocalStatus(item, status, extra.removedItemIds) : item;
        setJobs((current) => {
          const next = current.map(update);
          writeJobsCache(serviceCenterId, effectiveStatus, next);
          return next;
        });
        setCorrectionId("");
        setSelected(new Set());
        setInfo("Нет связи. Действие сохранено в очередь и отправится автоматически.");
      } else {
        setError(errorText(err));
      }
    } finally {
      setBusyId("");
    }
  }

  function toggleItem(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const isDispatcher = role === "dispatcher";

  return (
    <div className={embedded ? "text-cf-text" : "min-h-dvh bg-cf-bg text-cf-text"}>
      {!embedded && <header className="sticky top-0 z-20 border-b border-cf-border bg-cf-card">
        <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center gap-cf-2 px-cf-3 py-cf-2">
          <div className="min-w-0 flex-1">
            <h1 className="text-[15px] font-semibold leading-tight">
              {isDispatcher ? "Диспетчер" : "Курьер"}
            </h1>
            <p className="text-[11px] text-cf-muted">
              Задания доставки · приход в склад выполняет расширение CFMod
            </p>
          </div>
          <button type="button" className="cf-btn" onClick={() => onChangeRole("planner")}>
            Планер
          </button>
          <button type="button" className="cf-btn" onClick={() => onChangeRole("dispatcher")}>
            Роль
          </button>
        </div>
      </header>}

      <main className={embedded ? "space-y-cf-3" : "mx-auto w-full max-w-3xl space-y-cf-3 p-cf-3"}>
        <section className="rounded-cf-lg border border-cf-border bg-cf-card p-cf-3">
          <div className="grid gap-cf-2 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs text-cf-muted">
              Сервисный центр
              <select
                className="cf-field"
                value={serviceCenterId}
                onChange={(event) => {
                  setServiceCenterId(event.target.value);
                  writeSessionValue("serviceCenter", event.target.value);
                  setEmployeeId("");
                  writeSessionValue("employee", "");
                }}
              >
                <option value="">— выберите СЦ —</option>
                {(directory?.serviceCenters ?? []).map((center) => (
                  <option key={center.id} value={center.id}>
                    {center.code ? `${center.code} · ` : ""}{center.name}
                  </option>
                ))}
              </select>
            </label>
            {!hideEmployee && (
            <label className="flex flex-col gap-1 text-xs text-cf-muted">
              Сотрудник
              <select
                className="cf-field"
                value={employeeId}
                onChange={(event) => {
                  setEmployeeId(event.target.value);
                  writeSessionValue("employee", event.target.value);
                }}
              >
                <option value="">— выберите сотрудника —</option>
                {employees.map((person) => (
                  <option key={`${person.id}-${person.serviceCenterId}`} value={person.id}>
                    {person.name}{person.position ? ` · ${person.position}` : ""}
                  </option>
                ))}
              </select>
            </label>)}
          </div>
          {!directory?.serviceCenters.length && (
            <p className="mt-cf-2 text-xs text-cf-muted">
              Справочник пуст. Откройте CrmFix с установленным CFMod и нажмите «Обновить»
              в настройках расширения — филиалы и сотрудники сохранятся на сервере.
            </p>
          )}
          {isDispatcher && (
            <div className="mt-cf-2 flex flex-wrap items-center gap-cf-2">
              <label className="text-xs text-cf-muted" htmlFor="courier-status">Статус</label>
              <select
                id="courier-status"
                className="cf-field max-w-[220px]"
                value={statusFilter}
                onChange={(event) => setStatusFilter(event.target.value)}
              >
                <option value="">Все статусы</option>
                {Object.entries(STATUS_LABEL).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </div>
          )}
        </section>

        {error && (
          <div
            className="flex flex-wrap items-center gap-cf-2 rounded-cf border border-cf-border bg-cf-card p-cf-2 text-sm text-cf-err"
            role="alert"
          >
            <span className="min-w-0 flex-1">{error}</span>
            <button
              type="button"
              className="cf-btn cf-btn--ghost"
              disabled={loading}
              onClick={() => void reload()}
            >
              Повторить
            </button>
          </div>
        )}

        {pendingCount > 0 && (
          <div
            role="status"
            className="flex flex-wrap items-center gap-cf-2 rounded-cf border border-cf-border bg-cf-warn-bg p-cf-2 text-[11px] text-cf-warn"
          >
            <span className="min-w-0 flex-1">
              Действий в очереди: {pendingCount}. Они отправятся на сервер по порядку, когда он будет
              доступен.
            </span>
            <button
              type="button"
              className="cf-btn cf-btn--ghost shrink-0"
              onClick={() => void flushQueue()}
            >
              Отправить
            </button>
          </div>
        )}

        {info && (
          <div
            role="status"
            className="flex flex-wrap items-center gap-cf-2 rounded-cf border border-cf-border bg-cf-soft p-cf-2 text-[11px] text-cf-muted"
          >
            <span className="min-w-0 flex-1">{info}</span>
            <button type="button" className="text-cf-text underline" onClick={() => setInfo("")}>
              Скрыть
            </button>
          </div>
        )}

        {loading ? (
          <div className="p-cf-3">
            <Skeleton count={3} />
          </div>
        ) : jobs.length === 0 ? (
          <div className="p-cf-3 text-sm text-cf-muted">
            Заданий нет. Они появятся после сверки заказов в расширении CFMod.
          </div>
        ) : (
          <div className="space-y-cf-2">
            {jobs.map((job) => {
              const busy = busyId === job.id;
              const correcting = correctionId === job.id;
              return (
                <article key={job.id} className="rounded-cf-lg border border-cf-border bg-cf-card p-cf-3">
                  <div className="flex flex-wrap items-baseline gap-cf-2">
                    <strong className="text-sm">Заказ №{job.orderNum || "без номера"}</strong>
                    <span className="text-xs text-cf-muted">{job.supplierLabel}</span>
                    <span className={`ml-auto text-xs font-semibold ${STATUS_TONE[job.status]}`}>
                      {STATUS_LABEL[job.status]}
                    </span>
                  </div>
                  {job.courierName && (
                    <div className="mt-1 text-[11px] text-cf-muted">Курьер: {job.courierName}</div>
                  )}
                  {job.result?.error && (
                    <div className="mt-1 text-xs text-cf-err">{job.result.error}</div>
                  )}
                  <ul className="mt-cf-2 space-y-1">
                    {job.items.map((item) => (
                      <li key={item.id} className="flex items-center gap-cf-2 text-xs">
                        {correcting && (
                          <input
                            type="checkbox"
                            className="h-4 w-4"
                            checked={selected.has(item.id)}
                            onChange={() => toggleItem(item.id)}
                            aria-label={`Удалить ${item.name}`}
                          />
                        )}
                        <span className="min-w-0 flex-1 truncate">{item.name}</span>
                        <span className="text-cf-muted">{item.qty} шт.</span>
                        <span className="font-semibold">{item.price.toLocaleString("ru-RU")} ₽</span>
                      </li>
                    ))}
                  </ul>
                  <div className="mt-cf-2 flex flex-wrap gap-cf-2">
                    {(job.status === "new" || job.status === "failed") && (
                      <button type="button" className="cf-btn cf-btn--primary" disabled={busy}
                        onClick={() => void act(job, "picked_up")}>Забрал</button>
                    )}
                    {job.status === "picked_up" && (
                      <button type="button" className="cf-btn cf-btn--primary" disabled={busy}
                        onClick={() => void act(job, "delivered")}>Отгрузил</button>
                    )}
                    {job.status === "failed" && (
                      <button type="button" className="cf-btn" disabled={busy}
                        onClick={() => void act(job, "retry")}>Повторить</button>
                    )}
                    {["new", "picked_up", "delivering", "failed"].includes(job.status) && (
                      <button type="button" className="cf-btn" disabled={busy}
                        onClick={() => void act(job, "cancelled")}>Отменил</button>
                    )}
                    {["new", "picked_up", "delivering", "failed"].includes(job.status) && (
                      <button type="button" className="cf-btn" disabled={busy}
                        onClick={() => {
                          setCorrectionId(correcting ? "" : job.id);
                          setSelected(new Set());
                        }}>
                        {correcting ? "Свернуть" : "Корректировка"}
                      </button>
                    )}
                    {correcting && (
                      <button type="button" className="cf-btn cf-btn--primary"
                        disabled={busy || selected.size === 0}
                        onClick={() => void act(job, "correction", { removedItemIds: [...selected] })}>
                        Удалить выбранные ({selected.size})
                      </button>
                    )}
                  </div>
                  {job.status === "delivering" && (
                    <div className="mt-1 text-[11px] text-cf-muted">
                      Команда отправлена. Расширение оприходует позиции в склад CrmFix.
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}
