// CFMod Todo — фильтрация, группировка и сортировка задач. Чистые функции.
import { fuzzyScore } from "./fuzzy.js";

function filterTasks(tasks, options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  let list = Array.isArray(tasks) ? tasks.slice() : [];
  if (opts.filter === "order") {
    list = list.filter((task) => task && task.kind === "order" && task.orderRef);
  } else if (opts.filter === "system") {
    list = list.filter((task) => task && task.kind === "system");
  }
  if (opts.status) {
    list = list.filter((task) => task && task.status === opts.status);
  }
  const query = String(opts.query || "").trim();
  if (query) {
    list = list
      .map((task) => ({
        task,
        score: Math.max(
          fuzzyScore(query, task && task.title),
          fuzzyScore(query, task && task.notes),
          fuzzyScore(query, task && task.orderRef && task.orderRef.num)
        )
      }))
      .filter((entry) => entry.score >= 0)
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.task);
  }
  return list;
}

function groupTasksByStatus(tasks) {
  const groups = { todo: [], in_progress: [], done: [], cancelled: [] };
  for (const task of Array.isArray(tasks) ? tasks : []) {
    if (task && groups[task.status]) groups[task.status].push(task);
  }
  return groups;
}

function sortTasks(tasks, sort = "updated") {
  const list = Array.isArray(tasks) ? tasks.slice() : [];
  if (sort === "title") {
    return list.sort((a, b) => String(a.title || "").localeCompare(String(b.title || ""), "ru"));
  }
  if (sort === "due") {
    return list.sort((a, b) => String(a.dueAt || "9999").localeCompare(String(b.dueAt || "9999")));
  }
  return list.sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
}

export { filterTasks, groupTasksByStatus, sortTasks };
