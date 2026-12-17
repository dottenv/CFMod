// CFMod Todo — валидация сообщений TODO_* в background. Чистые функции.
import {
  TODO_STATUSES, TODO_PRIORITIES, TODO_KINDS, TODO_SOURCES
} from "./tasks.js";

const TODO_LIMITS = {
  title: 300,
  notes: 5000,
  checklistItems: 100,
  checklistText: 300,
  id: 100
};

function validateTask(task) {
  if (!task || typeof task !== "object" || Array.isArray(task)) return "Нужна задача";
  if (task.id !== undefined) {
    if (typeof task.id !== "string" || !task.id.trim() || task.id.length > TODO_LIMITS.id) {
      return "Некорректный id задачи";
    }
  }
  if (typeof task.title !== "string" || task.title.length > TODO_LIMITS.title) {
    return `Заголовок длиннее ${TODO_LIMITS.title} символов`;
  }
  if (typeof task.notes !== "string" || task.notes.length > TODO_LIMITS.notes) {
    return `Заметки длиннее ${TODO_LIMITS.notes} символов`;
  }
  if (!TODO_STATUSES.includes(task.status)) return "Некорректный статус задачи";
  if (!TODO_PRIORITIES.includes(task.priority)) return "Некорректный приоритет задачи";
  if (!TODO_KINDS.includes(task.kind)) return "Некорректный вид задачи";
  if (task.source !== undefined && !TODO_SOURCES.includes(task.source)) {
    return "Некорректный источник задачи";
  }
  if (task.dueAt !== null && task.dueAt !== undefined) {
    if (typeof task.dueAt !== "string" || Number.isNaN(new Date(task.dueAt).getTime())) {
      return "Некорректный срок задачи";
    }
  }
  if (task.checklist !== undefined) {
    if (!Array.isArray(task.checklist) || task.checklist.length > TODO_LIMITS.checklistItems) {
      return `Чек-лист длиннее ${TODO_LIMITS.checklistItems} пунктов`;
    }
    for (const item of task.checklist) {
      if (!item || typeof item.text !== "string" || item.text.length > TODO_LIMITS.checklistText) {
        return `Пункт чек-листа длиннее ${TODO_LIMITS.checklistText} символов`;
      }
    }
  }
  if (task.orderRef !== undefined && task.orderRef !== null) {
    if (typeof task.orderRef !== "object" || Array.isArray(task.orderRef)) {
      return "Некорректная ссылка на заказ";
    }
  }
  if (task.planKey !== undefined && typeof task.planKey !== "string") {
    return "Некорректный ключ плана";
  }
  if (task.callRef !== undefined && task.callRef !== null) {
    if (typeof task.callRef !== "object" || Array.isArray(task.callRef)) {
      return "Некорректная ссылка на звонок";
    }
    if (typeof task.callRef.entityId !== "string" || !task.callRef.entityId.trim()) {
      return "Некорректный id записи для звонка";
    }
  }
  return null;
}

function validateView(view) {
  if (view === undefined) return null;
  if (!view || typeof view !== "object" || Array.isArray(view)) return "Некорректные настройки вида";
  const allowed = {
    filter: ["all", "order", "system"],
    groupBy: ["status"],
    sort: ["updated", "title", "due"]
  };
  for (const [key, values] of Object.entries(allowed)) {
    if (view[key] !== undefined && !values.includes(view[key])) return `Некорректное значение ${key}`;
  }
  if (view.boardMode !== undefined && typeof view.boardMode !== "boolean") return "Некорректный режим доски";
  if (view.showComments !== undefined && typeof view.showComments !== "boolean") return "Некорректный режим комментариев";
  return null;
}

export { TODO_LIMITS, validateTask, validateView };
