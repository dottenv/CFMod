// Исполнение цикла удержания вкладок поставщиков.
//
// Здесь собрано всё, что раньше было размазано по background/suppliers.js:
//   • один проход за раз (будильник, настройки и старт воркера совпадают);
//   • предохранитель от повторного открытия сайта, вкладка которого не совпала
//     с целью (редирект на чужой домен, антибот, заглушка провайдера);
//   • уборка осиротевших вкладок группы поставщиков;
//   • группировка с переиспользованием существующей группы.
//
// Модуль не знает про chrome.*: tabs/tabGroups/storage передаются объектом,
// поэтому цикл проверяется поведенческим тестом с подменой Chrome API.

import {
  SUPPLIER_GROUP_COLOR,
  SUPPLIER_GROUP_TITLE,
  REOPEN_GUARD_MINUTES,
  groupPlan,
  orphanTabIds,
  planTabActions,
  siteKey
} from "./supplier-tabs.js";

/** Ключ в chrome.storage.local: когда какой сайт пытались открыть. */
export const KEEPALIVE_ATTEMPTS_KEY = "cfKeepaliveAttempts";

/** Запись о попытке живёт 6 часов: старые метки не нужны и копят мусор. */
const ATTEMPT_TTL_MS = 6 * 60 * 60 * 1000;

function safeCall(fn, ...args) {
  try {
    return Promise.resolve(fn(...args));
  } catch (_) {
    return Promise.resolve(undefined);
  }
}

/**
 * Создаёт исполнитель цикла.
 * @param {object} deps
 * @param {object} deps.tabs           chrome.tabs (query/create/remove/update/reload/group)
 * @param {object|null} deps.tabGroups chrome.tabGroups (query/update) либо null
 * @param {object|null} deps.storage   chrome.storage.local либо null
 * @param {() => number} [deps.now]    часы; по умолчанию Date.now() (подменяются в тестах)
 * @param {number} [deps.guardMinutes] окно предохранителя, минуты
 */
export function createKeepAliveRunner({
  tabs,
  tabGroups = null,
  storage = null,
  now = () => Date.now(),
  guardMinutes = REOPEN_GUARD_MINUTES
} = {}) {
  const guardMs = Math.max(1, Number(guardMinutes) || REOPEN_GUARD_MINUTES) * 60_000;
  let running = null;
  let attempts = null;

  async function readAttempts() {
    if (attempts) return attempts;
    attempts = {};
    try {
      const stored = storage ? await safeCall(() => storage.get({ [KEEPALIVE_ATTEMPTS_KEY]: {} })) : null;
      const saved = stored && stored[KEEPALIVE_ATTEMPTS_KEY];
      const at = now();
      if (saved && typeof saved === "object") {
        for (const [key, value] of Object.entries(saved)) {
          const ts = Number(value);
          if (key && Number.isFinite(ts) && ts > 0 && at - ts < ATTEMPT_TTL_MS) attempts[key] = ts;
        }
      }
    } catch (_) {
      // Без сохранённого состояния предохранитель работает по памяти воркера.
    }
    return attempts;
  }

  async function saveAttempts() {
    if (!storage || !attempts) return;
    try {
      await storage.set({ [KEEPALIVE_ATTEMPTS_KEY]: { ...attempts } });
    } catch (_) {
      // storage недоступен — метки останутся в памяти до засыпания воркера.
    }
  }

  /** Группы поставщиков: id и окно — по ним выбирается окно для новых вкладок. */
  async function supplierGroups() {
    if (!tabGroups || typeof tabGroups.query !== "function") return [];
    try {
      const groups = await tabGroups.query({});
      return (Array.isArray(groups) ? groups : [])
        .filter(
          (group) =>
            group &&
            group.title === SUPPLIER_GROUP_TITLE &&
            Number.isInteger(group.id) &&
            Number.isInteger(group.windowId)
        )
        .map((group) => ({ id: group.id, windowId: group.windowId }));
    } catch (_) {
      return [];
    }
  }

  /** id групп с заголовком поставщиков: только они считаются «нашими». */
  async function supplierGroupIds() {
    return (await supplierGroups()).map((group) => group.id);
  }

  /** Окно, где уже живёт группа поставщиков: туда и открываем новые вкладки. */
  function groupWindowId(groups, openTabs = []) {
    const ranked = groups
      .map((group) => ({
        windowId: group.windowId,
        count: openTabs.filter((tab) => tab && Number(tab.groupId) === group.id).length
      }))
      .sort((a, b) => b.count - a.count || a.windowId - b.windowId);
    return ranked.length ? ranked[0].windowId : null;
  }

  /**
   * Склеивает дубли групп в одном окне: раньше, если вкладка оказывалась вне
   * группы (активная, только что открытая), Chrome создавал ещё одну группу,
   * и их становилось всё больше. Пустая группа после переноса удаляется самим
   * Chrome.
   */
  async function mergeSupplierGroups(groups, openTabs = []) {
    if (!groups.length || typeof tabs.group !== "function") return 0;
    const byWindow = new Map();
    for (const group of groups) {
      if (!byWindow.has(group.windowId)) byWindow.set(group.windowId, []);
      byWindow.get(group.windowId).push(group);
    }
    let moved = 0;
    for (const list of byWindow.values()) {
      if (list.length < 2) continue;
      const ranked = list
        .map((group) => ({
          id: group.id,
          count: openTabs.filter((tab) => tab && Number(tab.groupId) === group.id).length
        }))
        .sort((a, b) => b.count - a.count || a.id - b.id);
      const keepId = ranked[0].id;
      const extraIds = new Set(ranked.slice(1).map((group) => group.id));
      const tabIds = openTabs
        .filter((tab) => tab && tab.id != null && extraIds.has(Number(tab.groupId)))
        .map((tab) => tab.id);
      if (!tabIds.length) continue;
      try {
        await tabs.group({ tabIds, groupId: keepId });
        moved += tabIds.length;
      } catch (_) {
        // Не смогли склеить — следующая группировка попробует ещё раз.
      }
    }
    return moved;
  }

  async function groupTabs(entries, groups = []) {
    if (typeof tabs.group !== "function") return 0;
    let grouped = 0;
    for (const { windowId, tabIds, groupId } of groupPlan(entries)) {
      // Группа из плана могла исчезнуть после склейки дублей: тогда берём
      // любую группу поставщиков в этом окне, а не создаём новую.
      const known = groupId != null && groups.some((group) => group.id === groupId);
      const reuse = known
        ? groupId
        : groups.find((group) => group.windowId === windowId)?.id ?? null;
      try {
        const target =
          reuse != null
            ? await tabs.group({ tabIds, groupId: reuse })
            : await tabs.group({ tabIds, createProperties: { windowId } });
        if (target != null && tabGroups && typeof tabGroups.update === "function") {
          await tabGroups.update(target, {
            collapsed: true,
            title: SUPPLIER_GROUP_TITLE,
            color: SUPPLIER_GROUP_COLOR
          });
        }
        grouped += tabIds.length;
      } catch (_) {
        // Группировка необязательна: вкладки продолжают держать сессии.
      }
    }
    return grouped;
  }

  /** Один проход. Параллельные вызовы не запускают второй проход. */
  async function cycle({ targets } = {}) {
    const list = Array.isArray(targets) ? targets : [];
    const at = now();
    const memory = await readAttempts();
    const openTabs = await safeCall(() => tabs.query({})).then((value) => (Array.isArray(value) ? value : []));
    const plan = planTabActions(openTabs, list, { attempts: memory, now: at, guardMs });

    // Дубли закрываем до открытия новых, иначе счётчик «открыто» врёт.
    let closed = 0;
    for (const id of plan.close) {
      const done = await safeCall(() => tabs.remove(id)).then(() => true, () => false);
      if (done) closed += 1;
    }
    for (const id of plan.unpin) await safeCall(() => tabs.update(id, { pinned: false }));

    // Осиротевшие вкладки: группа поставщиков есть, а сайта больше нет в целях.
    const groupIds = await supplierGroupIds();
    for (const id of orphanTabIds(openTabs, list, groupIds)) {
      const done = await safeCall(() => tabs.remove(id)).then(() => true, () => false);
      if (done) closed += 1;
    }

    // Сайты, у которых вкладка нашлась, больше не считаются «проблемными».
    for (const key of plan.matched) delete memory[key];

    const managed = plan.group
      .map((id) => openTabs.find((tab) => tab && tab.id === id))
      .filter(Boolean)
      .map((tab) => ({ id: tab.id, windowId: tab.windowId, groupId: tab.groupId }));

    // Метку попытки ставим ДО await create: параллельный проход увидит её,
    // даже если этот вызов ещё не завершился.
    // Склеиваем дубли групп до открытия вкладок: новая вкладка должна попасть
    // в единственную группу поставщиков, а не создать рядом вторую.
    const beforeMerge = await supplierGroups();
    await mergeSupplierGroups(beforeMerge, openTabs);
    const groups = await supplierGroups();
    // Открываем в окне, где уже живёт группа поставщиков: иначе Chrome создаёт
    // вторую группу в текущем окне, и там оказывается одна только что
    // открытая вкладка (например, Moba).
    const preferredWindowId = groupWindowId(groups, openTabs);

    const opened = [];
    for (const target of plan.open) {
      const key = siteKey(target.origin);
      if (key) memory[key] = at;
      const tab = await safeCall(() =>
        tabs.create(
          preferredWindowId != null
            ? { url: target.origin, active: false, windowId: preferredWindowId }
            : { url: target.origin, active: false }
        )
      );
      if (tab && tab.id != null) {
        opened.push({ id: tab.id, windowId: tab.windowId, groupId: tab.groupId });
      }
    }

    for (const id of plan.reload) await safeCall(() => tabs.reload(id));

    const grouped = await groupTabs([...managed, ...opened], groups);
    await saveAttempts();

    return {
      opened: opened.length,
      closed,
      grouped,
      reloaded: plan.reload.length,
      guarded: plan.guarded.length,
      present: plan.matched.length
    };
  }

  function run(options = {}) {
    if (!running) {
      running = cycle(options).finally(() => {
        running = null;
      });
    }
    return running;
  }

  return { run, cycle, guardMs };
}
