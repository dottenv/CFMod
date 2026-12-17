// СГЕНЕРИРОВАНО scripts/build-content.mjs. Не редактировать вручную.
(() => {
  "use strict";
  const GLOBAL = typeof window !== "undefined" && window ? window : globalThis;
  if (GLOBAL.__cfTodoShared) return;

  // shared/todo/tasks.js
  // CFMod Todo — чистые функции работы с локальными задачами.
  // Никаких chrome API, DOM и сетевых вызовов: этот файл используется
  // и в background, и в Node-тестах, и (в виде зеркала) в content/todo.js.

  const TODO_STATUSES = ["todo", "in_progress", "done", "cancelled"];
  const TODO_STATUS_LABELS = {
    todo: "Очередь",
    in_progress: "В работе",
    done: "Готово",
    cancelled: "Отменено"
  };
  const TODO_PRIORITIES = ["low", "normal", "high"];
  const TODO_PRIORITY_LABELS = { low: "Низкий", normal: "Обычный", high: "Высокий" };
  const TODO_KINDS = ["order", "system"];
  const TODO_SOURCES = ["manual", "plan-graph", "plan-graph-today", "overdue-orders", "task-sync", "web"];
  const DEFAULT_TODO_VIEW = {
    filter: "all",
    groupBy: "status",
    sort: "updated",
    boardMode: true,
    showComments: false
  };

  function todoStr(value, limit = 300) {
    return String(value === null || value === undefined ? "" : value).slice(0, limit);
  }

  function todoOneOf(value, list, fallback) {
    return list.includes(value) ? value : fallback;
  }

  function todoIsoOrNull(value) {
    if (value === null || value === undefined || value === "") return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }

  function makeTaskId(prefix = "task") {
    try {
      if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
        return `${prefix}-${globalThis.crypto.randomUUID()}`;
      }
    } catch (_) {
      /* старый движок — fallback ниже */
    }
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  // FNV-1a — тот же алгоритм, что в plan.js и sync-marker.js. Нужен здесь,
  // чтобы не тянуть циклический импорт: plan.js импортирует этот модуль.
  function hashString(value) {
    let hash = 0x811c9dc5;
    const src = String(value === null || value === undefined ? "" : value);
    for (let i = 0; i < src.length; i += 1) {
      hash ^= src.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(36);
  }

  /**
   * Стабильный id для задачи, у которой id не пришел извне. Раньше здесь
   * вызывался makeTaskId() (случайный UUID): один и тот же маркер истории
   * заказа / remote-запись получали новый id при каждом чтении, и повторный
   * upsert создавал копию. Детерминированный id делает повтор идемпотентным.
   */
  function stableTaskId(src) {
    const ref = src.orderRef && typeof src.orderRef === "object" && !Array.isArray(src.orderRef) ? src.orderRef : {};
    const call = src.callRef && typeof src.callRef === "object" && !Array.isArray(src.callRef) ? src.callRef : {};
    return `task-${hashString(JSON.stringify([
      todoStr(src.source, 60),
      todoStr(src.planKey, 120),
      todoStr(src.syncHash, 64),
      todoStr(src.title, 300),
      todoStr(src.notes, 5000),
      todoStr(ref.num || ref.number, 64),
      todoStr(ref.id, 64),
      todoStr(call.entityId, 100)
    ]))}`;
  }

  /**
   * Ключи идентичности задачи: id + стабильные внешние ключи. По ним
   * дедуплицируются и normalizeTodoState, и TODO_UPSERT в background.
   */
  function taskIdentityKeys(task) {
    if (!task || typeof task !== "object") return [];
    const keys = [];
    const id = todoStr(task.id, 100);
    if (id) keys.push(`id:${id}`);
    const ref = task.orderRef && typeof task.orderRef === "object" && !Array.isArray(task.orderRef) ? task.orderRef : {};
    const orderNum = todoStr(ref.num || ref.number, 64).trim();
    const syncHash = todoStr(task.syncHash, 64).trim();
    if (syncHash) keys.push(`sync:${syncHash}|${orderNum}`);
    const planKey = todoStr(task.planKey, 120).trim();
    if (planKey) keys.push(`plan:${planKey}`);
    return keys;
  }

  /** Старая aggregate-задача «Прозвонить план-график» — больше не создаётся. */
  function isLegacyAggregateTask(task) {
    if (!task || typeof task !== "object") return false;
    return task.source === "plan-graph" &&
      todoStr(task.title, 300).trim().toLowerCase() === "прозвонить план-график" &&
      /^plan-graph-/.test(todoStr(task.id, 100));
  }

  function makeChecklistId() {
    return makeTaskId("cl");
  }

  function normalizeStatus(value, fallback = "todo") {
    return todoOneOf(value, TODO_STATUSES, fallback);
  }

  function normalizePriority(value, fallback = "normal") {
    return todoOneOf(value, TODO_PRIORITIES, fallback);
  }

  function normalizeKind(value, fallback = "order") {
    return todoOneOf(value, TODO_KINDS, fallback);
  }

  function normalizeSource(value, fallback = "manual") {
    return todoOneOf(value, TODO_SOURCES, fallback);
  }

  function normalizeOrderRef(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const num = todoStr(value.num || value.number, 64).trim();
    const id = todoStr(value.id, 64).trim();
    const href = todoStr(value.href, 300).trim();
    return num || id ? { num, id, href } : null;
  }

  function normalizeCallRef(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const entityId = todoStr(value.entityId || value.id, 100).trim();
    if (!entityId) return null;
    return {
      entityId,
      entityType: todoStr(value.entityType || "Enrollment", 60).trim() || "Enrollment",
      phone: todoStr(value.phone || value.customerPhone, 40).trim(),
      customerName: todoStr(value.customerName, 120).trim()
    };
  }

  function normalizeChecklist(value) {
    const list = Array.isArray(value) ? value.slice(0, 100) : [];
    const out = [];
    for (const item of list) {
      const text = todoStr(item && item.text, 300).trim();
      if (!text) continue;
      out.push({
        id: todoStr(item && item.id, 64) || makeChecklistId(),
        text,
        done: Boolean(item && item.done)
      });
    }
    return out;
  }

  function normalizeView(value) {
    const src = value && typeof value === "object" ? value : {};
    return {
      filter: todoOneOf(src.filter, ["all", "order", "system"], DEFAULT_TODO_VIEW.filter),
      groupBy: todoOneOf(src.groupBy, ["status"], DEFAULT_TODO_VIEW.groupBy),
      sort: todoOneOf(src.sort, ["updated", "title", "due"], DEFAULT_TODO_VIEW.sort),
      boardMode: src.boardMode === undefined ? DEFAULT_TODO_VIEW.boardMode : Boolean(src.boardMode),
      showComments: src.showComments === undefined ? DEFAULT_TODO_VIEW.showComments : Boolean(src.showComments)
    };
  }

  function normalizeTask(input, now = Date.now()) {
    const src = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const createdAt = Number(src.createdAt) > 0 ? Number(src.createdAt) : now;
    const updatedAt = Number(src.updatedAt) > 0 ? Number(src.updatedAt) : now;
    const task = {
      id: todoStr(src.id, 100) || stableTaskId(src),
      kind: normalizeKind(src.kind),
      title: todoStr(src.title, 300) || "Без названия",
      notes: todoStr(src.notes, 5000),
      status: normalizeStatus(src.status),
      priority: normalizePriority(src.priority),
      dueAt: todoIsoOrNull(src.dueAt),
      checklist: normalizeChecklist(src.checklist),
      orderRef: normalizeOrderRef(src.orderRef),
      source: normalizeSource(src.source),
      createdAt,
      updatedAt
    };
    if (src.planKey) task.planKey = todoStr(src.planKey, 120);
    // Ссылка на реальную телефонию CrmFix. Только локальное хранилище:
    // в маркер истории заказа и в remote-синк не попадает.
    const callRef = normalizeCallRef(src.callRef);
    if (callRef) task.callRef = callRef;
    // Служебные поля синхронизации через историю заказа: только локальное хранилище.
    if (src.syncHash) task.syncHash = todoStr(src.syncHash, 120);
    if (src.syncUpdatedAt) task.syncUpdatedAt = todoStr(src.syncUpdatedAt, 40);
    // Исполнитель приходит только из remote-канала §3.2; в маркер не попадает.
    if (src.assignee) task.assignee = todoStr(src.assignee, 120);
    return task;
  }

  /** Сколько хранить выполненные/отменённые задачи, прежде чем удалить. */
  const COMPLETED_TASK_TTL_MS = 7 * 24 * 60 * 60 * 1000;

  function isCompletedTask(task) {
    return Boolean(task) && (task.status === "done" || task.status === "cancelled");
  }

  function completedAtMs(task) {
    const updated = Number(task && task.updatedAt) || 0;
    const created = Number(task && task.createdAt) || 0;
    return Math.max(updated, created);
  }

  /**
   * Чистка готовых задач: done/cancelled старше ttl удаляются, остальные
   * остаются как есть. Возвращает и удалённые записи, чтобы background успел
   * отправить remote-delete до записи нового состояния.
   */
  function pruneCompletedTasks(tasks, now = Date.now(), ttlMs = COMPLETED_TASK_TTL_MS) {
    const list = Array.isArray(tasks) ? tasks : [];
    const current = Number(now) || Date.now();
    const ttl = Number(ttlMs) > 0 ? Number(ttlMs) : COMPLETED_TASK_TTL_MS;
    const kept = [];
    const removed = [];
    for (const task of list) {
      if (isCompletedTask(task) && current - completedAtMs(task) >= ttl) removed.push(task);
      else kept.push(task);
    }
    return { tasks: kept, removed };
  }

  function normalizeTodoState(stored, now = Date.now()) {
    const src = stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
    // Нормализация не должна ни создавать ghost-задачу, ни размножать копии:
    // дубли одного id/SyncHash/planKey схлопываются, legacy-агрегат отбрасывается.
    const tasks = [];
    const seen = new Set();
    for (const raw of Array.isArray(src.tasks) ? src.tasks : []) {
      const task = normalizeTask(raw, now);
      if (isLegacyAggregateTask(task)) continue;
      const keys = taskIdentityKeys(task);
      if (keys.length && keys.some((key) => seen.has(key))) continue;
      for (const key of keys) seen.add(key);
      tasks.push(task);
    }
    return {
      v: 1,
      revision: Math.max(0, Number(src.revision) || 0),
      tasks,
      view: normalizeView(src.view)
    };
  }

  function canTransition(from, to) {
    return TODO_STATUSES.includes(from) && TODO_STATUSES.includes(to) && from !== to;
  }

  function transitionStatus(task, status, now = Date.now()) {
    const next = normalizeStatus(status, null);
    if (!next || !task) return task || null;
    return normalizeTask({ ...task, status: next, updatedAt: now }, now);
  }

  // shared/todo/fuzzy.js
  // CFMod Todo — «резиновый» поиск. Чистая функция: последовательное совпадение
  // символов с оценкой за подряд идущие символы/начало строки.

  function fuzzyNorm(value) {
    return String(value === null || value === undefined ? "" : value)
      .toLowerCase()
      .replace(/[\s\u00a0\u200b]+/g, "");
  }

  function fuzzyScore(query, text) {
    const q = fuzzyNorm(query);
    const t = fuzzyNorm(text);
    if (!q) return 0;
    if (!t) return -1;

    const direct = t.indexOf(q);
    if (direct >= 0) {
      return Math.max(1, Math.round(1000 - direct * 2 - Math.max(0, t.length - q.length) * 0.5));
    }

    let qi = 0;
    let score = 0;
    let streak = 0;
    let first = -1;
    let last = -1;
    let gaps = 0;
    for (let i = 0; i < t.length && qi < q.length; i += 1) {
      if (t[i] === q[qi]) {
        if (first < 0) first = i;
        if (last >= 0 && i - last > 1) gaps += i - last - 1;
        streak += 1;
        score += 12 + Math.min(streak, 5) * 3;
        last = i;
        qi += 1;
      } else {
        streak = 0;
      }
    }
    if (qi < q.length) return -1;
    if (first === 0) score += 40;
    score -= gaps * 2;
    score -= Math.max(0, t.length - q.length) * 0.2;
    return Math.max(1, Math.round(score));
  }

  function fuzzySearch(items, query, getText) {
    const list = Array.isArray(items) ? items : [];
    const q = String(query || "").trim();
    if (!q) return list.slice();
    return list
      .map((item, index) => ({
        item,
        index,
        score: fuzzyScore(q, typeof getText === "function" ? getText(item) : item)
      }))
      .filter((entry) => entry.score >= 0)
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .map((entry) => entry.item);
  }

  // shared/todo/filters.js
  // CFMod Todo — фильтрация, группировка и сортировка задач. Чистые функции.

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

  // shared/todo/plan.js
  // CFMod Todo — сканер план-графика. Чистые функции разбора и стабильного ключа.

  const PLAN_RE = /план[-\s]?график/i;
  // Aggregate-задача «Прозвонить план-график» УДАЛЕНА: её создавал старый
  // DOM-сканер при каждом обновлении страницы. Реальные задачи приходят из
  // /odata/enrollments (plan-entries.js → makeEnrollmentTasks). Никакий код
  // не должен больше конструировать эту задачу.

  function findPlanLines(text, limit = 30) {
    const rows = String(text || "").split(/\r?\n/);
    const seen = new Set();
    const out = [];
    for (const raw of rows) {
      const line = raw.replace(/\s+/g, " ").trim();
      if (line.length < 5 || line.length > 300 || !PLAN_RE.test(line)) continue;
      const key = line.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(line);
      if (out.length >= limit) break;
    }
    return out;
  }

  function scanPlanSources(sources, limit = 30) {
    const rows = Array.isArray(sources) ? sources : [];
    const seen = new Set();
    const out = [];
    for (const source of rows) {
      for (const line of findPlanLines(source, limit)) {
        const key = line.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(line);
        if (out.length >= limit) return out;
      }
    }
    return out;
  }

  function hashString(value) {
    let hash = 0x811c9dc5;
    const src = String(value === null || value === undefined ? "" : value);
    for (let i = 0; i < src.length; i += 1) {
      hash ^= src.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(36);
  }

  // Блок «Сегодня» внутри план-графика: заголовок сам в задачи не попадает.
  const TODAY_HEADER_RE = /^\s*(?:[•*\u2013\u2014-]\s*)?(?:(?:план(?:[-\s]?график)?\s*)?(?:на\s+)?)?(?:сегодня|today)(?=\s|$|:|\.|,)\s*[:\-–—.]?\s*(.*)$/i;
  const TODAY_END_RE = /^\s*(?:[•*\u2013\u2014-]\s*)?(?:завтра|tomorrow|послезавтра|на\s+неделю|неделя|week|итого|total|план(?:[-\s]?график)?)\s*(?::|$|\s)/i;
  const TODAY_SOURCE = "plan-graph-today";

  function localDayKey(now = Date.now()) {
    const value = Number(now) > 0 ? Number(now) : Date.now();
    const date = new Date(value);
    return [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, "0"),
      String(date.getDate()).padStart(2, "0")
    ].join("-");
  }

  function todayEntryText(raw) {
    return String(raw === null || raw === undefined ? "" : raw)
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^[•*\u2013\u2014\-\s]+/, "")
      .replace(/^\d+[.)]\s*/, "")
      .trim()
      .slice(0, 300);
  }

  function findTodayPlanEntries(sources, limit = 50) {
    const rows = Array.isArray(sources) ? sources : [sources];
    const max = Number(limit) > 0 ? Number(limit) : 50;
    const seen = new Set();
    const out = [];
    let inToday = false;
    for (const rawSource of rows) {
      if (out.length >= max) break;
      const source = typeof rawSource === "string"
        ? rawSource
        : rawSource && typeof rawSource === "object"
          ? String(rawSource.text || rawSource.innerText || rawSource.label || "")
          : String(rawSource === null || rawSource === undefined ? "" : rawSource);
      for (const raw of source.split(/\r?\n/)) {
        if (out.length >= max) break;
        const line = String(raw).replace(/\s+/g, " ").trim();
        const header = line.match(TODAY_HEADER_RE);
        if (header) {
          inToday = true;
          const inline = todayEntryText(header[1]);
          if (inline.length >= 4 && !TODAY_END_RE.test(inline) && !seen.has(inline.toLowerCase())) {
            seen.add(inline.toLowerCase());
            out.push(inline);
          }
          continue;
        }
        if (!inToday || !line) continue;
        if (TODAY_END_RE.test(line)) {
          inToday = false;
          continue;
        }
        const text = todayEntryText(line);
        if (text.length < 4 || (PLAN_RE.test(text) && text.length < 40)) continue;
        const key = text.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(text);
      }
    }
    return out;
  }

  function makeTodayPlanTask(entry, options = {}) {
    const opts = options && typeof options === "object" ? options : {};
    const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
    const serviceCenterId = String(opts.serviceCenterId || "default");
    const raw = entry && typeof entry === "object"
      ? String(entry.text || entry.label || "")
      : String(entry === null || entry === undefined ? "" : entry);
    const text = todayEntryText(raw);
    const id = `today-${hashString(`${text}|${serviceCenterId}`)}`;
    const planKey = `today-${hashString(JSON.stringify([text, serviceCenterId, localDayKey(now)]))}`;
    const title = text ? text.slice(0, 80) : "Пункт плана: без текста";
    return normalizeTask({
      id,
      kind: "system",
      title,
      notes: text,
      status: "todo",
      priority: "normal",
      dueAt: null,
      checklist: [{ id: makeChecklistId(), text: (text || "Пункт плана").slice(0, 300), done: false }],
      orderRef: null,
      source: TODAY_SOURCE,
      planKey,
      createdAt: now,
      updatedAt: now
    }, now);
  }

  function serviceCenterKey(ctx = {}) {
    const src = ctx && typeof ctx === "object" ? ctx : {};
    if (src.serviceCenterId) return String(src.serviceCenterId);
    const keys = Array.isArray(src.keys) ? src.keys : [];
    const key =
      keys.find((item) => String(item).startsWith("ORDERS_CONTROL_LAST_OPENING_DAY_")) ||
      keys.find((item) => /^PHOTOMONITORING_[0-9a-f-]{36}$/i.test(String(item)));
    if (key) {
      return String(key)
        .replace("ORDERS_CONTROL_LAST_OPENING_DAY_", "")
        .replace("PHOTOMONITORING_", "");
    }
    return String(src.host || src.href || "default");
  }

  // shared/todo/plan-entries.js
  // CFMod Todo — записи план-графика CrmFix: одна запись = одна задача.
  // Чистые функции: никаких chrome API, DOM и сетевых вызовов.
  // Источник — /odata/enrollments (см. background.js: PLAN_ENROLLMENTS).

  const PLAN_ENTRY_SOURCE = "plan-graph";
  const PLAN_HREF = "https://crmfix.ru/schedule";

  function hashString(value) {
    let hash = 0x811c9dc5;
    const src = String(value === null || value === undefined ? "" : value);
    for (let i = 0; i < src.length; i += 1) {
      hash ^= src.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(36);
  }

  function field(value, limit = 200) {
    return String(value === null || value === undefined ? "" : value)
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, limit);
  }

  function nestedName(value) {
    if (!value || typeof value !== "object") return "";
    return field(value.Name || value.name || value.FullName || value.title || "", 200);
  }

  function formatDate(iso) {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return field(iso, 40);
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  /**
   * У записи уже есть отметка обзвона «Придет» или «Пришел»? В CrmFix это
   * IsNotCame = «Придет» и IsCame = «Приш.». Такие записи в планер не тащим:
   * они только засоряют список.
   */
  function isEnrollmentAlreadyHandled(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const came = field(src.IsCame, 40).toLocaleLowerCase("ru-RU");
    const notCame = field(src.IsNotCame, 40).toLocaleLowerCase("ru-RU");
    return came.startsWith("приш") || notCame.startsWith("прид");
  }

  /**
   * Приводит одну запись /odata/enrollments к задаче планера.
   * Стабильный id по Id записи: повторное сканирование не дублирует задачи.
   */
  function makeEnrollmentTask(raw, options = {}) {
    const src = raw && typeof raw === "object" ? raw : {};
    const opts = options && typeof options === "object" ? options : {};
    const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
    const serviceCenterId = field(opts.serviceCenterId || src.ServiceCenterId, 100) || "default";

    const id = field(src.Id || src.id, 100);
    if (!id) return null;
    if (isEnrollmentAlreadyHandled(src)) return null;

    const name = field(src.CustomerName || src.customerName, 120) || "Клиент без имени";
    const phone = field(src.CustomerPhone || src.CleanCustomerPhone || src.customerPhone, 40);
    const model = nestedName(src.Model);
    const service = nestedName(src.Service);
    const target = nestedName(src.Target);
    const color = nestedName(src.Color);
    const master = nestedName(src.User);
    const dateBegin = field(src.DateBegin || src.dateBegin, 40);
    const dateEnd = field(src.DateEnd || src.dateEnd, 40);
    const comment = field(src.Comment || src.Reason, 400);
    const confirmed = Boolean(src.Confirmed);
    const warranted = Boolean(src.IsWarranted);
    const type = field(src.Type, 60);

    const parts = [name, model, service].filter(Boolean);
    const title = (parts.join(" · ") || "Запись в плане-графике").slice(0, 300);

    const lines = [
      "Запись из плана-графика CrmFix",
      `Дата: ${formatDate(dateBegin)}${dateEnd ? ` — ${formatDate(dateEnd)}` : ""}`,
      `Клиент: ${name}`,
      phone ? `Телефон: ${phone}` : "",
      model ? `Устройство: ${model}` : "",
      color ? `Цвет: ${color}` : "",
      service ? `Работа: ${service}` : "",
      target ? `Цель записи: ${target}` : "",
      master ? `Мастер: ${master}` : "",
      `Подтверждено: ${confirmed ? "да" : "нет"}`,
      warranted ? "Гарантийный: да" : "",
      comment ? `Комментарий: ${comment}` : "",
      type ? `Тип записи: ${type}` : "",
      `План-график: ${PLAN_HREF}`
    ].filter(Boolean);

    const beginMs = dateBegin ? new Date(dateBegin).getTime() : NaN;
    const soon = Number.isFinite(beginMs) && beginMs - now <= 24 * 60 * 60 * 1000;
    const priority = !confirmed || soon ? "high" : "normal";

    const planKey = `enroll-${hashString(JSON.stringify([id, dateBegin, phone, service, updatedStamp(src), serviceCenterId]))}`;

    return normalizeTask({
      id: `enroll-${hashString(`${id}|${serviceCenterId}`)}`,
      kind: "system",
      title,
      notes: lines.join("\n"),
      status: "todo",
      priority,
      dueAt: dateBegin || null,
      checklist: [
        { text: "Позвонить клиенту", done: false },
        { text: "Подтвердить запись", done: false }
      ],
      orderRef: null,
      callRef: {
        entityId: id,
        entityType: "Enrollment",
        phone,
        customerName: name
      },
      source: PLAN_ENTRY_SOURCE,
      planKey,
      createdAt: now,
      updatedAt: now
    }, now);
  }

  function updatedStamp(src) {
    return field(src.DwhModifiedAt || src.DateUpdate || src.Created || "", 40);
  }

  /** Все задачи из ответа /odata/enrollments. Битые записи пропускаем. */
  function makeEnrollmentTasks(rows, options = {}) {
    const list = Array.isArray(rows) ? rows : [];
    const seen = new Set();
    const out = [];
    for (const row of list) {
      const task = makeEnrollmentTask(row, options);
      if (!task || seen.has(task.id)) continue;
      seen.add(task.id);
      out.push(task);
    }
    return out;
  }

  /** Старая aggregate-задача «Прозвонить план-график» — её больше не создаём. */
  function isLegacyPlanTask(task) {
    if (!task || typeof task !== "object") return false;
    return task.source === "plan-graph" &&
      String(task.title || "").trim().toLowerCase() === "прозвонить план-график" &&
      /^plan-graph-/.test(String(task.id || ""));
  }

  /** Окно план-графика: с начала сегодня до конца today+7. */
  const PLAN_WINDOW_DAYS = 7;

  function isEnrollmentInPlanWindow(raw, now = Date.now()) {
    const value = raw && typeof raw === "object"
      ? (raw.DateBegin || raw.dateBegin || raw.date)
      : raw;
    const at = Date.parse(String(value === null || value === undefined ? "" : value));
    if (!Number.isFinite(at)) return false;
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setDate(end.getDate() + PLAN_WINDOW_DAYS + 1);
    return at >= start.getTime() && at < end.getTime();
  }

  // shared/todo/overdue.js
  // CFMod Todo — просроченные заказы из колонки «Просрочка (Дни)» на /orders.
  // Чистые функции: никаких chrome API, DOM и сетевых вызовов.

  const OVERDUE_SOURCE = "overdue-orders";
  const OVERDUE_LIMIT = 50;
  const ORDER_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;

  function readDays(value) {
    if (typeof value === "number") return Number.isFinite(value) ? Math.floor(value) : 0;
    const text = String(value === null || value === undefined ? "" : value).trim();
    const match = text.match(/\d+/);
    if (!match) return 0;
    // «-2» и «-2 дн.» — отрицательное значение; «- 2» уже не минус, а дефис.
    return /^-\d/.test(text) ? -Number(match[0]) : Number(match[0]);
  }

  /** Дата создания заказа: «19.11.2026, 19:47», ISO или NaN для мусора. */
  function parseOrderCreatedAt(value) {
    const text = String(value === null || value === undefined ? "" : value).trim();
    if (!text) return NaN;
    const match = text.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:,\s*(\d{1,2}):(\d{2}))?$/);
    if (match) {
      return new Date(
        Number(match[3]), Number(match[2]) - 1, Number(match[1]),
        Number(match[4] || 0), Number(match[5] || 0)
      ).getTime();
    }
    // Кроме русского формата принимаем только ISO-подобную дату, иначе
    // Date.parse в разных движках разбирает «19/11/2026» по-своему.
    if (!/^\d{4}-\d{2}-\d{2}/.test(text)) return NaN;
    const iso = Date.parse(text);
    return Number.isFinite(iso) ? iso : NaN;
  }

  /** Заказ не старше года: старые и нераспарсенные даты сканеры отбрасывают. */
  function isRecentOrder(row, now = Date.now()) {
    const at = parseOrderCreatedAt(row && row.createdAt);
    if (!Number.isFinite(at)) return false;
    return now - at <= ORDER_MAX_AGE_MS;
  }

  function rowDays(row) {
    if (!row || typeof row !== "object") return 0;
    if (row.overdueDays !== undefined) return readDays(row.overdueDays);
    if (row.days !== undefined) return readDays(row.days);
    if (row.daysOverdue !== undefined) return readDays(row.daysOverdue);
    return readDays(row.overdue);
  }

  function findOverdueRows(rows, limit = OVERDUE_LIMIT, options = {}) {
    const list = Array.isArray(rows) ? rows : [];
    const max = Number(limit) > 0 ? Number(limit) : OVERDUE_LIMIT;
    const opts = options && typeof options === "object" ? options : {};
    const requireCreatedAt = opts.requireCreatedAt === true;
    const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
    const seen = new Set();
    const out = [];
    for (const row of list) {
      if (out.length >= max) break;
      if (!row || typeof row !== "object") continue;
      const days = rowDays(row);
      const num = String(row.num || row.number || "").replace(/[\s\u00a0\u200b]/g, "").trim();
      if (days <= 0 || !num || seen.has(num)) continue;
      if (requireCreatedAt && !isRecentOrder(row, now)) continue;
      seen.add(num);
      out.push({
        ...row,
        num,
        overdueDays: days,
        id: String(row.id || ""),
        href: String(row.href || ""),
        label: String(row.label || "").replace(/\s+/g, " ").trim().slice(0, 90)
      });
    }
    return out;
  }

  function makeOverdueTask(row, options = {}) {
    const opts = options && typeof options === "object" ? options : {};
    const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
    const source = row && typeof row === "object" ? row : {};
    const days = Number(opts.days) > 0 ? Math.floor(Number(opts.days)) : rowDays(source);
    const num = String(source.num || source.number || "").replace(/[\s\u00a0\u200b]/g, "").trim();
    if (!num || days <= 0) return null;
    const serviceCenterId = String(opts.serviceCenterId || source.serviceCenterId || "default");
    const planKey = `overdue-${hashString(JSON.stringify([num, days, serviceCenterId, localDayKey(now)]))}`;
    const id = `overdue-${hashString(`${num}|${serviceCenterId}`)}`;

    // Срок из строки можно использовать только если он ещё не прошёл.
    let dueAt = null;
    if (source.dueAt) {
      const due = new Date(source.dueAt);
      if (!Number.isNaN(due.getTime()) && due.getTime() >= now) dueAt = due.toISOString();
    }

    return normalizeTask({
      id,
      kind: "order",
      title: `Просроченный заказ №${num} · ${days === 1 ? "1 дн." : `${days} дн.`}`,
      notes: `Просрочка ${days} дн. по данным колонки «Просрочка (Дни)»`,
      status: "todo",
      priority: "normal",
      dueAt,
      checklist: [{
        id: `cl-${hashString(`${id}-check`)}`,
        text: `Уточнить причину просрочки по заказу №${num}`,
        done: false
      }],
      orderRef: {
        num,
        id: String(opts.id || source.id || ""),
        href: String(source.href || "")
      },
      source: OVERDUE_SOURCE,
      planKey,
      createdAt: Number(source.createdAt) > 0 ? Number(source.createdAt) : now,
      updatedAt: now
    }, now);
  }

  // Мусор сканера: задача overdue-orders с нулевой/отрицательной просрочкой.
  // Ручные и синхронизированные задачи не трогаем, даже если в заметке «0 дн.».
  const STALE_OVERDUE_NOTES_RE = /просроч[^\s:]*\s*:?\s*(-?\d+)\s*(?:дн\.?|дней|день)|(-?\d+)\s*(?:дн\.?|дней|день)\s*просроч/i;
  const STALE_OVERDUE_TITLE_RE = /просроченн\S*\s+заказ[^\n]*?(-?\d+)\s*(?:дн\.?|дней|день)/i;

  function isStaleZeroOverdueTask(task) {
    if (!task || typeof task !== "object") return false;
    if (task.source !== OVERDUE_SOURCE) return false;
    const notes = String(task.notes || "").match(STALE_OVERDUE_NOTES_RE);
    if (notes) return Number(notes[1] === undefined ? notes[2] : notes[1]) <= 0;
    const title = String(task.title || "").match(STALE_OVERDUE_TITLE_RE);
    return Boolean(title && Number(title[1]) <= 0);
  }

  // shared/todo/remote-client.js
  // CFMod Todo — чистый мост к отдельному серверу синхронизации (§3 SPEC).
  // Никаких chrome API, fetch, DOM и таймеров: только преобразование форм задачи,
  // слияние записей и нормализация настроек. Ответственность за сеть и storage
  // лежит на background.js. В этот поток НЕ попадают токены CrmFix, install_id,
  // JWT, комментарии заказа и телеметрия stats-бэкенда (127.0.0.1:8000).

  /**
   * Адрес сервера НЕ хардкодится: он приходит из shared/local-web-url.json,
   * куда инсталлятор cfmod-local пишет apiPublicUrl. Пока конфиг пуст или
   * сервер не отвечает, канал остаётся выключенным и работает только локально.
   * auto=true — автоматический режим; явный auto=false означает отказ пользователя.
   */
  const REMOTE_DEFAULT_SETTINGS = Object.freeze({
    enabled: false,
    auto: true,
    baseUrl: "",
    lastRevision: 0,
    lastSyncAt: null,
    lastError: null,
    // Один раз отправляем все локальные задачи на сервер: иначе задачи,
    // созданные до включения канала, никогда не появятся в веб-планере.
    initialPushDone: false
  });

  const REMOTE_STATUSES = ["todo", "in_progress", "done", "cancelled"];
  const REMOTE_PRIORITIES = ["low", "normal", "high"];
  const REMOTE_KINDS = ["order", "system"];
  // "web" приходит из мобильного клиента, локально это обычная ручная задача.
  const REMOTE_SOURCES = ["manual", "plan-graph", "plan-graph-today", "overdue-orders", "task-sync", "web"];

  function remoteStr(value, limit = 300) {
    return String(value === null || value === undefined ? "" : value).slice(0, limit);
  }

  function remoteOneOf(value, list, fallback) {
    return list.includes(value) ? value : fallback;
  }

  /** ISO-строка из ISO/Date/epoch-ms; null для невалидных значений. */
  function remoteIsoOrNull(value) {
    if (value === null || value === undefined || value === "") return null;
    let time;
    if (value instanceof Date) time = value.getTime();
    else if (typeof value === "number") time = value > 0 ? value : NaN;
    else if (typeof value === "string" || typeof value === "bigint") {
      const numeric = Number(value);
      time = /^\d+$/.test(String(value)) && numeric > 0 ? numeric : new Date(String(value)).getTime();
    } else return null;
    return Number.isFinite(time) && time > 0 ? new Date(time).toISOString() : null;
  }

  /** epoch-ms из ISO/Date/epoch-ms; 0 для невалидных значений. */
  function remoteTime(value) {
    const iso = remoteIsoOrNull(value);
    return iso ? new Date(iso).getTime() : 0;
  }

  function remoteTaskId(prefix = "task") {
    try {
      if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
        return `${prefix}-${globalThis.crypto.randomUUID()}`;
      }
    } catch (_) {
      /* старый движок — fallback ниже */
    }
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  /**
   * Стабильный id для remote-записи без id. Раньше каждый pull генерировал
   * случайный id, из-за чего одна и та же запись сервера превращалась в новые
   * локальные задачи после обновления страницы.
   */
  function stableRemoteTaskId(src) {
    const s = src && typeof src === "object" && !Array.isArray(src) ? src : {};
    const ref = remoteOrderRef(s.orderRef);
    return `task-${hashString(JSON.stringify([
      remoteStr(s.source, 60),
      remoteStr(s.planKey, 120),
      remoteStr(s.syncHash, 64),
      remoteStr(s.title, 300),
      remoteStr(s.notes, 5000),
      ref ? ref.num : "",
      ref ? ref.id : "",
      remoteStr(s.callRef && s.callRef.entityId, 100)
    ]))}`;
  }

  function remoteChecklist(value) {
    const list = Array.isArray(value) ? value.slice(0, 100) : [];
    const out = [];
    for (const item of list) {
      const text = remoteStr(item && item.text, 300).trim();
      if (!text) continue;
      out.push({
        id: remoteStr(item && item.id, 64) || remoteTaskId("cl"),
        text,
        done: Boolean(item && item.done)
      });
    }
    return out;
  }

  function remoteOrderRef(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const num = remoteStr(value.num || value.number, 64).trim();
    const id = remoteStr(value.id, 64).trim();
    const href = remoteStr(value.href, 300).trim();
    return num || id ? { num, id, href } : null;
  }

  /**
   * Локальная задача → Task контракта §3.2 (только whitelist полей).
   * `options.deleted` используется для tombstone при локальном удалении.
   */
  function buildRemoteTask(task, options = {}) {
    const opts = options && typeof options === "object" ? options : {};
    const src = task && typeof task === "object" && !Array.isArray(task) ? task : {};
    const fallback = remoteIsoOrNull(opts.now) || new Date().toISOString();
    const updatedAt = remoteIsoOrNull(src.updatedAt) || fallback;
    return {
      id: remoteStr(src.id, 100) || stableRemoteTaskId(src),
      title: remoteStr(src.title, 300),
      notes: remoteStr(src.notes, 5000),
      kind: remoteOneOf(src.kind, REMOTE_KINDS, "order"),
      status: remoteOneOf(src.status, REMOTE_STATUSES, "todo"),
      priority: remoteOneOf(src.priority, REMOTE_PRIORITIES, "normal"),
      dueAt: remoteIsoOrNull(src.dueAt),
      checklist: remoteChecklist(src.checklist),
      orderRef: remoteOrderRef(src.orderRef),
      source: remoteOneOf(src.source, REMOTE_SOURCES, "manual"),
      planKey: src.planKey ? remoteStr(src.planKey, 120) : null,
      syncHash: src.syncHash ? remoteStr(src.syncHash, 120) : null,
      syncUpdatedAt: remoteIsoOrNull(src.syncUpdatedAt),
      assignee: src.assignee ? remoteStr(src.assignee, 120) : null,
      createdAt: remoteIsoOrNull(src.createdAt) || updatedAt || fallback,
      updatedAt,
      deleted: opts.deleted === true || src.deleted === true
    };
  }

  /**
   * Task контракта §3.2 → локальная задача todoState. Tombstone → null.
   * `options.local` помогает сохранить createdAt, если сервер его не прислал;
   * `options.now` делает функцию детерминированной в тестах.
   */
  function applyRemoteTask(remote, options = {}) {
    const opts = options && typeof options === "object" ? options : {};
    const src = remote && typeof remote === "object" && !Array.isArray(remote) ? remote : null;
    if (!src || src.deleted === true) return null;

    const now = remoteTime(opts.now) || Date.now();
    const local = opts.local && typeof opts.local === "object" && !Array.isArray(opts.local) ? opts.local : null;
    const createdAt = remoteTime(src.createdAt) || remoteTime(local && local.createdAt) || now;
    const updatedAt = remoteTime(src.updatedAt) || now;
    const task = {
      id: remoteStr(src.id, 100) || stableRemoteTaskId(src),
      kind: remoteOneOf(src.kind, REMOTE_KINDS, "order"),
      title: remoteStr(src.title, 300) || "Без названия",
      notes: remoteStr(src.notes, 5000),
      status: remoteOneOf(src.status, REMOTE_STATUSES, "todo"),
      priority: remoteOneOf(src.priority, REMOTE_PRIORITIES, "normal"),
      dueAt: remoteIsoOrNull(src.dueAt),
      checklist: remoteChecklist(src.checklist),
      orderRef: remoteOrderRef(src.orderRef),
      source: remoteOneOf(src.source, REMOTE_SOURCES, "manual"),
      createdAt,
      updatedAt
    };
    const planKey = src.planKey ? remoteStr(src.planKey, 120) : "";
    if (planKey) task.planKey = planKey;
    const syncHash = src.syncHash ? remoteStr(src.syncHash, 120) : "";
    if (syncHash) task.syncHash = syncHash;
    const syncUpdatedAt = remoteIsoOrNull(src.syncUpdatedAt);
    if (syncUpdatedAt) task.syncUpdatedAt = syncUpdatedAt;
    const assignee = src.assignee ? remoteStr(src.assignee, 120) : "";
    if (assignee) task.assignee = assignee;
    return task;
  }

  function sameRemotePayload(a, b) {
    return JSON.stringify(buildRemoteTask(a)) === JSON.stringify(buildRemoteTask(b));
  }

  /**
   * Слияние локальных задач и выборки /api/sync. Побеждает больший updatedAt;
   * при равенстве — серверная версия (но идентичные записи пропускаются, чтобы
   * не увеличивать revision из-за собственного эха после push).
   * Возвращает полный список tasks и списки записей, которые надо применить
   * внутренними мутациями с suppressMarker/suppressRemote.
   */
  function mergeRemoteTasks(localTasks, remoteTasks, options = {}) {
    const opts = options && typeof options === "object" ? options : {};
    const byId = new Map();
    for (const task of Array.isArray(localTasks) ? localTasks : []) {
      if (!task || typeof task !== "object") continue;
      const id = remoteStr(task.id, 100);
      if (id) byId.set(id, task);
    }

    const applied = [];
    const deletedIds = [];
    for (const raw of Array.isArray(remoteTasks) ? remoteTasks : []) {
      if (!raw || typeof raw !== "object") continue;
      const id = remoteStr(raw.id, 100);
      if (!id) continue;
      if (raw.deleted === true) {
        if (byId.has(id)) {
          byId.delete(id);
          deletedIds.push(id);
        }
        continue;
      }
      const local = byId.get(id) || null;
      const next = applyRemoteTask(raw, { local, now: opts.now });
      if (!next) continue;
      if (local) {
        const localTime = remoteTime(local.updatedAt);
        const nextTime = remoteTime(next.updatedAt);
        if (nextTime < localTime) continue;
        if (nextTime === localTime && sameRemotePayload(local, next)) continue;
      }
      byId.set(id, next);
      applied.push(next);
    }
    return { tasks: [...byId.values()], applied, deletedIds };
  }

  /** Настройки remote-канала: авто-режим, адрес только из конфига инсталлятора. */
  function normalizeRemoteSettings(value) {
    const src = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    let baseUrl = remoteStr(src.baseUrl === undefined ? "" : src.baseUrl, 200).trim().replace(/\/+$/, "");
    if (!/^https?:\/\/[^\s?#]+$/i.test(baseUrl)) baseUrl = "";
    const lastError = src.lastError ? remoteStr(src.lastError, 300) : null;
    return {
      enabled: src.enabled === true,
      auto: src.auto !== false,
      baseUrl,
      lastRevision: Math.max(0, Math.floor(Number(src.lastRevision) || 0)),
      lastSyncAt: remoteIsoOrNull(src.lastSyncAt),
      lastError,
      initialPushDone: src.initialPushDone === true
    };
  }

  GLOBAL.__cfTodoShared = Object.freeze({
    TODO_STATUSES,
    TODO_STATUS_LABELS,
    TODO_PRIORITIES,
    TODO_PRIORITY_LABELS,
    TODO_KINDS,
    TODO_SOURCES,
    DEFAULT_TODO_VIEW,
    todoStr,
    todoOneOf,
    todoIsoOrNull,
    makeTaskId,
    hashString,
    stableTaskId,
    taskIdentityKeys,
    isLegacyAggregateTask,
    makeChecklistId,
    normalizeStatus,
    normalizePriority,
    normalizeKind,
    normalizeSource,
    normalizeOrderRef,
    normalizeCallRef,
    normalizeChecklist,
    normalizeView,
    normalizeTask,
    COMPLETED_TASK_TTL_MS,
    isCompletedTask,
    completedAtMs,
    pruneCompletedTasks,
    normalizeTodoState,
    canTransition,
    transitionStatus,
    fuzzyNorm,
    fuzzyScore,
    fuzzySearch,
    filterTasks,
    groupTasksByStatus,
    sortTasks,
    PLAN_RE,
    findPlanLines,
    scanPlanSources,
    hashString,
    TODAY_HEADER_RE,
    TODAY_END_RE,
    TODAY_SOURCE,
    localDayKey,
    todayEntryText,
    findTodayPlanEntries,
    makeTodayPlanTask,
    serviceCenterKey,
    PLAN_ENTRY_SOURCE,
    PLAN_HREF,
    hashString,
    field,
    nestedName,
    formatDate,
    isEnrollmentAlreadyHandled,
    makeEnrollmentTask,
    updatedStamp,
    makeEnrollmentTasks,
    isLegacyPlanTask,
    PLAN_WINDOW_DAYS,
    isEnrollmentInPlanWindow,
    OVERDUE_SOURCE,
    OVERDUE_LIMIT,
    ORDER_MAX_AGE_MS,
    readDays,
    parseOrderCreatedAt,
    isRecentOrder,
    rowDays,
    findOverdueRows,
    makeOverdueTask,
    STALE_OVERDUE_NOTES_RE,
    STALE_OVERDUE_TITLE_RE,
    isStaleZeroOverdueTask,
    REMOTE_DEFAULT_SETTINGS,
    REMOTE_STATUSES,
    REMOTE_PRIORITIES,
    REMOTE_KINDS,
    REMOTE_SOURCES,
    remoteStr,
    remoteOneOf,
    remoteIsoOrNull,
    remoteTime,
    remoteTaskId,
    stableRemoteTaskId,
    remoteChecklist,
    remoteOrderRef,
    buildRemoteTask,
    applyRemoteTask,
    sameRemotePayload,
    mergeRemoteTasks,
    normalizeRemoteSettings
  });
})();
