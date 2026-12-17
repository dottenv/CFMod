import { z } from "zod";

/** Zod-схемы локального сервера cfmod-local: whitelist полей и строгая телеметрия. */

const iso = z.string().refine((v) => !Number.isNaN(Date.parse(v)), "Некорректная ISO-дата");
const short = z.string().max(32);
const categoryId = z.string().min(1);

export const StatusSchema = z.enum(["todo", "in_progress", "done", "cancelled"]);
export const PrioritySchema = z.enum(["low", "normal", "high"]);
export const KindSchema = z.enum(["order", "system"]);
export const SourceSchema = z.enum([
  "manual",
  "plan-graph",
  "plan-graph-today",
  "overdue-orders",
  "task-sync",
  "web"
]);

export const ChecklistItemSchema = z.object({
  id: categoryId,
  text: z.string().max(300),
  done: z.boolean()
});

export const OrderRefSchema = z.object({
  num: z.string(),
  id: z.string(),
  href: z.string()
});

/** Remote Task — ровно whitelist buildRemoteTask (remote-client.js:105-133). */
export const TaskSchema = z.object({
  id: categoryId,
  title: z.string().max(300),
  notes: z.string().max(5000),
  kind: KindSchema,
  status: StatusSchema,
  priority: PrioritySchema,
  dueAt: iso.nullable(),
  checklist: z.array(ChecklistItemSchema).max(100),
  orderRef: OrderRefSchema.nullable(),
  source: SourceSchema,
  planKey: z.string().nullable(),
  syncHash: z.string().nullable(),
  syncUpdatedAt: iso.nullable(),
  assignee: z.string().nullable(),
  createdAt: iso,
  updatedAt: iso,
  deleted: z.boolean()
});

export const ChangeSchema = z.object({
  op: z.enum(["upsert", "delete"]),
  clientId: categoryId,
  clientUpdatedAt: iso,
  task: TaskSchema
});

export const SyncPostSchema = z.object({
  changes: z.array(ChangeSchema).max(500),
  since: z.number().int().nonnegative().optional()
});

export const AdvertSchema = z.object({
  id: z.number().int().positive(),
  title: z.string().max(200),
  message: z.string().max(500),
  url: z.string().max(2000),
  image_url: z.string().max(2000).optional(),
  notification_type: z.enum(["browser", "ui", "advert"]),
  qr: z.boolean().optional(),
  intervalDays: z.number().int().min(1).max(365).optional()
});

const semver4 = z.string().regex(/^\d{1,5}\.\d{1,5}\.\d{1,5}\.\d{1,5}$/, "Версия a.b.c.d");

export const ReleaseSchema = z.object({
  version: semver4,
  version_name: z.string().max(120),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().nonnegative(),
  files: z.array(z.string()).max(500),
  notes: z.string().max(2000),
  minUpgradeFrom: semver4.nullable(),
  publishedAt: iso,
  active: z.boolean()
});

/** Строгая схема: неизвестные ключи отклоняются, а не сохраняются. */
export const TelemetryEnvelopeSchema = z
  .object({
    schema_version: z.literal(1),
    kind: z.enum(["stats", "error"]),
    occurred_at: iso,
    event_type: z.enum([
      "check",
      "apply",
      "search_parts",
      "cart_add",
      "cart_remove",
      "cart_qty",
      "order_place",
      "auth_ok",
      "auth_fail",
      "error"
    ]),
    extension_version: short,
    parser: short,
    counts: z
      .object({
        offers: z.number().int().nonnegative().optional(),
        suppliers: z.number().int().nonnegative().optional(),
        issues: z.number().int().nonnegative().optional(),
        created: z.number().int().nonnegative().optional(),
        updated: z.number().int().nonnegative().optional(),
        days_back: z.number().int().nonnegative().optional()
      })
      .strict(),
    flags: z
      .object({
        manual: z.boolean().optional(),
        changed: z.boolean().optional(),
        retryable: z.boolean().optional()
      })
      .strict(),
    error_code: short.optional(),
    api_status_bucket: z.union([z.literal(0), z.literal("4xx"), z.literal("5xx")]).optional(),
    command: short.optional()
  })
  .strict();

export const TelemetryBatchSchema = z.array(TelemetryEnvelopeSchema).max(20);

export const CommandSchema = z.object({
  command_id: categoryId,
  target_device_id: categoryId,
  type: z.enum(["UPDATE", "ANNOUNCEMENT", "RELOAD"]),
  payload: z.record(z.unknown()),
  created_at: iso,
  expires_at: iso,
  ack_at: iso.nullable()
});

export const QrStartSchema = z.object({
  sessionId: categoryId,
  claimToken: z.string(),
  qrPayload: z.string(),
  expiresAt: iso
});

/** Индекс заказов присылает расширение: сервер не знает формат заранее. */
export const OrderIndexEntrySchema = z.object({
  id: categoryId,
  num: z.string().max(64),
  model: z.string().max(200),
  status: z.string().max(100),
  statusChangedAt: z.preprocess((v) => (v === "" ? null : v), iso.nullable().optional())
});

export const ORDERS_INDEX_MAX = 5000;

export const OrdersIndexSchema = z.object({
  orders: z.array(OrderIndexEntrySchema).max(ORDERS_INDEX_MAX)
});

/** Курьер: справочник СЦ и сотрудников, задания и команды оприходования. */
export const CourierServiceCenterSchema = z.object({
  id: categoryId,
  name: z.string().max(200),
  code: z.string().max(40).optional().default("")
});

export const CourierEmployeeSchema = z.object({
  id: categoryId,
  name: z.string().max(200),
  serviceCenterId: z.string().max(100),
  position: z.string().max(100).optional().default("")
});

export const CourierDirectorySchema = z.object({
  serviceCenters: z.array(CourierServiceCenterSchema).max(1000),
  employees: z.array(CourierEmployeeSchema).max(20000)
});

export const CourierItemSchema = z.object({
  id: categoryId,
  name: z.string().max(500),
  qty: z.number().int().min(1).max(1000),
  price: z.number().min(0).max(10_000_000),
  partId: z.string().max(100).nullable().optional()
});

export const COURIER_STATUSES = [
  "new", "picked_up", "delivering", "delivered", "cancelled", "failed"
];

export const CourierJobSchema = z.object({
  id: categoryId,
  orderNum: z.string().max(64),
  orderDate: z.string().max(40),
  supplierKey: z.string().max(80),
  supplierLabel: z.string().max(200),
  supplierName: z.string().max(200),
  serviceCenterId: z.string().max(100),
  serviceCenterName: z.string().max(200).optional().default(""),
  items: z.array(CourierItemSchema).max(500),
  status: z.enum(COURIER_STATUSES).optional(),
  sourceUpdatedAt: iso.optional()
});

export const CourierJobsSchema = z.object({
  jobs: z.array(CourierJobSchema).max(500)
});

export const CourierJobStatusSchema = z.object({
  status: z.enum(["picked_up", "delivered", "cancelled", "correction", "retry"]),
  courierId: z.string().max(100).optional().default(""),
  courierName: z.string().max(200).optional().default(""),
  removedItemIds: z.array(categoryId).max(500).optional().default([]),
  note: z.string().max(500).optional().default("")
});

export const CourierCommandResultSchema = z.object({
  ok: z.boolean(),
  invoiceId: z.string().max(100).optional().default(""),
  error: z.string().max(1000).optional().default("")
});

/** Web Push: подписка браузера, приходит с ServiceWorkerRegistration.pushManager. */
const base64urlKey = z.string().regex(/^[A-Za-z0-9_-]+$/, "Некорректный ключ подписки");
export const PushSubscriptionSchema = z.object({
  endpoint: z.string().url().refine((value) => {
    try {
      return new URL(value).protocol === "https:";
    } catch {
      return false;
    }
  }, "Endpoint подписки должен быть HTTPS"),
  keys: z.object({
    p256dh: base64urlKey,
    auth: base64urlKey
  }),
  expirationTime: z.number().int().nonnegative().nullable().optional(),
  clientId: z.string().max(100).optional().default("")
});

/** График работы: массовая правка и пользовательские шаблоны смен. */
const scheduleTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Некорректное время");
export const ScheduleShiftInputSchema = z.object({
  start: z.union([scheduleTime, z.literal("")]),
  end: z.union([scheduleTime, z.literal("")]),
  code: z.string().max(8)
}).refine((shift) => {
  if (shift.start && shift.end) return shift.start < shift.end;
  return Boolean(shift.code);
}, "Нужны корректные время или код смены");

export const ScheduleCellSchema = z.object({
  serviceCenterId: z.string().min(1).max(100),
  employeeId: z.string().min(1).max(100),
  day: z.number().int().min(1).max(31),
  shift: ScheduleShiftInputSchema.nullable()
});

export const ScheduleBulkSchema = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Некорректный месяц"),
  cells: z.array(ScheduleCellSchema).max(1000)
});

export const ScheduleTemplateSchema = z.object({
  id: z.string().min(1).max(100).optional(),
  name: z.string().min(1).max(60),
  shift: ScheduleShiftInputSchema
});

export const validate = (schema, value) => {
  const result = schema.safeParse(value);
  return result.success ? { ok: true, data: result.data } : { ok: false, error: result.error.message };
};
