import { TaskSchema } from "./contracts";
import { api, errorText, isNetworkError, isRetryableError, isUnauthorized } from "./api";
import { LIMITS } from "./constants";
import { KP_PRICING_DEFAULT } from "./types";
import type { Change, KpPricing, Task } from "./types";
import { startRealtime, type Realtime } from "./realtime";
import type {
  LocalTask,
  QueuedChange,
  Status,
  SyncChannel,
  SyncTone,
  TaskDraft
} from "./types";
import { makeTask, uid } from "./utils";

const K_TASKS = "cfmod.client.tasks.v1";
const K_QUEUE = "cfmod.client.queue.v1";
const K_SETTINGS = "cfmod.client.settings.v1";

export interface State {
  tasks: LocalTask[];
  revision: number;
  queue: QueuedChange[];
  /** Настройки КП, ожидающие отправки на сервер. */
  pendingKp: KpPricing | null;
  /** Доступность API проверяется запросами, а не только navigator.onLine. */
  online: boolean;
  busy: boolean;
  ready: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
  /** Сервер вернул 401: пока не будет новая cookie, данные недоступны. */
  unauthorized: boolean;
  channel: SyncChannel;
  assignee: string;
  kpPricing: KpPricing;
}

function loadJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Хранилище недоступно или заполнено — работает только память.
  }
}

function loadTasks(): LocalTask[] {
  const stored = loadJson(K_TASKS);
  const list = stored && typeof stored === "object" && "tasks" in stored ? stored.tasks : null;
  if (!Array.isArray(list)) return [];
  return list.flatMap((value) => {
    const parsed = TaskSchema.safeParse(value);
    return parsed.success ? [{ ...(parsed.data as Task) }] : [];
  });
}

function loadRevision(): number {
  const stored = loadJson(K_TASKS);
  if (stored && typeof stored === "object" && "revision" in stored) {
    const value = stored.revision;
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  }
  return 0;
}

function loadLastSyncAt(): string | null {
  const stored = loadJson(K_TASKS);
  if (stored && typeof stored === "object" && "lastSyncAt" in stored) {
    const value = stored.lastSyncAt;
    if (typeof value === "string" && !Number.isNaN(Date.parse(value))) return value;
  }
  return null;
}

function loadQueue(): QueuedChange[] {
  const stored = loadJson(K_QUEUE);
  if (!Array.isArray(stored)) return [];
  return stored.filter((item): item is QueuedChange => {
    if (!item || typeof item !== "object") return false;
    const change = item as Partial<QueuedChange>;
    return (
      typeof change.clientId === "string" &&
      typeof change.clientUpdatedAt === "string" &&
      typeof change.taskId === "string" &&
      (change.op === "upsert" || change.op === "delete") &&
      Boolean(change.task)
    );
  });
}

function normalizeKpPricing(value: unknown): KpPricing {
  const base = KP_PRICING_DEFAULT;
  const v = (value && typeof value === "object" ? value : {}) as Partial<KpPricing>;
  const minMargin = typeof v.minMargin === "number" && Number.isFinite(v.minMargin) ? Math.min(Math.max(v.minMargin, 0), 0.95) : base.minMargin;
  let discountTiers = Array.isArray(v.discountTiers)
    ? v.discountTiers.map((t) => ({ minItems: Math.max(1, Math.floor(Number(t?.minItems) || 0)), discount: Math.min(Math.max(Number(t?.discount) || 0, 0), 0.95) })).filter((t) => t.minItems >= 1).sort((a, b) => a.minItems - b.minItems)
    : base.discountTiers.map((x) => ({ ...x }));
  if (!discountTiers.length) discountTiers = base.discountTiers.map((x) => ({ ...x }));
  const pricingMode = v.pricingMode === "legacy" ? "legacy" : "smart";
  return {
    minMargin,
    discountTiers,
    pricingMode,
    ...(v.lineRules && typeof v.lineRules === "object" ? { lineRules: v.lineRules } : {})
  };
}

export { normalizeKpPricing };

function loadKpPricing(): KpPricing {
  const stored = loadJson(K_SETTINGS);
  if (stored && typeof stored === "object" && "kpPricing" in stored) {
    return normalizeKpPricing((stored as { kpPricing?: unknown }).kpPricing);
  }
  return { ...KP_PRICING_DEFAULT, discountTiers: KP_PRICING_DEFAULT.discountTiers.map((x) => ({ ...x })) };
}

function loadPendingKp(): KpPricing | null {
  const stored = loadJson(K_SETTINGS);
  if (stored && typeof stored === "object" && "pendingKp" in stored) {
    const value = (stored as { pendingKp?: unknown }).pendingKp;
    if (value && typeof value === "object") return normalizeKpPricing(value);
  }
  return null;
}

function loadAssignee(): string {
  const stored = loadJson(K_SETTINGS);
  if (stored && typeof stored === "object" && "assignee" in stored) {
    const value = stored.assignee;
    if (typeof value === "string") return value;
  }
  return "";
}

/** Метка времени строго новее предыдущей: сервер отбрасывает «старые» правки. */
function stampAfter(previous: string | null | undefined): string {
  const now = Date.now();
  const prev = typeof previous === "string" ? Date.parse(previous) : Number.NaN;
  const ms = Number.isNaN(prev) ? now : Math.max(now, prev + 1);
  return new Date(ms).toISOString();
}

function toTask(task: LocalTask): Task {
  const copy: LocalTask = { ...task };
  delete copy.clientId;
  return copy as Task;
}

/** Сервер авторитетен, но локальные ещё не отправленные правки не перезаписываем. */
function mergeTasks(current: LocalTask[], incoming: Task[], protectedIds: Set<string>): LocalTask[] {
  const byId = new Map<string, LocalTask>(current.map((task) => [task.id, task]));
  for (const task of incoming) {
    if (protectedIds.has(task.id)) continue;
    const previous = byId.get(task.id);
    if (task.deleted) {
      byId.delete(task.id);
      continue;
    }
    const incomingTime = Date.parse(task.updatedAt);
    const previousTime = previous ? Date.parse(previous.updatedAt) : Number.NaN;
    if (!previous || (Number.isNaN(previousTime) && Number.isNaN(incomingTime)) || incomingTime >= previousTime) {
      byId.set(task.id, { ...task, clientId: previous?.clientId });
    }
  }
  return Array.from(byId.values()).filter((task) => !task.deleted);
}

function samePricing(a: KpPricing, b: KpPricing): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

class TaskStore {
  private state: State = {
    tasks: loadTasks(),
    revision: loadRevision(),
    queue: loadQueue(),
    pendingKp: loadPendingKp(),
    online: typeof navigator === "undefined" ? true : navigator.onLine,
    busy: false,
    ready: false,
    lastSyncAt: loadLastSyncAt(),
    lastError: null,
    unauthorized: false,
    channel: "poll",
    assignee: loadAssignee(),
    kpPricing: loadKpPricing()
  };

  private listeners = new Set<() => void>();
  private tail: Promise<unknown> = Promise.resolve();
  private realtime: Realtime | null = null;
  private started = false;
  private retryTimer: number | null = null;
  private retryDelay = 5000;
  private readonly retryMin = 5000;
  private readonly retryMax = 60000;
  private kpTimer: number | null = null;

  getSnapshot = (): State => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private set(patch: Partial<State>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((listener) => listener());
  }

  private persist(): void {
    saveJson(K_TASKS, {
      tasks: this.state.tasks,
      revision: this.state.revision,
      lastSyncAt: this.state.lastSyncAt
    });
    saveJson(K_QUEUE, this.state.queue);
    saveJson(K_SETTINGS, {
      assignee: this.state.assignee,
      kpPricing: this.state.kpPricing,
      pendingKp: this.state.pendingKp
    });
  }

  /** Все сетевые операции и mutations идут строго по очереди. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn, fn);
    this.tail = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private hasPending(): boolean {
    return this.state.queue.length > 0 || this.state.pendingKp !== null;
  }

  private clearRetry(): void {
    if (this.retryTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(this.retryTimer);
    }
    this.retryTimer = null;
    this.retryDelay = this.retryMin;
  }

  private scheduleRetry(): void {
    if (!this.started || this.state.unauthorized || typeof window === "undefined") return;
    if (this.retryTimer !== null) return;
    const delay = this.retryDelay;
    this.retryDelay = Math.min(this.retryDelay * 2, this.retryMax);
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      void this.refresh();
    }, delay);
  }

  init(): void {
    if (this.started || typeof window === "undefined") return;
    this.started = true;
    window.addEventListener("online", this.handleOnline);
    window.addEventListener("offline", this.handleOffline);

    this.realtime = startRealtime({
      getRevision: () => this.state.revision,
      onSignal: () => {
        void this.refresh();
        void this.loadKpPricingFromServer(); // kpPricing обновили на сервере
      },
      onChannel: (channel) => this.set({ channel })
    });

    void this.exclusive(() => this.bootstrap());
    void this.loadKpPricingFromServer(); // kpPricing с сервера -> автоматически
  }

  stop(): void {
    this.clearRetry();
    if (this.kpTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(this.kpTimer);
    }
    this.kpTimer = null;
    this.realtime?.stop();
    this.realtime = null;
    if (typeof window !== "undefined") {
      window.removeEventListener("online", this.handleOnline);
      window.removeEventListener("offline", this.handleOffline);
    }
    this.started = false;
  }

  /** После обмена QR-кода на cookie перезапускаем синхронизацию с новой сессией. */
  reauthorize(): void {
    if (typeof window === "undefined") return;
    this.stop();
    this.set({ online: true, lastError: null, unauthorized: false, ready: false });
    this.init();
  }

  private handleOnline = (): void => {
    this.clearRetry();
    this.set({ online: true });
    void this.refresh();
  };

  private handleOffline = (): void => {
    this.set({ online: false, lastError: "Нет соединения" });
    this.scheduleRetry();
  };

  private async bootstrap(): Promise<void> {
    try {
      await this.pullInternal();
      const pending = this.hasPending();
      this.set({ online: true, unauthorized: false, lastError: pending ? this.state.lastError : null });
      if (!pending) this.clearRetry();
    } catch (error) {
      const network = isNetworkError(error);
      this.set({
        online: network ? false : this.state.online,
        lastError: errorText(error),
        unauthorized: isUnauthorized(error)
      });
      if (isRetryableError(error) && !isUnauthorized(error)) this.scheduleRetry();
    }
    await this.flushInternal();
    this.set({ ready: true });
  }

  private async pullInternal(): Promise<void> {
    const response = await api.pull(this.state.revision);
    const protectedIds = new Set(this.state.queue.map((change) => change.taskId));
    this.set({
      tasks: mergeTasks(this.state.tasks, response.tasks, protectedIds),
      revision: response.revision,
      lastSyncAt: new Date().toISOString(),
      lastError: null,
      unauthorized: false
    });
    this.persist();
  }

  /**
   * Очередь уходит строго по порядку батчами не больше лимита сервера.
   * После успешной отправки батча из очереди удаляется только он; при обрыве
   * оставшиеся изменения сохраняются и отправляются при следующем retry.
   */
  private async flushInternal(): Promise<void> {
    if (this.state.unauthorized || !this.hasPending()) return;
    this.set({ busy: true });
    try {
      while (this.state.queue.length > 0) {
        const batch = this.state.queue.slice(0, LIMITS.syncBatch);
        const changes: Change[] = batch.map((change) => ({
          op: change.op,
          clientId: change.clientId,
          clientUpdatedAt: change.clientUpdatedAt,
          task: toTask(change.task)
        }));
        const response = await api.push(changes, this.state.revision);
        const remaining = this.state.queue.slice(batch.length);
        const protectedIds = new Set(remaining.map((change) => change.taskId));
        this.set({
          queue: remaining,
          revision: response.revision,
          tasks: mergeTasks(this.state.tasks, response.tasks ?? [], protectedIds),
          online: true,
          lastError: null,
          unauthorized: false,
          lastSyncAt: new Date().toISOString()
        });
        this.persist();
      }

      if (this.state.pendingKp) {
        const sent = this.state.pendingKp;
        await api.saveKpPricing(sent);
        const stillSame = this.state.pendingKp !== null && samePricing(this.state.pendingKp, sent);
        this.set({
          pendingKp: stillSame ? null : this.state.pendingKp,
          online: true,
          lastError: null,
          unauthorized: false,
          lastSyncAt: new Date().toISOString()
        });
        this.persist();
      }

      this.set({ busy: false });
      this.clearRetry();
    } catch (error) {
      const network = isNetworkError(error);
      this.set({
        busy: false,
        online: network ? false : this.state.online,
        lastError: errorText(error),
        unauthorized: isUnauthorized(error)
      });
      this.persist();
      if (isRetryableError(error) && !isUnauthorized(error)) this.scheduleRetry();
    }
  }

  refresh(): Promise<void> {
    return this.exclusive(async () => {
      await this.flushInternal();
      try {
        await this.pullInternal();
        const pending = this.hasPending();
        this.set({
          online: true,
          unauthorized: false,
          lastError: pending ? this.state.lastError : null
        });
        if (!pending) this.clearRetry();
      } catch (error) {
        const network = isNetworkError(error);
        this.set({
          online: network ? false : this.state.online,
          lastError: errorText(error),
          unauthorized: isUnauthorized(error)
        });
        if (isRetryableError(error) && !isUnauthorized(error)) this.scheduleRetry();
      }
    });
  }

  /** Ручной retry: сбрасывает паузу и сразу отправляет очередь и забирает изменения. */
  retryNow(): Promise<void> {
    if (this.state.unauthorized) return Promise.resolve();
    this.clearRetry();
    this.set({ busy: true });
    return this.refresh().finally(() => this.set({ busy: false }));
  }

  setSettings(patch: { assignee?: string; kpPricing?: KpPricing }): void {
    const kpPricing = patch.kpPricing ? normalizeKpPricing(patch.kpPricing) : this.state.kpPricing;
    this.set({
      assignee: patch.assignee ?? this.state.assignee,
      kpPricing,
      ...(patch.kpPricing ? { pendingKp: kpPricing } : {})
    });
    this.persist();
    // Настройки КП уходят на сервер в общей очереди: при обрыве сохранятся и отправятся позже.
    if (patch.kpPricing && typeof window !== "undefined") {
      if (this.kpTimer !== null) window.clearTimeout(this.kpTimer);
      this.kpTimer = window.setTimeout(() => {
        this.kpTimer = null;
        if (!this.started) return;
        void this.exclusive(async () => {
          await this.flushInternal();
        });
      }, 400);
    }
  }

  /** Подтянуть kpPricing с сервера (единый источник правды). */
  async loadKpPricingFromServer(): Promise<void> {
    if (this.state.pendingKp) return; // локальные неотправленные правки важнее
    try {
      const res = await api.getKpPricing();
      if (res && res.ok && res.kpPricing) {
        const kpPricing = normalizeKpPricing(res.kpPricing);
        if (samePricing(kpPricing, this.state.kpPricing)) return;
        this.set({ kpPricing });
        this.persist();
      }
    } catch {
      // нет сервера — остаёмся на локальном
    }
  }

  /** Одна задача — одно последнее ожидающее изменение: порядок по другим задачам сохраняется. */
  private enqueue(change: QueuedChange): void {
    const queue = [...this.state.queue.filter((item) => item.taskId !== change.taskId), change];
    this.set({ queue });
    this.persist();
  }

  private mutation(
    taskId: string,
    next: LocalTask | null,
    change: Omit<QueuedChange, "taskId">
  ): Promise<void> {
    return this.exclusive(async () => {
      const tasks = next
        ? this.state.tasks.map((task) => (task.id === taskId ? next : task))
        : this.state.tasks.filter((task) => task.id !== taskId);
      this.set({ tasks, lastError: null, unauthorized: false });
      this.persist();
      this.enqueue({ ...change, taskId });
      await this.flushInternal();
    });
  }

  /**
   * Чистка списка: все задачи уходят в один пакет delete и одна серия
   * отправок, без отдельного flush на каждую задачу. Лимит батча сервера
   * учитывается при отправке в flushInternal.
   */
  clearAll(): Promise<void> {
    return this.exclusive(async () => {
      const targets = this.state.tasks.filter((task) => !task.deleted);
      if (targets.length === 0) return;
      const removed = new Set(targets.map((task) => task.id));
      const changes: QueuedChange[] = targets.map((task) => {
        const stamp = stampAfter(task.updatedAt);
        return {
          op: "delete",
          clientId: uid(),
          clientUpdatedAt: stamp,
          taskId: task.id,
          action: "delete" as const,
          task: toTask({ ...task, deleted: true, updatedAt: stamp })
        };
      });

      const queue = [
        ...this.state.queue.filter((change) => !removed.has(change.taskId)),
        ...changes
      ];
      this.set({
        tasks: this.state.tasks.filter((task) => !removed.has(task.id)),
        queue,
        lastError: null,
        unauthorized: false
      });
      this.persist();
      await this.flushInternal();
    });
  }

  create(draft: TaskDraft): Promise<void> {
    const now = new Date().toISOString();
    const task: LocalTask = {
      ...makeTask(uid(), draft, now, this.state.assignee),
      clientId: uid()
    };
    return this.mutation(task.id, task, {
      op: "upsert",
      clientId: task.clientId ?? uid(),
      clientUpdatedAt: now,
      action: "create",
      isNew: true,
      task: toTask(task)
    });
  }

  update(id: string, patch: Partial<Task>): Promise<void> {
    const before = this.state.tasks.find((task) => task.id === id);
    if (!before) return Promise.resolve();
    const now = stampAfter(before.updatedAt);
    const after: LocalTask = { ...before, ...patch, updatedAt: now };
    return this.mutation(id, after, {
      op: "upsert",
      clientId: uid(),
      clientUpdatedAt: now,
      action: "update",
      task: toTask(after)
    });
  }

  setStatus(id: string, status: Status): Promise<void> {
    return this.update(id, { status });
  }

  remove(id: string): Promise<void> {
    const before = this.state.tasks.find((task) => task.id === id);
    if (!before) return Promise.resolve();
    const now = stampAfter(before.updatedAt);
    const tombstone: LocalTask = { ...before, deleted: true, updatedAt: now };
    return this.mutation(id, null, {
      op: "delete",
      clientId: uid(),
      clientUpdatedAt: now,
      action: "delete",
      task: toTask(tombstone)
    });
  }
}

export const store = new TaskStore();

export interface SyncStatus {
  label: string;
  tone: SyncTone;
  hint: string;
}

export function syncStatus(state: State): SyncStatus {
  if (!state.ready) {
    return { label: "Загрузка…", tone: "warn", hint: "Читаем локальные данные" };
  }
  if (state.busy) {
    return { label: "Синхронизация…", tone: "warn", hint: "Отправка очереди изменений" };
  }
  const pending = state.queue.length + (state.pendingKp ? 1 : 0);
  if (!state.online) {
    return {
      label: "Нет связи",
      tone: "bad",
      hint: `${state.lastError ?? "Сервер недоступен"}. ${
        pending > 0
          ? `В очереди: ${pending}. Изменения отправятся при связи с сервером.`
          : "Изменения сохраняются локально и будут отправлены позже."
      }`
    };
  }
  if (state.lastError) {
    return {
      label: "Ошибка синхронизации",
      tone: "warn",
      hint: pending > 0 ? `${state.lastError}. В очереди: ${pending}.` : state.lastError
    };
  }
  if (pending > 0) {
    return {
      label: "Ожидает отправки",
      tone: "warn",
      hint: `В очереди изменений: ${pending}. Отправятся автоматически.`
    };
  }
  return {
    label: "Синхронизировано",
    tone: "ok",
    hint: state.channel === "sse" ? "Канал обновлений активен" : "Резервный опрос активен"
  };
}
