/*
 * Логика заказов: комментарии, перемещения, автоматика статусов,
 * watch статусов, индекс заказов, синхронизация задач через историю.
 */

import { LOCAL_CONFIG_PATH, readLocalConfig } from "../shared/local-config.js";
import { createTtlCache } from "../shared/ttl-cache.js";
import {
  ORDER_WATCH_KEY,
  ORDER_WATCH_LOOKBACK_MS,
  TRANSFER_ARRIVED_TO_SC_ID,
  TRANSFER_TO_SC_ID,
  TRANSFER_KIND_ARRIVED,
  TRANSFER_KIND_TO_SC,
  buildWatchEntry,
  closingTransitionStarted,
  isPromptDue,
  isRecentStatusChange,
  missingTransferKinds,
  needsOutsourcerPrompt,
  normalizeWatchMap,
  statusIdOf,
  toIso
} from "../shared/order-automation.js";
import {
  buildCallParams,
  validateCallParams,
  buildCallEndParams,
  extractCallSessionId
} from "../shared/todo/call.js";
import {
  TASK_MARKER_START as TASK_MARKER_START_V1,
  makeTaskRecord,
  encodeTaskMarker,
  decodeTaskMarkers,
  stripTaskMarkers,
  mergeTaskRecords
} from "../shared/todo/sync-marker.js";
import {
  MAX_TOP,
  odata,
  odataAll,
  odataQuery,
  odataString,
  findServiceCenter
} from "./crmfix-api.js";
import { getContext } from "./session.js";
import { findCrmfixTab } from "./settings.js";
import { readTodoState } from "./todo.js";
import { remoteRequest } from "./remote.js";

// ---------- комментарии к заказам (страница «Заказы») ----------

// Нормализуем номер заказа из таблицы и из OData к одному виду:
// в разметке цифры могут быть обёрнуты в span, а дефис — необычным символом.
function normOrderNumber(value) {
  return String(value || "")
    .replace(/[\s\u00a0\u200b]/g, "")
    .replace(/[\u2010-\u2015\u2212]/g, "-");
}

function formatCommentDate(value) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function commentAuthor(row) {
  const value = row && (row.User || row.UserName || row.Author || row.AuthorName);
  if (value && typeof value === "object") {
    return String(value.Name || value.FullName || value.Email || "").trim();
  }
  return String(value || "").trim();
}

function titleOfEntries(entries) {
  return entries
    .map((e) => {
      const meta = [e.author, e.date].filter(Boolean).join(" · ");
      const prefix = e.source && e.source !== "Комментарий" ? `[${e.source}] ` : "";
      return `${prefix}${meta ? `${meta}: ` : ""}${e.text}`;
    })
    .join("\n");
}

let commentsCache = null;

// ---------- перемещения устройств (аутсорс / возврат в СЦ) ----------

// Кастомные отметки — их нет в справочнике аутсорсеров. Идентификаторы
// приходят из общего модуля автоматики, чтобы правила и записи совпадали.
const TRANSFER_TO_SC_NAME = "Отправлен в СЦ";
const TRANSFER_ARRIVED_TO_SC_NAME = "Прибыл в СЦ";
const TRANSFER_CUSTOM_OPTIONS = [
  { id: TRANSFER_TO_SC_ID, name: TRANSFER_TO_SC_NAME },
  { id: TRANSFER_ARRIVED_TO_SC_ID, name: TRANSFER_ARRIVED_TO_SC_NAME }
];
const TRANSFER_HISTORY_KEY = "transferHistoryMap";
const TRANSFER_MARKER_START = "[crmfix-transfer:v1]";
const TRANSFER_MARKER_END = "[/crmfix-transfer:v1]";

// Скрытые маркеры задач идут тем же каналом, что перемещения, но со своим
// префиксом. Реализация (hashString / encodeTaskMarker / decodeTaskMarkers /
// stripTaskMarkers / makeTaskRecord / mergeTaskRecords) — чистый модуль
// shared/todo/sync-marker.js; здесь лишь локальные имена тегов.
const TASK_MARKER_START = TASK_MARKER_START_V1;
const TASK_SYNC_MAX_ORDERS = 100;
const TASK_SYNC_MAX_RECORDS = 500;

/**
 * Перемещения хранятся локально, но должны быть видны со всех ПК одного СЦ.
 * Единственный доступный серверный канал — история заказа, поэтому запись
 * дублируется туда служебным маркером и разбирается обратно при чтении.
 */
function encodeTransferMarker(entry) {
  const payload = {
    id: String(entry.id || ""),
    toId: String(entry.toId || ""),
    toName: String(entry.toName || ""),
    at: entry.at || "",
    note: String(entry.note || ""),
    serviceCenterId: entry.serviceCenterId ? String(entry.serviceCenterId) : null
  };
  return `${TRANSFER_MARKER_START}${JSON.stringify(payload)}${TRANSFER_MARKER_END}`;
}

/** Разбирает маркеры из текста комментария; обычные комментарии игнорируются. */
function decodeTransferMarkers(text) {
  const result = [];
  const src = String(text || "");
  let cursor = 0;
  while (cursor < src.length) {
    const from = src.indexOf(TRANSFER_MARKER_START, cursor);
    if (from < 0) break;
    const to = src.indexOf(TRANSFER_MARKER_END, from + TRANSFER_MARKER_START.length);
    if (to < 0) break;
    cursor = to + TRANSFER_MARKER_END.length;
    try {
      const data = JSON.parse(src.slice(from + TRANSFER_MARKER_START.length, to).trim());
      if (!data || !data.id) continue;
      result.push({
        id: String(data.id),
        toId: String(data.toId || ""),
        toName: String(data.toName || ""),
        at: data.at || "",
        note: String(data.note || "").slice(0, 500),
        serviceCenterId: data.serviceCenterId ? String(data.serviceCenterId) : null
      });
    } catch (_) {
      /* повреждённый маркер пропускаем */
    }
  }
  return result;
}

/** Убирает служебные маркеры из обычного текста комментария. */
function stripTransferMarkers(text) {
  const start = TRANSFER_MARKER_START;
  const end = TRANSFER_MARKER_END;
  let out = String(text || "");
  for (;;) {
    const from = out.indexOf(start);
    if (from < 0) break;
    const to = out.indexOf(end, from + start.length);
    if (to < 0) break;
    out = out.slice(0, from) + out.slice(to + end.length);
  }
  return out.trim();
}

/** Объединяет локальные и серверные записи по id, сортируя по дате. */
function mergeTransfers(...lists) {
  const byId = new Map();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (!entry || !entry.id) continue;
      const key = String(entry.id);
      const prev = byId.get(key) || {};
      byId.set(key, { ...prev, ...entry });
    }
  }
  return [...byId.values()].sort((a, b) => String(a.at || "").localeCompare(String(b.at || "")));
}

/** Записи других СЦ скрываем; старые записи без СЦ (legacy) оставляем. */
function filterTransfersForCurrentSc(list, serviceCenterId) {
  if (!serviceCenterId) return list;
  return (list || []).filter(
    (entry) => !entry.serviceCenterId || String(entry.serviceCenterId) === String(serviceCenterId)
  );
}

let cachedOrganizationId = null;
let cachedOrgForServiceCenter = null;

/**
 * Основная история перемещений лежит в chrome.storage.local:
 *   transferHistoryMap[orderId] = [{ id, toId, toName, at, note, serviceCenterId }]
 * Серверные копии из orderlogs объединяются с ней по id. Старые записи
 * без serviceCenterId остаются совместимыми.
 */
async function getTransferHistoryMap() {
  try {
    const stored = await chrome.storage.local.get({ [TRANSFER_HISTORY_KEY]: {} });
    const map = stored[TRANSFER_HISTORY_KEY];
    return map && typeof map === "object" && !Array.isArray(map) ? map : {};
  } catch (_) {
    return {};
  }
}

/** OrganizationId текущего СЦ — нужен, чтобы не тащить аутсорсеров чужих организаций. */
async function getOrganizationId(token, serviceCenterId) {
  if (cachedOrganizationId && cachedOrgForServiceCenter === serviceCenterId) {
    return cachedOrganizationId;
  }
  if (!serviceCenterId) return null;
  try {
    const sc = await odata(token, `/odata/servicecenters/${encodeURIComponent(serviceCenterId)}?$select=OrganizationId`);
    cachedOrganizationId = (sc && sc.OrganizationId) || null;
  } catch (_) {
    cachedOrganizationId = null;
  }
  cachedOrgForServiceCenter = serviceCenterId;
  return cachedOrganizationId;
}

/**
 * Записи план-графика: точный источник страницы https://crmfix.ru/schedule —
 * GET /odata/enrollments?$filter=DateBegin ge … and DateBegin le … and
 *     ServiceCenterId eq <guid>&$expand=Color,Model,Service,Target,User(...)
 * Никаких локальных догадок и данных из DOM.
 */
async function fetchPlanEnrollments(token, serviceCenterId, daysBack = 7, daysAhead = 60) {
  if (!token) throw new Error("Нет токена CrmFix. Откройте CrmFix и обновите страницу.");
  if (!serviceCenterId) throw new Error("Сервисный центр не определён — обновите страницу CrmFix.");
  const now = Date.now();
  const from = new Date(now - Number(daysBack || 7) * 86400000).toISOString();
  const till = new Date(now + Number(daysAhead || 60) * 86400000).toISOString();
  const filter = `DateBegin ge ${from} and DateBegin le ${till} and ServiceCenterId eq ${serviceCenterId}`;
  const path = `/odata/enrollments?$filter=${encodeURIComponent(filter)}`
    + "&$expand=Color,Model,Service,Target,User($expand=ServiceCenterStaffs)&$orderby=DateBegin asc";
  const data = await odata(token, path);
  return Array.isArray(data && data.value) ? data.value : [];
}

/** Активная («основная») телефонная трубка СЦ — оттуда же, откуда CRM берёт список. */
let cachedEmployeeBySc = new Map();
async function getActiveEmployeeId(token, serviceCenterId) {
  if (!serviceCenterId) return null;
  const cached = cachedEmployeeBySc.get(serviceCenterId);
  if (cached && Date.now() - cached.at < 5 * 60 * 1000) return cached.id;
  try {
    const list = await odata(
      token,
      `/api/employee-phones-online/by-service-center?serviceCenterId=${encodeURIComponent(serviceCenterId)}`
    );
    const active = (Array.isArray(list) ? list : []).find(
      (item) => item && item.employeeId && String(item.sipStatus || "").toLowerCase() === "online"
    ) || (Array.isArray(list) ? list[0] : null);
    const id = active && active.employeeId ? String(active.employeeId) : null;
    if (id) cachedEmployeeBySc.set(serviceCenterId, { id, at: Date.now() });
    return id;
  } catch (_) {
    return null;
  }
}

/** Телефон СЦ (visiblePhone) — оттуда же, откуда берёт его CRM в Rfr. */
let cachedScPhoneBySc = new Map();
async function getServiceCenterPhone(token, serviceCenterId) {
  if (!serviceCenterId) return null;
  const cached = cachedScPhoneBySc.get(serviceCenterId);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.phone;
  try {
    const sc = await odata(
      token,
      `/odata/servicecenters/${encodeURIComponent(serviceCenterId)}?$expand=Phones($filter=Deleted eq false)`
    );
    const phone = sc && Array.isArray(sc.Phones) && sc.Phones[0] && sc.Phones[0].Phone
      ? String(sc.Phones[0].Phone)
      : null;
    if (phone) cachedScPhoneBySc.set(serviceCenterId, { phone, at: Date.now() });
    return phone;
  } catch (_) {
    return null;
  }
}

/**
 * Реальный исходящий звонок через софтфон CrmFix.
 * Точный контракт компонента D3e из CRM:
 *   GET /api/orders/call/begin?entityId=…&entityType=Enrollment
 *       &visiblePhone=<телефон СЦ>&customerPhone=<номер из OData>&employeeId=<оператор>
 * Ответ: { Result: { Data: { call_session_id } } }.
 * CRM сам открывает окно звонка через Aj.watch — дублировать UI не надо.
 */
async function crmStartCall({ entityId, entityType, phone, employeeId }) {
  const { token, serviceCenterId } = await getContext();
  if (!token) throw new Error("Нет токена CrmFix. Откройте CrmFix и обновите страницу.");
  const operator = employeeId
    ? String(employeeId)
    : await getActiveEmployeeId(token, serviceCenterId);
  if (!operator) throw new Error("Нет активной трубки. Включите софтфон в разделе «Звонки» CrmFix.");
  const visiblePhone = await getServiceCenterPhone(token, serviceCenterId);
  if (!visiblePhone) throw new Error("У сервисного центра нет телефона для звонка — проверьте настройки CrmFix.");
  if (!phone) throw new Error("У записи нет номера клиента для звонка.");

  const params = buildCallParams({ entityId, entityType, visiblePhone, customerPhone: phone, employeeId: operator });
  const invalid = validateCallParams(params);
  if (invalid) throw new Error(invalid);
  const data = await odata(token, `/api/orders/call/begin?${params.toString()}`);
  const sessionId = extractCallSessionId(data);
  return {
    ok: true,
    sessionId,
    employeeId: operator,
    visiblePhone
  };
}

/** Завершить звонок через софтфон CrmFix — тот же вызов, что gye.endConversation(). */
async function crmEndCall(sessionId) {
  if (!sessionId) return { ok: false, error: "Нет идентификатора звонка." };
  const { token } = await getContext();
  if (!token) throw new Error("Нет токена CrmFix. Откройте CrmFix и обновите страницу.");
  await odata(token, `/api/orders/call/finish?${buildCallEndParams(sessionId).toString()}`);
  return { ok: true };
}

/** Добавить одну запись о перемещении и сразу обновить карточку заказа. */
async function addTransfer({ orderId, toId, toName, note }) {
  const id = String(orderId || "");
  const targetId = String(toId || "");
  if (!id) throw new Error("Не указан заказ");
  if (!targetId) throw new Error("Не выбрано место перемещения");

  let token = null;
  let serviceCenterId = null;
  try {
    const ctx = await getContext();
    token = ctx.token;
    if (ctx.serviceCenterId) {
      serviceCenterId = await findServiceCenter(ctx.token, ctx.serviceCenterId);
    }
  } catch (_) {
    /* нет связи — сохраняем локально, серверную копию запишем при следующем добавлении */
  }

  const map = await getTransferHistoryMap();
  const list = Array.isArray(map[id]) ? [...map[id]] : [];
  let name = String(toName || "").trim();
  const custom = TRANSFER_CUSTOM_OPTIONS.find((o) => o.id === targetId);
  if (custom) {
    // Название кастомных отметок фиксируем на стороне расширения —
    // чтобы в историю не попало значение из <select> со старой версии.
    name = custom.name;
  } else if (!name) {
    name = targetId;
  }

  const entry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    toId: targetId,
    toName: name,
    at: new Date().toISOString(),
    note: String(note || "").trim().slice(0, 500),
    serviceCenterId: serviceCenterId || null
  };
  list.push(entry);
  map[id] = list;
  await chrome.storage.local.set({ [TRANSFER_HISTORY_KEY]: map });

  // Дублируем в историю заказа: так перемещение увидят другие ПК того же СЦ.
  // Ошибка синхронизации не отменяет уже сохранённую локальную запись.
  if (token) {
    try {
      await odata(token, `/api/orders/${encodeURIComponent(id)}/comment`, {
        method: "POST",
        body: { text: encodeTransferMarker(entry) }
      });
    } catch (err) {
      console.warn(
        "[crmfix] не удалось синхронизировать перемещение:",
        err && err.message ? err.message : err
      );
    }
  }

  // Карта заказов кэшируется — сбрасываем, чтобы badge обновился сразу.
  commentsCache = null;
  return { ok: true, entry, history: list };
}

/** История перемещений: локальные записи + маркеры из истории заказа. */
async function getTransferHistory(orderId) {
  const id = String(orderId || "");
  if (!id) return { ok: true, history: [] };

  const map = await getTransferHistoryMap();
  const local = Array.isArray(map[id]) ? map[id] : [];
  let token = null;
  let serviceCenterId = null;
  let remote = [];
  try {
    const ctx = await getContext();
    token = ctx.token;
    if (ctx.serviceCenterId) {
      serviceCenterId = await findServiceCenter(ctx.token, ctx.serviceCenterId);
    }
    remote = await fetchOrderTransfersFromLogs(token, id);
  } catch (_) {
    /* без сети показываем локальную историю */
  }

  const merged = filterTransfersForCurrentSc(mergeTransfers(local, remote), serviceCenterId);
  if (
    merged.length !== local.length ||
    merged.some((entry, i) => JSON.stringify(entry) !== JSON.stringify(local[i]))
  ) {
    try {
      map[id] = merged;
      await chrome.storage.local.set({ [TRANSFER_HISTORY_KEY]: map });
    } catch (_) {
      /* сохранение кэша необязательно */
    }
  }
  return { ok: true, history: merged };
}

// ---------- автоматика «статус заказа → перемещения» ----------

const ORDER_WATCH_MAX_ORDERS = 500;
// Индекс поиска не должен быть «окном»: старые заказы тоже должны находиться
// по номеру. Сервер принимает не более 5000 записей за раз.
const ORDERS_INDEX_MAX = 5000;
const ORDERS_INDEX_DICT_TTL_MS = 30 * 60 * 1000;
let ordersIndexDictionaryCache = null;

// Общий кэш выборки заказов СЦ: будильники watch (2 мин) и индекса (5 мин)
// ходят в CrmFix независимо, а ручная проверка может совпасть с ними.
const ORDERS_FETCH_TTL_MS = 60 * 1000;
const ordersFetchCache = createTtlCache({ ttlMs: ORDERS_FETCH_TTL_MS });

/** Сбросить кэш выборки (после ручной сверки или смены СЦ). */
export function clearOrdersFetchCache() {
  ordersFetchCache.clear();
}

const WATCH_ORDER_SELECT = "Id,Number,OrderStatusId,StatusChangedDatetime,ModelId,CustomModelName";
const INDEX_ORDER_SELECT =
  "Id,Number,OrderStatusId,ModelId,CustomModelName,StatusChangedDatetime";

/**
 * Заказы текущего СЦ страницами по 100 (лимит OData).
 *
 * recentOnly=true  — окно автоматики статусов (2–3 месяца): старые заказы не трогаем.
 * recentOnly=false — индекс для поиска в планере: фильтр по дате ЗАПРЕЩЁН,
 *   иначе из поиска исчезают заказы, у которых статус давно не менялся.
 */
async function fetchOrdersForAutomation(
  token,
  serviceCenterId,
  select,
  max = ORDER_WATCH_MAX_ORDERS,
  { recentOnly = true } = {}
) {
  // Ключ включает СЦ и параметры выборки: один и тот же воркер обслуживает
  // несколько СЦ одной учётной записи.
  const cacheKey = `${serviceCenterId}|${select}|${max}|${recentOnly ? 1 : 0}`;
  const cached = ordersFetchCache.get(cacheKey);
  if (cached) return cached.slice();

  let filter = `Deleted eq false and ServiceCenterId eq ${serviceCenterId}`;
  if (recentOnly) {
    const since = new Date(Date.now() - ORDER_WATCH_LOOKBACK_MS).toISOString();
    filter += ` and StatusChangedDatetime ge ${since}`;
  }
  const all = [];
  for (let skip = 0; skip < max; skip += MAX_TOP) {
    const data = await odata(
      token,
      `/odata/orders${odataQuery({
        select,
        filter,
        // Свежие заказы первыми: при лимите на выборку в индекс попадают
        // наиболее актуальные, а не первые по первичному ключу.
        orderby: "StatusChangedDatetime desc",
        top: MAX_TOP,
        skip
      })}`
    );
    const value = Array.isArray(data && data.value) ? data.value : [];
    all.push(...value);
    if (value.length < MAX_TOP) break;
  }
  const result = all.slice(0, max);
  ordersFetchCache.set(cacheKey, result);
  return result.slice();
}

/** Показать запрос аутсорсера в активной CRM-вкладке; без SPA-вкладки — тихо. */
async function promptOutsourcerForOrder(orderId, orderNum) {
  const message = {
    type: "CF_OUTSOURCER_PROMPT",
    orderId: String(orderId || ""),
    orderNum: String(orderNum || "")
  };
  try {
    const tab = await findCrmfixTab();
    if (!tab || tab.id == null) return false;
    await chrome.tabs.sendMessage(tab.id, message);
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Раз в 2 минуты сверяем статусы заказов с картой orderStatusWatch.
 * Все ошибки одного заказа гасятся: автоматика не должна ломать другие задачи.
 */
async function watchOrderStatuses() {
  const ctx = await getContext();
  if (!ctx || !ctx.token) return { ok: false, skipped: true, reason: "no-context" };

  let serviceCenterId = null;
  try {
    serviceCenterId = await findServiceCenter(ctx.token, ctx.serviceCenterId);
  } catch (_) {
    return { ok: false, skipped: true, reason: "no-service-center" };
  }
  if (!serviceCenterId) return { ok: false, skipped: true, reason: "no-service-center" };

  const rows = await fetchOrdersForAutomation(ctx.token, serviceCenterId, WATCH_ORDER_SELECT);
  const stored = await chrome.storage.local.get({ [ORDER_WATCH_KEY]: {}, outsourcerMap: {} });
  const watchMap = normalizeWatchMap(stored[ORDER_WATCH_KEY]);
  const outsourcerMap = stored.outsourcerMap && typeof stored.outsourcerMap === "object"
    ? stored.outsourcerMap
    : {};
  const historyMap = await getTransferHistoryMap();
  let transfers = 0;
  let prompts = 0;

  for (const row of rows) {
    const orderId = row && row.Id != null ? String(row.Id) : "";
    if (!orderId) continue;
    // Двойная защита: OData уже фильтрует по дате, но битая/старая строка
    // из ответа или кэша не должна запускать перемещения.
    if (!isRecentStatusChange(row)) continue;
    try {
      const statusId = statusIdOf(row);
      const previous = watchMap[orderId] || null;
      // promptAt сохраняем: иначе модалка показывалась бы каждый alarm.
      const next = { ...(previous || {}), ...buildWatchEntry(row), statusId };

      if (closingTransitionStarted(previous && previous.statusId, statusId)) {
        // После каждой записи перечитываем локальную историю: два alarm подряд
        // или два разных СЦ не должны продублировать одну и ту же отметку.
        const hasSent = (list) => missingTransferKinds(list).includes(TRANSFER_KIND_TO_SC);
        const hasArrived = (list) => missingTransferKinds(list).includes(TRANSFER_KIND_ARRIVED);
        let history = Array.isArray(historyMap[orderId]) ? historyMap[orderId] : [];

        if (hasSent(history)) {
          await addTransfer({
            orderId,
            toId: TRANSFER_TO_SC_ID,
            toName: TRANSFER_TO_SC_NAME,
            note: "Автоматически: статус «Закрыт»"
          });
          transfers += 1;
          const fresh = await getTransferHistoryMap();
          history = Array.isArray(fresh[orderId]) ? fresh[orderId] : history;
          historyMap[orderId] = history;
        }
        if (hasArrived(history)) {
          await addTransfer({
            orderId,
            toId: TRANSFER_ARRIVED_TO_SC_ID,
            toName: TRANSFER_ARRIVED_TO_SC_NAME,
            note: "Автоматически: статус «Закрыт»"
          });
          transfers += 1;
          const fresh = await getTransferHistoryMap();
          historyMap[orderId] = Array.isArray(fresh[orderId]) ? fresh[orderId] : history;
        }
      }

      const local = Array.isArray(historyMap[orderId]) ? historyMap[orderId] : [];
      const chosenOutsourcer = String(outsourcerMap[orderId] || "");
      if (
        // Выбор уже сделан — повторно не спрашиваем, даже если локальная
        // история перемещений очистилась или ещё не синхронизировалась.
        !chosenOutsourcer &&
        needsOutsourcerPrompt(statusId, local, null) &&
        isPromptDue(next.promptAt) &&
        await promptOutsourcerForOrder(orderId, row.Number)
      ) {
        next.promptAt = new Date().toISOString();
        prompts += 1;
      }
      watchMap[orderId] = next;
    } catch (_) {
      /* один заказ не должен остановить обход остальных */
    }
  }

  try {
    await chrome.storage.local.set({ [ORDER_WATCH_KEY]: watchMap });
  } catch (_) {
    /* storage недоступен — повторим на следующем alarm */
  }
  return { ok: true, orders: rows.length, transfers, prompts };
}

/** Справочники моделей и статусов для индекса: кэш живёт в памяти воркера. */
async function loadOrdersIndexDictionaries(token) {
  const cached = ordersIndexDictionaryCache;
  if (cached && Date.now() - cached.at < ORDERS_INDEX_DICT_TTL_MS) return cached;

  const [models, statuses] = await Promise.all([
    odataAll(token, "/odata/models", { select: "Id,Name" }),
    odataAll(token, "/odata/orderStatuses", { select: "Id,Name,TypeId,Deleted" })
  ]);
  const modelNames = new Map();
  const statusNames = new Map();
  for (const row of models || []) {
    if (row && row.Id) modelNames.set(String(row.Id), String(row.Name || ""));
  }
  for (const row of statuses || []) {
    if (row && row.Id) statusNames.set(String(row.Id), String(row.Name || ""));
  }
  ordersIndexDictionaryCache = { at: Date.now(), modelNames, statusNames };
  return ordersIndexDictionaryCache;
}

/**
 * Индекс заказов для веб-планера. Наружу уходят только id, номер, модель,
 * статус и дата смены статуса — без токенов, комментариев, телефонов и ФИО.
 */
async function pushOrdersIndex() {
  const config = await readLocalConfig({
    fetchImpl: fetch,
    configUrl: chrome.runtime.getURL(LOCAL_CONFIG_PATH)
  });
  if (!config.apiPublicUrl) return { ok: true, skipped: true, reason: "not-configured" };

  const ctx = await getContext();
  if (!ctx || !ctx.token) return { ok: false, skipped: true, reason: "no-context" };
  const serviceCenterId = await findServiceCenter(ctx.token, ctx.serviceCenterId);
  if (!serviceCenterId) return { ok: false, skipped: true, reason: "no-service-center" };

  // Без окна автоматики: поиск обязан видеть все заказы СЦ, включая старые.
  const rows = await fetchOrdersForAutomation(
    ctx.token,
    serviceCenterId,
    INDEX_ORDER_SELECT,
    ORDERS_INDEX_MAX,
    { recentOnly: false }
  );
  const dictionaries = await loadOrdersIndexDictionaries(ctx.token);
  const orders = rows.slice(0, ORDERS_INDEX_MAX).map((row) => {
    const modelId = row && row.ModelId != null ? String(row.ModelId) : "";
    const statusId = statusIdOf(row);
    return {
      id: row && row.Id != null ? String(row.Id) : "",
      num: String((row && row.Number) || ""),
      model: dictionaries.modelNames.get(modelId) || String((row && row.CustomModelName) || ""),
      status: dictionaries.statusNames.get(statusId) || "",
      statusChangedAt: toIso(row && row.StatusChangedDatetime) || null
    };
  }).filter((item) => item.id);

  await remoteRequest({ baseUrl: config.apiPublicUrl }, "/api/orders/index", {
    method: "POST",
    body: JSON.stringify({ orders })
  });
  return { ok: true, count: orders.length };
}

/** Достаём служебные маркеры перемещений из orderlogs одного заказа. */
async function fetchOrderTransfersFromLogs(token, orderId) {
  if (!token || !orderId) return [];
  let logs;
  try {
    logs = await odataAll(token, "/odata/orderlogs", {
      select: "OrderId,Comment,DateTime",
      filter: `OrderId eq ${orderId}`,
      orderby: "DateTime asc"
    });
  } catch (_) {
    return [];
  }
  const result = [];
  for (const entry of logs || []) {
    const text = String(entry.Comment || "");
    if (!text.includes(TRANSFER_MARKER_START)) continue;
    result.push(...decodeTransferMarkers(text));
  }
  return result;
}

// ---------- синхронизация задач через историю заказа ----------
// Заголовки, заметки, чек-лист и ФИО в историю НЕ пишутся: только хеш,
// статус/срок/приоритет, номер заказа и СЦ (см. sync-marker.js).

/** Id заказа в фильтре OData: числовой без кавычек, GUID — строкой. */
function odataOrderId(value) {
  const id = String(value || "");
  return /^\d+$/.test(id) ? id : odataString(id);
}

/**
 * Резолвинг Id по видимому номеру. Общий для RESOLVE_ORDER_ID_BY_NUMBER
 * и для записи маркера задачи, когда в orderRef известен только номер.
 */
async function resolveOrderIdByNumber(token, scId, value) {
  const raw = String(value || "").trim();
  const num = normOrderNumber(raw);
  if (!num) return null;
  const variants = [...new Set([num, raw])].filter(Boolean);
  const baseFilter = ["Deleted eq false"];
  if (scId) baseFilter.push(`ServiceCenterId eq ${scId}`);
  for (const variant of variants) {
    const rows = await odataAll(token, "/odata/orders", {
      select: "Id,Number",
      filter: `${baseFilter.join(" and ")} and Number eq ${odataString(variant)}`,
      orderby: "Created desc"
    });
    const exact = rows.find((r) => normOrderNumber(r.Number) === num);
    if (exact || rows[0]) return exact ? exact.Id : rows[0].Id;
  }
  return null;
}

/**
 * Лучшее усилие: дописать скрытый маркер задачи в историю заказа.
 * Ни сети, ни токена, ни Id — только лог; локальная запись уже сохранена.
 */
async function writeTaskSyncMarker(task) {
  try {
    const record = makeTaskRecord(task, { serviceCenterId: null });
    if (!record || !record.orderNum) return;
    const ctx = await getContext();
    if (!ctx.token) return;
    let scId = ctx.serviceCenterId || null;
    try {
      scId = await findServiceCenter(ctx.token, scId);
    } catch (_) {
      /* СЦ мог не загрузиться — пишем маркер с тем, что есть */
    }
    record.sc = String(scId || record.sc || "");
    const knownId = String((task.orderRef && task.orderRef.id) || "").trim();
    const orderId = knownId || await resolveOrderIdByNumber(ctx.token, scId, record.orderNum);
    if (!orderId) return; // нет Id — пропускаем без ошибки
    await odata(ctx.token, `/api/orders/${encodeURIComponent(orderId)}/comment`, {
      method: "POST",
      body: { text: encodeTaskMarker(record) }
    });
  } catch (err) {
    console.warn(
      "[crmfix] не удалось синхронизировать задачу:",
      err && err.message ? err.message : err
    );
  }
}

/** Собрать записи задач из orderlogs и вернуть их по контракту TODO_SYNC. */
async function syncTaskRecordsFromLogs(requestedNums) {
  let nums;
  if (Array.isArray(requestedNums) && requestedNums.length) {
    nums = requestedNums.map(normOrderNumber);
  } else {
    const state = await readTodoState();
    nums = state.tasks.map((task) =>
      task && task.orderRef ? normOrderNumber(task.orderRef.num) : ""
    );
  }
  nums = [...new Set(nums.filter(Boolean))].slice(0, TASK_SYNC_MAX_ORDERS);
  if (!nums.length) return { ok: true, records: [] };

  let ctx;
  try {
    ctx = await getContext();
  } catch (_) {
    return { ok: true, records: [] }; // офлайн: локальные задачи не трогаем
  }
  if (!ctx.token) return { ok: true, records: [] };

  let scId = ctx.serviceCenterId || null;
  try {
    scId = await findServiceCenter(ctx.token, scId);
  } catch (_) {
    /* без справочника СЦ читаем все найденные маркеры */
  }

  // Один запрос на каталог заказов текущего СЦ, затем точечный резолвинг
  // только для номеров, которых в нём не оказалось.
  const idsByNum = new Map();
  try {
    const baseFilter = ["Deleted eq false"];
    if (scId) baseFilter.push(`ServiceCenterId eq ${scId}`);
    const rows = await odataAll(ctx.token, "/odata/orders", {
      select: "Id,Number",
      filter: baseFilter.join(" and "),
      orderby: "Created desc"
    });
    for (const row of rows || []) {
      const num = normOrderNumber(row && row.Number);
      if (num && row && row.Id && !idsByNum.has(num)) idsByNum.set(num, row.Id);
    }
  } catch (_) {
    /* каталог недоступен — пробуем точечный резолвинг ниже */
  }

  const missing = nums.filter((num) => !idsByNum.has(num));
  for (let i = 0; i < missing.length; i += 8) {
    const batch = missing.slice(i, i + 8);
    const resolved = await Promise.all(
      batch.map(async (num) => {
        try {
          return [num, await resolveOrderIdByNumber(ctx.token, scId, num)];
        } catch (_) {
          return [num, null];
        }
      })
    );
    for (const [num, id] of resolved) if (id) idsByNum.set(num, id);
  }

  const orderIds = [...new Set(nums.map((num) => idsByNum.get(num)).filter(Boolean))]
    .slice(0, TASK_SYNC_MAX_ORDERS);
  if (!orderIds.length) return { ok: true, records: [] };

  const allRecords = [];
  for (let i = 0; i < orderIds.length && allRecords.length < TASK_SYNC_MAX_RECORDS; i += 8) {
    const batch = orderIds.slice(i, i + 8);
    const parts = await Promise.all(
      batch.map(async (orderId) => {
        try {
          return await odataAll(ctx.token, "/odata/orderlogs", {
            select: "OrderId,Comment,DateTime",
            filter: `OrderId eq ${odataOrderId(orderId)}`,
            orderby: "DateTime asc"
          });
        } catch (_) {
          return []; // этот заказ не загрузился — продолжаем остальные
        }
      })
    );
    for (const logs of parts) {
      for (const entry of logs || []) {
        const text = String(entry.Comment || "");
        if (!text.includes(TASK_MARKER_START)) continue;
        allRecords.push(...decodeTaskMarkers(text));
      }
    }
  }

  let records = mergeTaskRecords(allRecords);
  // ПК одного СЦ видят только свои записи; legacy-записи без СЦ оставляем.
  if (scId) records = records.filter((r) => !r.sc || r.sc === String(scId));
  return { ok: true, records: records.slice(0, TASK_SYNC_MAX_RECORDS) };
}

/**
 * Карта комментариев по номерам заказов:
 *   map[num] = { id, entries: [{source, text, author, date}], text, count }
 * Источники: поле «Об устройстве» (PrivateNotes) и история заказа
 * (одна запись на каждый комментарий, с автором и датой/временем).
 */
async function getOrdersCommentMap(force = false) {
  const { token, serviceCenterId } = await getContext();
  if (!token) throw new Error("Нет токена CrmFix. Откройте CrmFix и обновите страницу.");

  // На другом ноутбуке в localStorage мог остаться чужой/устаревший Id СЦ.
  // Проверяем его по справочнику, как это уже делают проверки и закупки.
  let scId = serviceCenterId;
  try {
    scId = await findServiceCenter(token, serviceCenterId);
  } catch (err) {
    if (!scId) throw err;
  }

  if (
    !force &&
    commentsCache &&
    commentsCache.serviceCenterId === scId &&
    Date.now() - commentsCache.at < 60000
  ) {
    return { map: commentsCache.map, ids: commentsCache.ids };
  }

  const rows = await odataAll(token, "/odata/orders", {
    select: "Id,Number,PrivateNotes,LastComment,LastCommentAuthor,LastCommentDatetime",
    filter: `Deleted eq false${scId ? ` and ServiceCenterId eq ${scId}` : ""}`,
    orderby: "Created desc"
  });

  // Берём ВСЮ историю комментариев, запрашивая orderlogs для каждого заказа отдельно.
  // Это гарантирует получение всех комментариев (OR-фильтр с 25 ID может обрезать результаты).
  const allIds = rows.map((r) => r.Id).filter(Boolean);
  const historyByOrder = {};
  const remoteTransfersByOrder = {};
  if (allIds.length) {
    try {
      const base = {
        select: "OrderId,Comment,DateTime,BoldHeader,UserId",
        orderby: "DateTime desc"
      };

      // Запрашиваем историю параллельно по 8 заказов за раз.
      for (let i = 0; i < allIds.length; i += 8) {
        const batch = allIds.slice(i, i + 8);
        const parts = await Promise.all(
          batch.map(async (orderId) => {
            try {
              const filter = `OrderId eq ${orderId}`;
              return await odataAll(token, "/odata/orderlogs", {
                ...base,
                filter,
                expand: "User($select=Name)"
              });
            } catch (_) {
              try {
                return await odataAll(token, "/odata/orderlogs", { ...base, filter: `OrderId eq ${orderId}` });
              } catch (__) {
                return []; // этот заказ не загрузился — продолжаем
              }
            }
          })
        );
        // Собираем логи прямо в historyByOrder, чтобы не хранить огромный allLogs.
        for (const part of parts) {
          for (const entry of part) {
            const rawText = String(entry.Comment || "").trim();
            if (!rawText || !entry.OrderId) continue;
            const markers = decodeTransferMarkers(rawText);
            if (markers.length) {
              (remoteTransfersByOrder[entry.OrderId] ||= []).push(...markers);
            }
            // Служебные маркеры (перемещения и задачи) не должны попадать
            // в обычные комментарии.
            const text = stripTaskMarkers(stripTransferMarkers(rawText));
            if (!text) continue;
            const header = String(entry.BoldHeader || "").trim();
            if (header && !/комментарий/i.test(header)) continue;
            (historyByOrder[entry.OrderId] ||= []).push({
              source: header || "Комментарий",
              text,
              author: commentAuthor(entry),
              date: formatCommentDate(entry.DateTime),
              _ts: new Date(entry.DateTime).getTime() || 0,
              userId: entry.UserId
            });
          }
        }
      }

      // Если $expand пользователя не сработал, подтягиваем имена по UserId.
      const missingAuthorIds = [
        ...new Set(
          Object.values(historyByOrder)
            .flat()
            .filter((e) => !e.author && e.userId)
            .map((e) => e.userId)
        )
      ];
      const authorById = {};
      for (let i = 0; i < missingAuthorIds.length; i += 25) {
        try {
          const filter = missingAuthorIds.slice(i, i + 25).map((id) => `Id eq ${id}`).join(" or ");
          const users = await odataAll(token, "/odata/users", { select: "Id,Name", filter });
          for (const u of users) if (u && u.Id) authorById[u.Id] = String(u.Name || "").trim();
        } catch (_) {
          /* справочник пользователей недоступен — покажем автора из заказа */
        }
      }

      // Заполняем авторов, где не хватало
      for (const list of Object.values(historyByOrder)) {
        for (const entry of list) {
          if (!entry.author && entry.userId) {
            entry.author = authorById[entry.userId] || "";
          }
          delete entry.userId;
        }
        // Сортируем по дате
        list.sort((a, b) => (a._ts || 0) - (b._ts || 0));
      }
    } catch (_) {
      /* история недоступна — ниже будет использован LastComment из заказа */
    }
  }

  // История перемещений лежит в localStorage; серверные маркеры из orderlogs
  // объединяем с ней, чтобы все ПК СЦ видели одинаковые данные.
  const transferMap = await getTransferHistoryMap();
  const nextTransferMap = { ...transferMap };
  // Совместимость со старой картой аутсорсеров: если история ещё пустая,
  // показываем прежнее назначение как первую запись.
  const legacyMap = (await chrome.storage.local.get({ outsourcerMap: {} })).outsourcerMap || {};

  const map = {};
  const ids = {};
  for (const row of rows) {
    const num = normOrderNumber(row.Number);
    if (!num) continue;
    ids[num] = row.Id;

    const entries = [];
    const privateNote = String(row.PrivateNotes || "").trim();
    if (privateNote) {
      entries.push({ source: "Об устройстве", text: privateNote, author: "", date: "" });
    }

    const history = historyByOrder[row.Id] || [];
    entries.push(...history);

    const lastText = stripTransferMarkers(row.LastComment);
    const lastAuthor = commentAuthor({ User: row.LastCommentAuthor });
    const lastDate = formatCommentDate(row.LastCommentDatetime);
    const alreadyInHistory = history.some((e) => e.text === lastText);
    if (lastText && !alreadyInHistory) {
      entries.push({ source: "Комментарий", text: lastText, author: lastAuthor, date: lastDate });
    }

    let transfers = mergeTransfers(
      Array.isArray(transferMap[row.Id]) ? transferMap[row.Id] : [],
      remoteTransfersByOrder[row.Id] || []
    );
    transfers = filterTransfersForCurrentSc(transfers, scId);
    if (!transfers.length && legacyMap[row.Id]) {
      transfers = [{ id: "legacy", toId: legacyMap[row.Id], toName: "", at: "", note: "" }];
    }
    nextTransferMap[row.Id] = transfers;
    const current = transfers.length ? transfers[transfers.length - 1] : null;

    if (!entries.length && !current) continue;

    const info = { id: row.Id, entries, text: titleOfEntries(entries), count: entries.length };
    if (current) {
      info.transfer = current;
      info.transferCount = transfers.length;
    }

    map[num] = info;
  }

  if (Object.keys(remoteTransfersByOrder).length) {
    try {
      await chrome.storage.local.set({ [TRANSFER_HISTORY_KEY]: nextTransferMap });
    } catch (_) {
      /* кэш перемещений необязателен */
    }
  }

  commentsCache = { at: Date.now(), serviceCenterId: scId, map, ids };
  return { map, ids };
}

/** Добавить комментарий в историю заказа (не открывая карточку). */
async function addOrderComment({ orderId, text }) {
  const value = String(text || "").trim();
  if (!orderId) throw new Error("Не указан заказ");
  if (!value) throw new Error("Введите комментарий");
  const { token } = await getContext();
  if (!token) throw new Error("Нет токена CrmFix. Откройте CrmFix и обновите страницу.");

  const res = await odata(token, `/api/orders/${encodeURIComponent(orderId)}/comment`, {
    method: "POST",
    body: { text: value }
  });
  commentsCache = null;
  return { ok: true, result: res };
}

// ---------- экспорт ----------

export {
  normOrderNumber,
  fetchPlanEnrollments,
  getActiveEmployeeId,
  getServiceCenterPhone,
  encodeTransferMarker,
  decodeTransferMarkers,
  stripTransferMarkers,
  mergeTransfers,
  filterTransfersForCurrentSc,
  getTransferHistoryMap,
  getOrganizationId,
  crmStartCall,
  crmEndCall,
  addTransfer,
  getTransferHistory,
  fetchOrdersForAutomation,
  ORDERS_INDEX_MAX,
  INDEX_ORDER_SELECT,
  promptOutsourcerForOrder,
  watchOrderStatuses,
  loadOrdersIndexDictionaries,
  pushOrdersIndex,
  fetchOrderTransfersFromLogs,
  odataOrderId,
  resolveOrderIdByNumber,
  writeTaskSyncMarker,
  syncTaskRecordsFromLogs,
  getOrdersCommentMap,
  addOrderComment
};
