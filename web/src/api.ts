import { LIMITS } from "./constants";
import {
  AccountUserSchema,
  CourierDirectorySchema,
  CourierJobSchema,
  OrderOptionSchema,
  QrStatusSchema,
  ScheduleShiftSchema,
  ScheduleTemplateSchema,
  TaskSchema
} from "./contracts";
import type {
  AccountUser,
  Change,
  CourierDirectory,
  CourierJob,
  KpPricing,
  OrderOption,
  ScheduleShift,
  ScheduleShiftInput,
  ScheduleTemplate,
  Task
} from "./types";
import { z } from "zod";

/**
 * Все запросы идут только на тот же источник, что отдал страницу.
 * Адрес локального сервера в браузере не подставляется.
 */
export const API_BASE = "/api";

interface OkShape {
  ok: boolean;
  error?: string;
}

export class ApiError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

/** Только транспортная недоступность, не ошибка контракта. */
export function isNetworkError(error: unknown): boolean {
  return error instanceof ApiError && error.status === undefined;
}

/** Сервер может ответить позже: сеть, таймаут, 5xx или временная перегрузка. */
export function isRetryableError(error: unknown): boolean {
  if (isNetworkError(error)) return true;
  if (!(error instanceof ApiError) || error.status === undefined) return false;
  return error.status >= 500 || error.status === 408 || error.status === 429;
}

/** Сервер явно отказал в доступе: сессия нужна заново. */
export function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

export function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return "Неизвестная ошибка";
}

/** Запрос не должен висеть вечно, если рабочая машина выключена. */
const REQUEST_TIMEOUT_MS = 10_000;

async function request<T extends OkShape>(path: string, init?: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...init,
      credentials: "same-origin",
      signal: init?.signal ?? controller.signal,
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        ...(init?.headers ?? {})
      }
    });
  } catch {
    throw new ApiError("Нет связи с локальным сервером");
  } finally {
    clearTimeout(timer);
  }

  let body: T;
  try {
    body = (await response.json()) as T;
  } catch {
    throw new ApiError("Сервер вернул некорректный ответ", response.status);
  }

  if (!response.ok || !body || body.ok !== true) {
    throw new ApiError(body?.error || `Ошибка сервера (${response.status})`, response.status);
  }
  return body;
}

function json(method: string, body: unknown): RequestInit {
  return { method, body: JSON.stringify(body) };
}

function parseTask(value: unknown): Task {
  const parsed = TaskSchema.safeParse(value);
  if (!parsed.success) {
    throw new ApiError("Сервер вернул задачу не по контракту", 200);
  }
  return parsed.data as Task;
}

function parseTasks(value: unknown): Task[] {
  if (!Array.isArray(value)) throw new ApiError("Сервер вернул некорректный список задач", 200);
  return value.map(parseTask);
}

function parseOrderOptions(value: unknown): OrderOption[] {
  if (!Array.isArray(value)) throw new ApiError("Сервер вернул некорректный список заказов", 200);
  return value
    .map((item) => OrderOptionSchema.safeParse(item))
    .filter((result) => result.success)
    .map((result) => (result.success ? result.data : null))
    .filter((item): item is OrderOption => item !== null);
}

export interface SyncResponse extends OkShape {
  tasks: Task[];
  revision: number;
  applied?: number;
  limit?: number;
}

export { QrStatusSchema } from "./contracts";
export type QrStatus = z.infer<typeof QrStatusSchema>;

interface QrStatusResponse extends OkShape {
  status: string;
  canRecover?: boolean;
}

export interface QrStatusInfo {
  status: QrStatus;
  /** Локальный первичный вход администратора, пока пароли не заданы. */
  canRecover: boolean;
}

/** Одноразовый запрос статуса: сервер сам ставит HttpOnly cookie при первом вызове. */
async function readQrStatus(sessionId: string, claimToken = ""): Promise<QrStatusInfo> {
  const query = new URLSearchParams({ session: sessionId });
  if (claimToken) query.set("claimToken", claimToken);
  return request<QrStatusResponse>(`/auth/qr/status?${query.toString()}`).then((response) => {
    const parsed = QrStatusSchema.safeParse(response.status);
    if (!parsed.success) throw new ApiError("Неизвестный статус QR-сессии");
    return { status: parsed.data, canRecover: response.canRecover === true };
  });
}

function parseUser(value: unknown): AccountUser {
  const parsed = AccountUserSchema.safeParse(value);
  if (!parsed.success) throw new ApiError("Сервер вернул пользователя не по контракту", 200);
  return parsed.data;
}

export interface UserInvite {
  code: string;
  expiresAt: string;
}

export const api = {
  /** Текущая сессия: роль и имя сотрудника нужны всей оболочке. */
  session(): Promise<{ ok: boolean; authorized: boolean; user: AccountUser | null }> {
    return request<{ ok: boolean; authorized: boolean; user: unknown }>("/auth/session").then(
      (response) => ({
        ...response,
        user: response.user ? parseUser(response.user) : null
      })
    );
  },

  /** Вход по логину и паролю: аккаунт и роль возвращает сервер. */
  login(login: string, password: string): Promise<AccountUser> {
    return request<{ ok: boolean; user: unknown }>(
      "/auth/login",
      json("POST", { login, password })
    ).then((response) => parseUser(response.user));
  },

  logout(): Promise<{ ok: boolean }> {
    return request("/auth/logout", { method: "POST" });
  },

  /** Есть ли пользователи: первый вход создаёт администратора. */
  setup(): Promise<{ ok: boolean; requiresBootstrap: boolean; users: number }> {
    return request("/auth/setup");
  },

  users: {
    list(): Promise<AccountUser[]> {
      return request<{ ok: boolean; users: unknown[] }>("/users").then((response) =>
        response.users.map(parseUser)
      );
    },

    create(input: {
      name: string;
      role: AccountUser["role"];
      login?: string;
      password?: string;
      serviceCenterId?: string;
    }): Promise<{ user: AccountUser; invite: UserInvite }> {
      return request<{ ok: boolean; user: unknown; invite: UserInvite }>(
        "/users",
        json("POST", input)
      ).then((response) => ({ user: parseUser(response.user), invite: response.invite }));
    },

    patch(
      id: string,
      patch: {
        name?: string;
        role?: AccountUser["role"];
        disabled?: boolean;
        login?: string;
        password?: string;
        serviceCenterId?: string;
      }
    ): Promise<AccountUser> {
      return request<{ ok: boolean; user: unknown }>(
        `/users/${encodeURIComponent(id)}`,
        json("PATCH", patch)
      ).then((response) => parseUser(response.user));
    },

    invite(id: string): Promise<UserInvite> {
      return request<{ ok: boolean; code: string; expiresAt: string }>(
        `/users/${encodeURIComponent(id)}/invite`,
        { method: "POST" }
      ).then((response) => ({ code: response.code, expiresAt: response.expiresAt }));
    }
  },
  /** kpPricing (модуль КП): сервер — единый источник правды; автоматически попадает в расширение. */
  getKpPricing(): Promise<{ ok: boolean; kpPricing: KpPricing | null }> {
    return request("/kp-pricing");
  },
  saveKpPricing(kpPricing: KpPricing): Promise<{ ok: boolean; kpPricing: KpPricing | null }> {
    return request("/kp-pricing", json("PUT", { kpPricing }));
  },
  /** Начальная загрузка и инкрементальное обновление через единый контракт /api/sync. */
  pull(since: number): Promise<SyncResponse> {
    const query = new URLSearchParams({
      since: String(since),
      limit: String(LIMITS.syncBatch)
    });
    return request<SyncResponse>(`/sync?${query.toString()}`).then((response) => ({
      ...response,
      tasks: parseTasks(response.tasks)
    }));
  },

  /** Одна идемпотентная отправка всей накопленной очереди изменений. */
  push(changes: Change[], since: number): Promise<SyncResponse> {
    return request<SyncResponse>("/sync", json("POST", { changes, since })).then((response) => ({
      ...response,
      tasks: parseTasks(response.tasks ?? [])
    }));
  },

  /** Обмен кода из /auth?session=...&claimToken=... на cookie. Ровно один раз. */
  qrExchange(sessionId: string, claimToken = ""): Promise<QrStatusInfo> {
    return readQrStatus(sessionId, claimToken);
  },

  /** Базовый запрос статуса той же сессии, без ожидания подтверждения. */
  qrStatus(sessionId: string, claimToken = ""): Promise<QrStatusInfo> {
    return readQrStatus(sessionId, claimToken);
  },

  /** Привязать новое устройство к сотруднику по одноразовому коду приглашения. */
  qrLink(sessionId: string, claimToken: string, code: string): Promise<{ ok: boolean }> {
    return request("/auth/qr/link", json("POST", { sessionId, claimToken, code }));
  },

  /** Первичный локальный вход администратора, пока пароли ещё не заданы. */
  qrRecover(sessionId: string, claimToken: string): Promise<{ ok: boolean }> {
    return request("/auth/qr/recover", json("POST", { sessionId, claimToken }));
  },

  /** Нечёткий поиск заказов для привязки задачи (номер + модель). */
  orders(query: string, limit = 20): Promise<OrderOption[]> {
    const params = new URLSearchParams({ q: query, limit: String(limit) });
    return request<{ ok: boolean; orders: unknown[] }>(`/orders?${params.toString()}`).then(
      (response) => parseOrderOptions(response.orders)
    );
  },

  /** График работы: читают все, пишет только администратор (проверяет сервер). */
  schedule: {
    get(month: string, serviceCenterId = ""): Promise<{ shifts: ScheduleShift[]; updatedAt: string | null }> {
      const query = new URLSearchParams({ month });
      if (serviceCenterId) query.set("serviceCenterId", serviceCenterId);
      return request<{ ok: boolean; shifts: unknown[]; updatedAt: string | null }>(
        `/schedule?${query.toString()}`
      ).then((response) => ({
        updatedAt: response.updatedAt ?? null,
        shifts: response.shifts.map((item) => ScheduleShiftSchema.parse(item))
      }));
    },

    /** Одна ячейка табеля; shift: null очищает день. */
    set(body: {
      month: string;
      serviceCenterId: string;
      employeeId: string;
      day: number;
      shift: ScheduleShiftInput | null;
    }): Promise<{ ok: boolean }> {
      return request("/schedule", json("PUT", body));
    },

    /** Одна транзакция на все выделенные ячейки (включая очистку). */
    bulk(body: {
      month: string;
      cells: Array<{
        serviceCenterId: string;
        employeeId: string;
        day: number;
        shift: ScheduleShiftInput | null;
      }>;
    }): Promise<{ ok: boolean; count: number }> {
      return request("/schedule/bulk", json("POST", body));
    },

    templates(): Promise<ScheduleTemplate[]> {
      return request<{ ok: boolean; templates: unknown[] }>("/schedule/templates").then((response) =>
        response.templates.map((item) => ScheduleTemplateSchema.parse(item))
      );
    },

    saveTemplate(input: {
      id?: string;
      name: string;
      shift: ScheduleShiftInput;
    }): Promise<ScheduleTemplate> {
      return request<{ ok: boolean; template: unknown }>(
        "/schedule/templates",
        json("PUT", input)
      ).then((response) => ScheduleTemplateSchema.parse(response.template));
    },

    removeTemplate(id: string): Promise<{ ok: boolean }> {
      const query = new URLSearchParams({ id });
      return request(`/schedule/templates?${query.toString()}`, { method: "DELETE" });
    }
  },

  /** Web Push: подписка живёт в браузере, сервер хранит только endpoint и ключи. */
  webPush: {
    vapid(): Promise<{ publicKey: string }> {
      return request<{ ok: boolean; publicKey: string }>("/push/vapid");
    },

    status(): Promise<{ configured: boolean; subscriptions: number }> {
      return request<{ ok: boolean; configured: boolean; subscriptions: number }>("/push/status");
    },

    subscribe(
      subscription: {
        endpoint: string;
        keys: { p256dh: string; auth: string };
        expirationTime?: number | null;
      },
      clientId: string
    ): Promise<{ ok: boolean }> {
      return request("/push/subscribe", json("POST", { ...subscription, clientId }));
    },

    unsubscribe(endpoint: string): Promise<{ ok: boolean }> {
      return request("/push/unsubscribe", json("POST", { endpoint }));
    },

    test(): Promise<{ sent: number }> {
      return request<{ ok: boolean; sent: number }>("/push/test", { method: "POST" });
    }
  },

  courier: {
    /** Филиалы и сотрудники, которые сохранило расширение из CrmFix. */
    directory(): Promise<CourierDirectory> {
      return request<{ ok: boolean } & Record<string, unknown>>("/courier/directory").then(
        (response) => CourierDirectorySchema.parse(response)
      );
    },

    jobs(params: { serviceCenterId?: string; status?: string } = {}): Promise<CourierJob[]> {
      const query = new URLSearchParams();
      if (params.serviceCenterId) query.set("serviceCenterId", params.serviceCenterId);
      if (params.status) query.set("status", params.status);
      const suffix = query.toString() ? `?${query.toString()}` : "";
      return request<{ ok: boolean; jobs: unknown[] }>(`/courier/jobs${suffix}`).then(
        (response) => response.jobs.map((job) => CourierJobSchema.parse(job))
      );
    },

    setStatus(
      id: string,
      body: {
        status: "picked_up" | "delivered" | "cancelled" | "correction" | "retry";
        courierId?: string;
        courierName?: string;
        removedItemIds?: string[];
        note?: string;
      }
    ): Promise<CourierJob> {
      return request<{ ok: boolean; job: unknown }>(
        `/courier/jobs/${encodeURIComponent(id)}/status`,
        json("POST", body)
      ).then((response) => CourierJobSchema.parse(response.job));
    }
  }
};
