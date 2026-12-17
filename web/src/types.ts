import {
  AccountUserSchema,
  ChangeSchema,
  ChecklistItemSchema,
  CourierDirectorySchema,
  CourierItemSchema,
  CourierJobSchema,
  CourierStatusSchema,
  KindSchema,
  OrderOptionSchema,
  OrderRefSchema,
  PrioritySchema,
  ScheduleShiftInputSchema,
  ScheduleShiftSchema,
  ScheduleTemplateSchema,
  SourceSchema,
  StatusSchema,
  TaskSchema
} from "./contracts";
import type { z } from "zod";

/** Все типы выводятся из общих Zod-схем контрактов, без локального дублирования. */
export type Status = z.infer<typeof StatusSchema>;
export type Priority = z.infer<typeof PrioritySchema>;
export type Kind = z.infer<typeof KindSchema>;
export type Source = z.infer<typeof SourceSchema>;
export type ChecklistItem = z.infer<typeof ChecklistItemSchema>;
export type Task = z.infer<typeof TaskSchema>;
export type Change = z.infer<typeof ChangeSchema>;
export type OrderRef = z.infer<typeof OrderRefSchema>;
export type OrderOption = z.infer<typeof OrderOptionSchema>;
export type ScheduleShift = z.infer<typeof ScheduleShiftSchema>;

/** Локальная пометка для сверки оптимистичных изменений. */
export type LocalTask = Task & { clientId?: string };

/** Изменение, ожидающее отправки на локальный сервер. */
export interface QueuedChange extends Change {
  taskId: string;
  action: "create" | "update" | "delete" | "status";
  isNew?: boolean;
}

/** Данные формы карточки задачи. */
export interface TaskDraft {
  title: string;
  notes: string;
  status: Status;
  priority: Priority;
  dueAt: string | null;
  assignee: string;
  /** Устаревший текстовый номер, оставлен для совместимости с ручным вводом. */
  orderNum: string;
  /** Выбранный заказ с реальными id/href/моделью — не теряется при сохранении. */
  orderRef?: OrderRef | null;
  checklist: ChecklistItem[];
}

export type CourierStatus = z.infer<typeof CourierStatusSchema>;
export type CourierItem = z.infer<typeof CourierItemSchema>;
export type CourierJob = z.infer<typeof CourierJobSchema>;
export type CourierDirectory = z.infer<typeof CourierDirectorySchema>;
export type ScheduleTemplate = z.infer<typeof ScheduleTemplateSchema>;
export type ScheduleShiftInput = z.infer<typeof ScheduleShiftInputSchema>;

/** Роль выбирается один раз за сессию (sessionStorage). */
export type Role = "planner" | "courier" | "dispatcher";

/** Настройки ценообразования модуля КП (коммерческое предложение). */
export interface KpDiscountTier { minItems: number; discount: number; }
export interface KpPricing {
  minMargin: number;
  discountTiers: KpDiscountTier[];
  pricingMode: "smart" | "legacy";
  /** Правила формирования цены позиции (kpLinePrice): _default + per-work + flagMultipliers + apple/outsource. */
  lineRules?: Record<string, unknown>;
}
export const KP_PRICING_DEFAULT: KpPricing = {
  minMargin: 0.25,
  discountTiers: [
    { minItems: 2, discount: 0.03 },
    { minItems: 3, discount: 0.05 },
    { minItems: 4, discount: 0.08 },
    { minItems: 5, discount: 0.1 }
  ],
  pricingMode: "smart"
};

export type Filter = "all" | "orders" | "system";
export type Tab =
  | "today"
  | "tasks"
  | "schedule"
  | "delivery"
  | "kp"
  | "kp-preview"
  | "users"
  | "notifications"
  | "profile"
  | "profile-settings"
  | "profile-sync";

/** Аккаунт сотрудника; администратор управляет пользователями. */
export type AccountUser = z.infer<typeof AccountUserSchema>;
export type SyncChannel = "sse" | "poll";
export type SyncTone = "ok" | "warn" | "bad";
