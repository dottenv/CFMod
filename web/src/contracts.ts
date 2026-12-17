import { z } from "zod";

/** Локальные Zod-схемы веб-клиента, дублирующие контракт обмена с локальным сервером. */
export const iso = z.string().refine((v) => !Number.isNaN(Date.parse(v)), "Некорректная ISO-дата");
export const categoryId = z.string().min(1);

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
  href: z.string(),
  /** Модель устройства из справочника CrmFix; необязательна для старых задач. */
  model: z.string().max(160).optional()
});

/** Вариант заказа для «резинового» поиска в карточке задачи. */
export const OrderOptionSchema = z.object({
  id: z.string(),
  num: z.string(),
  model: z.string().default(""),
  status: z.string().default(""),
  statusChangedAt: z.string().nullable().optional()
});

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

/** Статусы одноразовой QR-сессии при обмене кода на cookie. */
export const QrStatusSchema = z.enum([
  "pending",
  "approved",
  "link_required",
  "used",
  "expired",
  "unavailable"
]);

/** Аккаунт веб-клиента: роль администратора управляет пользователями. */
export const AccountUserSchema = z.object({
  id: z.string().min(1),
  name: z.string().max(80),
  role: z.enum(["admin", "manager"]),
  createdAt: z.union([z.string(), z.number()]).optional(),
  disabled: z.boolean().optional(),
  login: z.string().optional(),
  serviceCenterId: z.string().optional(),
  hasPassword: z.boolean().optional()
});

/** Курьер: те же формы, что проверяет локальный сервер (src/schemas.js). */
export const CourierStatusSchema = z.enum([
  "new", "picked_up", "delivering", "delivered", "cancelled", "failed"
]);

export const CourierItemSchema = z.object({
  id: categoryId,
  name: z.string().max(500),
  qty: z.number().int().min(1),
  price: z.number().min(0),
  partId: z.string().nullable().optional()
});

export const CourierJobSchema = z.object({
  id: categoryId,
  orderNum: z.string().max(64),
  orderDate: z.string().max(40),
  supplierKey: z.string().max(80),
  supplierLabel: z.string().max(200),
  supplierName: z.string().max(200),
  serviceCenterId: z.string().max(100),
  serviceCenterName: z.string().max(200),
  items: z.array(CourierItemSchema).max(500),
  status: CourierStatusSchema,
  courierId: z.string().max(100),
  courierName: z.string().max(200),
  note: z.string().max(500),
  result: z.object({
    ok: z.boolean(),
    invoiceId: z.string().optional(),
    error: z.string().optional(),
    at: z.string().optional()
  }).nullable(),
  createdAt: iso,
  updatedAt: iso
});

/** Смена в графике работы: интервал start-end или короткий код («В», «О»). */
export const ScheduleShiftSchema = z.object({
  serviceCenterId: categoryId,
  employeeId: categoryId,
  day: z.number().int().min(1).max(31),
  start: z.string(),
  end: z.string(),
  code: z.string()
});

export const ScheduleShiftInputSchema = z.object({
  start: z.string().max(5),
  end: z.string().max(5),
  code: z.string().max(8)
});

export const ScheduleTemplateSchema = z.object({
  id: categoryId,
  name: z.string().min(1).max(60),
  shift: ScheduleShiftInputSchema
});

export const CourierDirectorySchema = z.object({
  ok: z.boolean().optional(),
  updatedAt: iso.nullable(),
  serviceCenters: z.array(z.object({
    id: categoryId,
    name: z.string(),
    code: z.string()
  })),
  employees: z.array(z.object({
    id: categoryId,
    name: z.string(),
    serviceCenterId: z.string(),
    position: z.string()
  }))
});
