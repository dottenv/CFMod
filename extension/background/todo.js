// ToDo: чтение, запись и мутации локального состояния планера.
// Чистые правила живут в shared/todo; здесь только chrome.storage.local
// и явные побочные эффекты (маркер в истории CrmFix, remote-очередь).
import {
  TODO_STATUSES,
  normalizeTodoState,
  normalizeTask,
  normalizeView,
  normalizeOrderRef,
  pruneCompletedTasks,
  taskIdentityKeys,
  validateTask,
  validateView
} from "../shared/todo/index.js";
import { isLegacyPlanTask } from "../shared/todo/plan-entries.js";

const TODO_STORAGE_KEY = "todoState";
/** Будильник чистки готовых задач планера. */
const TODO_CLEANUP_ALARM = "cfmod-todo-cleanup";

// Whitelist полей сообщения TODO_UPSERT. Оба флага гасят обратную запись:
// suppressMarker — маркер в истории CrmFix, suppressRemote — push в §3 API.
const TODO_UPSERT_FIELDS = ["type", "task", "view", "suppressMarker", "suppressRemote"];

// Эффекты подключает service worker: так todo.js не импортирует orders.js и
// remote.js, и граф зависимостей остаётся ациклическим.
const todoEffects = {
  writeTaskSyncMarker: async () => {},
  queueRemoteUpsert: () => {},
  queueRemoteDelete: () => {}
};

function configureTodoEffects(deps = {}) {
  if (typeof deps.writeTaskSyncMarker === "function") {
    todoEffects.writeTaskSyncMarker = deps.writeTaskSyncMarker;
  }
  if (typeof deps.queueRemoteUpsert === "function") {
    todoEffects.queueRemoteUpsert = deps.queueRemoteUpsert;
  }
  if (typeof deps.queueRemoteDelete === "function") {
    todoEffects.queueRemoteDelete = deps.queueRemoteDelete;
  }
}

async function readTodoState() {
  const stored = await chrome.storage.local.get({ [TODO_STORAGE_KEY]: null });
  const raw = stored[TODO_STORAGE_KEY];
  const state = normalizeTodoState(raw, Date.now());
  // Лечим уже испорченное хранилище: ghost и дубли убраны нормализацией,
  // но должны исчезнуть и из storage. Revision не меняем — это санитизация,
  // а не пользовательская мутация.
  if (raw && Array.isArray(raw.tasks) && raw.tasks.length !== state.tasks.length) {
    await chrome.storage.local.set({ [TODO_STORAGE_KEY]: state });
  }
  return state;
}

async function writeTodoState(state) {
  await chrome.storage.local.set({ [TODO_STORAGE_KEY]: state });
  return state;
}

function todoResult(state, extra = {}) {
  return { ok: true, state, revision: state.revision, ...extra };
}

// ---------- внутренний сервис локальных мутаций ----------
// Используется и сообщениями TODO_*, и remote-синком. suppressRemote:true
// означает «запись пришла из /api/sync» — обратно её пушить нельзя.

async function applyLocalTodoUpsert(options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const state = await readTodoState();
  const now = Date.now();
  if (opts.view !== undefined && opts.view !== null) {
    const error = validateView(opts.view);
    if (error) return { ok: false, error };
    state.view = normalizeView({ ...state.view, ...opts.view });
  }
  let savedTask = null;
  if (opts.task !== undefined && opts.task !== null) {
    const error = validateTask(opts.task);
    if (error) return { ok: false, error };
    const task = normalizeTask(opts.task, now);
    // Ghost aggregate «Прозвонить план-график» не должен прийти ни из маркера,
    // ни из remote-канала, ни от старого DOM-сканера.
    if (isLegacyPlanTask(task)) {
      return { ok: false, error: "Устаревшая задача план-графика не поддерживается" };
    }
    // При применении удалённой записи сохраняем её время, чтобы последующие
    // слияния не принимали собственный push за новую версию.
    task.updatedAt = opts.preserveUpdatedAt && Number(opts.task.updatedAt) > 0
      ? Number(opts.task.updatedAt)
      : now;
    // Upsert идемпотентен: сначала по id, затем по стабильным внешним ключам.
    // Раньше applyRemoteSync создавал задачу без id (случайный UUID в контенте),
    // и повтор после обновления страницы добавлял копию с новым id.
    const keys = taskIdentityKeys(task);
    let index = state.tasks.findIndex((entry) => entry.id === task.id);
    let matchedByKey = false;
    if (index < 0 && keys.length) {
      index = state.tasks.findIndex((entry) => {
        const other = taskIdentityKeys(entry);
        return other.some((key) => keys.includes(key));
      });
      matchedByKey = index >= 0;
    }
    if (index >= 0) {
      const prev = state.tasks[index];
      if (matchedByKey) {
        // Сохраняем исходную идентичность задачи и время создания: пользователь
        // мог уже изменить её статус/заметки — они приходят в payload целиком.
        task.id = prev.id;
        task.createdAt = prev.createdAt;
      }
      state.tasks[index] = task;
    } else {
      state.tasks.push(task);
    }
    savedTask = task;
  }
  state.revision += 1;
  await writeTodoState(state);
  if (savedTask && savedTask.orderRef && opts.suppressMarker !== true) {
    Promise.resolve(todoEffects.writeTaskSyncMarker(savedTask)).catch(() => {});
  }
  if (savedTask && opts.suppressRemote !== true) todoEffects.queueRemoteUpsert(savedTask);
  return { ok: true, state, task: savedTask };
}

async function applyLocalTodoDelete(options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const id = String(opts.id || "");
  if (!id || id.length > 100) return { ok: false, error: "Некорректный id задачи" };
  const state = await readTodoState();
  const task = state.tasks.find((entry) => entry.id === id) || null;
  const before = state.tasks.length;
  state.tasks = state.tasks.filter((entry) => entry.id !== id);
  if (state.tasks.length === before) return { ok: false, error: "Задача не найдена" };
  state.revision += 1;
  await writeTodoState(state);
  if (task && opts.suppressRemote !== true) todoEffects.queueRemoteDelete(task);
  return { ok: true, state, id };
}

async function applyLocalTodoStatus(options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const id = String(opts.id || "");
  const status = String(opts.status || "");
  if (!id || id.length > 100) return { ok: false, error: "Некорректный id задачи" };
  if (!TODO_STATUSES.includes(status)) return { ok: false, error: "Некорректный статус задачи" };
  const state = await readTodoState();
  const task = state.tasks.find((entry) => entry.id === id);
  if (!task) return { ok: false, error: "Задача не найдена" };
  task.status = status;
  task.updatedAt = Date.now();
  state.revision += 1;
  await writeTodoState(state);
  if (task.orderRef) Promise.resolve(todoEffects.writeTaskSyncMarker(task)).catch(() => {});
  if (opts.suppressRemote !== true) todoEffects.queueRemoteUpsert(task);
  return { ok: true, state, task };
}

/**
 * Удаляет готовые задачи старше TTL. Remote-delete ставится в очередь до
 * записи состояния: иначе удалённая локально задача вернулась бы синхронизацией.
 */
async function cleanupCompletedTasks(options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const state = await readTodoState();
  const { tasks, removed } = pruneCompletedTasks(
    state.tasks,
    Number(opts.now) > 0 ? Number(opts.now) : Date.now(),
    opts.ttlMs
  );
  if (!removed.length) return { ok: true, removed: 0 };
  state.tasks = tasks;
  state.revision += 1;
  for (const task of removed) {
    if (opts.suppressRemote !== true) todoEffects.queueRemoteDelete(task);
  }
  await writeTodoState(state);
  return { ok: true, removed: removed.length, state };
}

async function applyLocalTodoLinkOrder(options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const id = String(opts.id || "");
  if (!id || id.length > 100) return { ok: false, error: "Некорректный id задачи" };
  const orderRef = normalizeOrderRef(
    opts.orderRef || { num: opts.orderNum, id: opts.orderId, href: opts.href }
  );
  if (!orderRef) return { ok: false, error: "Не указан заказ" };
  const state = await readTodoState();
  const task = state.tasks.find((entry) => entry.id === id);
  if (!task) return { ok: false, error: "Задача не найдена" };
  task.orderRef = orderRef;
  task.kind = "order";
  task.updatedAt = Date.now();
  state.revision += 1;
  await writeTodoState(state);
  Promise.resolve(todoEffects.writeTaskSyncMarker(task)).catch(() => {});
  if (opts.suppressRemote !== true) todoEffects.queueRemoteUpsert(task);
  return { ok: true, state, task };
}

export {
  TODO_STORAGE_KEY,
  TODO_CLEANUP_ALARM,
  TODO_UPSERT_FIELDS,
  configureTodoEffects,
  readTodoState,
  writeTodoState,
  todoResult,
  applyLocalTodoUpsert,
  applyLocalTodoDelete,
  applyLocalTodoStatus,
  applyLocalTodoLinkOrder,
  cleanupCompletedTasks
};
