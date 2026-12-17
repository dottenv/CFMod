import type { LocalTask, OrderRef, Priority, Status, Task, TaskDraft } from "./types";

export const STATUS_ORDER: Status[] = ["todo", "in_progress", "done", "cancelled"];

export const STATUS_LABEL: Record<Status, string> = {
  todo: "К выполнению",
  in_progress: "В работе",
  done: "Готово",
  cancelled: "Отменено"
};

export const PRIORITY_LABEL: Record<Priority, string> = {
  low: "Низкий",
  normal: "Обычный",
  high: "Высокий"
};

export interface TaskBadge {
  label: string;
  tone: "info" | "warn" | "err";
}

/** Бейджи канонического планера: №, «План», !. */
export function getBadges(task: Task): TaskBadge[] {
  const badges: TaskBadge[] = [];
  if (task.orderRef?.num) badges.push({ label: `№${task.orderRef.num}`, tone: "info" });
  if (task.source === "plan-graph") badges.push({ label: "План", tone: "warn" });
  if (task.priority === "high") badges.push({ label: "!", tone: "err" });
  return badges;
}

export function uid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const pad = (value: number): string => String(value).padStart(2, "0");

/** ISO -> значение для поля datetime-local в местном времени. */
export function isoToInput(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function inputToIso(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function formatDue(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";

  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfTomorrow = startOfToday + 86_400_000;
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;

  if (date.getTime() < startOfToday) {
    return `Просрочено: ${pad(date.getDate())}.${pad(date.getMonth() + 1)}, ${time}`;
  }
  if (date.getTime() < startOfTomorrow) return `Сегодня, ${time}`;
  if (date.getTime() < startOfTomorrow + 86_400_000) return `Завтра, ${time}`;
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}, ${time}`;
}

export function isOverdue(iso: string | null): boolean {
  if (!iso) return false;
  const date = new Date(iso);
  return !Number.isNaN(date.getTime()) && date.getTime() < Date.now();
}

/** Задачи на сегодня: активные с сроком сегодня или просроченные. */
export function isTodayTask(task: LocalTask): boolean {
  if (task.deleted || task.status === "done" || task.status === "cancelled") return false;
  if (!task.dueAt) return false;
  const date = new Date(task.dueAt);
  if (Number.isNaN(date.getTime())) return false;
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return date.getTime() < startOfToday + 86_400_000;
}

export function todayCaption(): string {
  return new Date().toLocaleDateString("ru-RU", {
    weekday: "long",
    day: "numeric",
    month: "long"
  });
}

export function formatTimestamp(iso: string | null): string {
  if (!iso) return "ещё не выполнялась";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "неизвестно";
  return date.toLocaleString("ru-RU", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit"
  });
}

/** Приводит запрос/значение к токенам без пунктуации и регистра. */
function searchTokens(value: string): string[] {
  return String(value || "")
    .toLowerCase()
    .replace(/[ёйцукенгшщзхъфывапролджэячсмитьбю0-9a-z]+/gi, (part) => part)
    .split(/[^0-9a-zа-яё]+/i)
    .filter((token) => token.length > 0);
}

/** Мягкая оценка: подстрока, префикс или подпоследовательность с штрафом за разрывы. */
function fuzzyScore(query: string, value: string): number {
  const needle = query.toLowerCase().trim();
  const haystack = value.toLowerCase().trim();
  if (!needle || !haystack) return -1;
  if (haystack === needle) return 100;
  if (haystack.includes(needle)) return 80 - Math.min(20, haystack.indexOf(needle));

  let score = 0;
  let cursor = 0;
  let gap = 0;
  for (const char of needle) {
    const index = haystack.indexOf(char, cursor);
    if (index < 0) return -1;
    gap += index - cursor;
    score += 10 - Math.min(8, gap);
    cursor = index + 1;
  }
  return score / Math.max(1, needle.length);
}

/**
 * Резиновый поиск по задаче: номер и модель заказа участвуют наравне с текстом,
 * запрос из нескольких слов должен полностью покрыться хотя бы одним полем.
 */
export function matchesQuery(task: Task, query: string): boolean {
  const tokens = searchTokens(query);
  if (!tokens.length) return true;
  const fields = [
    task.title,
    task.notes,
    task.assignee ?? "",
    task.orderRef?.num ?? "",
    task.orderRef?.model ?? "",
    ...task.checklist.map((item) => item.text)
  ];
  return tokens.every((token) =>
    fields.some((field) => {
      if (!field) return false;
      const normalized = field.toLowerCase();
      if (normalized.includes(token)) return true;
      const compact = searchTokens(field);
      return compact.some((part) => fuzzyScore(token, part) >= 6);
    })
  );
}

/** Номер + модель для подсказки в карточке задачи. */
export function orderCaption(ref: OrderRef | null | undefined): string {
  if (!ref) return "";
  return ref.model ? `${ref.num} · ${ref.model}` : ref.num;
}

/** Сохраняем реальные id/href/модель выбранного заказа, а не только номер. */
function orderRefFromDraft(draft: TaskDraft): OrderRef | null {
  const selected = draft.orderRef;
  if (selected && (selected.id || selected.num)) {
    return {
      num: String(selected.num || "").trim(),
      id: String(selected.id || selected.num || "").trim(),
      href: String(selected.href || "").trim(),
      ...(selected.model ? { model: String(selected.model).trim().slice(0, 160) } : {})
    };
  }
  const num = String(draft.orderNum || "").trim();
  return num ? { num, id: num, href: "" } : null;
}

export function makeTask(
  id: string,
  draft: TaskDraft,
  now: string,
  defaultAssignee: string
): Task {
  const orderRef = orderRefFromDraft(draft);
  return {
    id,
    title: draft.title.trim().slice(0, 300) || "Без названия",
    notes: draft.notes.trim().slice(0, 5000),
    kind: orderRef ? "order" : "system",
    status: draft.status,
    priority: draft.priority,
    dueAt: draft.dueAt,
    checklist: draft.checklist
      .filter((item) => item.text.trim())
      .slice(0, 100)
      .map((item) => ({ ...item, text: item.text.trim().slice(0, 300) })),
    orderRef,
    source: "web",
    planKey: null,
    syncHash: null,
    syncUpdatedAt: null,
    assignee: draft.assignee.trim() || defaultAssignee.trim() || null,
    createdAt: now,
    updatedAt: now,
    deleted: false
  };
}

/** Преобразование формы в PATCH: идентификатор и дата создания не меняются. */
export function draftToPatch(draft: TaskDraft): Partial<Task> {
  const orderRef = orderRefFromDraft(draft);
  return {
    title: draft.title.trim().slice(0, 300) || "Без названия",
    notes: draft.notes.trim().slice(0, 5000),
    status: draft.status,
    priority: draft.priority,
    dueAt: draft.dueAt,
    assignee: draft.assignee.trim() || null,
    kind: orderRef ? "order" : "system",
    orderRef,
    checklist: draft.checklist
      .filter((item) => item.text.trim())
      .slice(0, 100)
      .map((item) => ({ ...item, text: item.text.trim().slice(0, 300) }))
  };
}
