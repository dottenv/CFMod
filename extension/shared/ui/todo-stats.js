/**
 * CFMod — чистые функции статистики локального планера.
 *
 * Используются двумя способами без правки manifest-типа модулей:
 *   • в Node-тестах — через require() (CommonJS-экспорт в конце файла);
 *   • в content-скриптах — как классический <script>, который публикует
 *     window.__cfTodoStatsUtil до загрузки orders.js / todo.js.
 *
 * chrome API, DOM, fetch и таймеры здесь не используются.
 */
(() => {
  "use strict";

  const GLOBAL = typeof window !== "undefined" ? window : globalThis;
  if (GLOBAL.__cfTodoStatsUtil) return;

  const MAX_BADGE = 99;

  /** Привести счётчик к неотрицательному целому, пригодному для badge. */
  function normalizeCount(value) {
    const num = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(num) || num <= 0) return 0;
    return Math.min(MAX_BADGE, Math.floor(num));
  }

  function normalizeNum(value) {
    return String(value === null || value === undefined ? "" : value)
      .replace(/[\s\u00a0\u200b]/g, "")
      .trim();
  }

  /** Открытая задача = не «Готово» и не «Отменено». */
  function isOpenTask(task) {
    if (!task || typeof task !== "object" || Array.isArray(task)) return false;
    const status = String(task.status || "todo");
    return status !== "done" && status !== "cancelled";
  }

  function tasksOf(state) {
    const src = state && typeof state === "object" ? state : {};
    return Array.isArray(src.tasks) ? src.tasks : [];
  }

  function matchesOrder(task, orderNum) {
    const num = normalizeNum(orderNum);
    if (!num || !task || !task.orderRef) return false;
    const refNum = normalizeNum(task.orderRef.num);
    if (refNum && refNum === num) return true;
    // Номер заказа может быть ещё не резолвен в Id — сверяем и его тоже.
    const refId = normalizeNum(task.orderRef.id);
    return Boolean(refId && refId === num);
  }

  function countOpenTasks(tasks) {
    if (!Array.isArray(tasks)) return 0;
    let count = 0;
    for (const task of tasks) if (isOpenTask(task)) count += 1;
    return count;
  }

  function countOpenTasksForOrder(state, orderNum) {
    let count = 0;
    for (const task of tasksOf(state)) {
      if (isOpenTask(task) && matchesOrder(task, orderNum)) count += 1;
    }
    return count;
  }

  /** Карта «номер заказа → число открытых задач» для всех строк сетки. */
  function countOpenTasksByOrder(state) {
    const result = {};
    for (const task of tasksOf(state)) {
      if (!isOpenTask(task) || !task.orderRef) continue;
      const num = normalizeNum(task.orderRef.num);
      if (!num) continue;
      result[num] = (result[num] || 0) + 1;
    }
    return result;
  }

  const api = {
    MAX_BADGE,
    normalizeCount,
    isOpenTask,
    countOpenTasks,
    countOpenTasksForOrder,
    countOpenTasksByOrder
  };

  GLOBAL.__cfTodoStatsUtil = api;
  if (typeof module !== "undefined" && module && module.exports) module.exports = api;
})();
