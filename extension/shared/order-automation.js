/**
 * Чистая логика автоматики по статусам заказов.
 *
 * Модуль не знает ни расширенного API, ни сети, ни DOM: background.js подставляет
 * строки из OData и локальную историю перемещений. Все решения принимаются
 * по явным идентификаторам статусов, чтобы изменения TypeId в справочнике
 * CrmFix не меняли поведение расширения.
 */

// Решающий признак закрытия — id статуса, а не TypeId. «Отложен без ремонта»
// живёт в группе «Отложенный», но для автоматики это закрывающий статус.
export const CLOSING_STATUS_IDS = Object.freeze([
  "c419c983-cb56-11e5-adbc-00155d464501", // Закрыт (TypeId «Закрыт»)
  "30d5e09d-3f08-11ed-8195-005056011ef2", // ~Закрыт (TypeId «Закрыт»)
  "ce0d59d7-86f0-11e6-80bf-0cc47a8091e3", // Выдан клиенту без ремонта
  "c419c97f-cb56-11e5-adbc-00155d464501"  // Отложен без ремонта (TypeId «Отложенный»)
]);

// Архивные/удалённые статусы из старых аккаунтов: полный GUID неизвестен,
// поэтому сверяем префикс. Помечены как archived, в общий список не идут.
export const ARCHIVED_CLOSING_STATUS_PREFIXES = Object.freeze([
  "8e2913d0-",
  "8e2913d1-",
  "93560959-",
  "af45f056-",
  "c1451ce6-"
]);

export const CLOSING_STATUS_NAMES = Object.freeze([
  "Закрыт",
  "~Закрыт",
  "Выдан клиенту без ремонта",
  "Отложен без ремонта"
]);

export const OUTSOURCER_STATUS_ID = "28175252-43bd-11e8-810a-005056011ef2";
export const OUTSOURCER_STATUS_NAME = "Аутсорсер в работе";

export const TRANSFER_TO_SC_ID = "__crmfix_to_service_center__";
export const TRANSFER_ARRIVED_TO_SC_ID = "__crmfix_arrived_service_center__";
export const TRANSFER_KIND_TO_SC = "sent";
export const TRANSFER_KIND_ARRIVED = "arrived";
export const TRANSFER_KIND_OUTSOURCER = "outsourcer";

export const ORDER_WATCH_KEY = "orderStatusWatch";
export const OUTSOURCER_PROMPT_COOLDOWN_MS = 24 * 60 * 60 * 1000;
/** Автоматика смотрит только свежие статусы: 3 месяца — верхняя граница окна 2–3 месяца. */
export const ORDER_WATCH_LOOKBACK_MS = 90 * 24 * 60 * 60 * 1000;

const CUSTOM_TRANSFER_IDS = new Set([TRANSFER_TO_SC_ID, TRANSFER_ARRIVED_TO_SC_ID]);
const CLOSING_IDS = new Set(CLOSING_STATUS_IDS.map((id) => id.toLowerCase()));

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function lower(value) {
  return text(value).toLocaleLowerCase("ru-RU");
}

function normalizedNameKey(value) {
  return lower(value).replace(/^~+/, "").replace(/\s+/g, " ");
}

/** Привести статус/строку к нормализованному id. */
export function statusIdOf(rowOrId) {
  if (typeof rowOrId === "string") return text(rowOrId);
  if (!rowOrId || typeof rowOrId !== "object") return "";
  const direct = rowOrId.OrderStatusId ?? rowOrId.StatusId ?? rowOrId.statusId ?? rowOrId.id ?? rowOrId.Id;
  const nested = rowOrId.Status && typeof rowOrId.Status === "object" ? rowOrId.Status.Id : null;
  return text(direct) || text(nested);
}

/** Название статуса из OData или из локального справочника. */
export function statusNameOf(rowOrStatus) {
  if (typeof rowOrStatus === "string") {
    const id = statusIdOf(rowOrStatus);
    const known = CLOSING_STATUS_IDS.find((item) => item.toLowerCase() === id.toLowerCase());
    if (known) return CLOSING_STATUS_NAMES[CLOSING_STATUS_IDS.indexOf(known)] || "";
    return id === OUTSOURCER_STATUS_ID ? OUTSOURCER_STATUS_NAME : "";
  }
  if (!rowOrStatus || typeof rowOrStatus !== "object") return "";
  return text(rowOrStatus.Name || rowOrStatus.name || rowOrStatus.StatusName || rowOrStatus.statusName);
}

function typeIdOf(row) {
  if (!row || typeof row !== "object") return "";
  return text(row.TypeId || row.typeId);
}

function isArchivedClosingId(id) {
  const value = lower(id);
  return ARCHIVED_CLOSING_STATUS_PREFIXES.some((prefix) => value.startsWith(prefix));
}

/**
 * Закрывающий статус. Id из явного списка (включая «Отложен без ремонта»)
 * важнее TypeId: TypeId может быть «Отложенный», а архивные статусы — deleted.
 */
export function isClosingStatus(rowOrStatusId) {
  const id = statusIdOf(rowOrStatusId);
  if (id) {
    if (CLOSING_IDS.has(id.toLowerCase()) || isArchivedClosingId(id)) return true;
    // Известный «чужой» id (например, аутсорсер) важнее противоречивого TypeId.
    if (id.toLowerCase() === OUTSOURCER_STATUS_ID) return false;
  }
  if (typeIdOf(rowOrStatusId) === "Закрыт") return true;
  const nameKey = normalizedNameKey(statusNameOf(rowOrStatusId));
  return Boolean(nameKey && CLOSING_STATUS_NAMES.some((name) => normalizedNameKey(name) === nameKey));
}

/** Статус «Аутсорсер в работе» — только по его id или названию. */
export function isOutsourcerStatus(rowOrStatusId) {
  const id = statusIdOf(rowOrStatusId);
  if (id) {
    if (id.toLowerCase() === OUTSOURCER_STATUS_ID) return true;
    if (CLOSING_IDS.has(id.toLowerCase()) || isArchivedClosingId(id)) return false;
  }
  return normalizedNameKey(statusNameOf(rowOrStatusId)) === normalizedNameKey(OUTSOURCER_STATUS_NAME);
}

/**
 * Первая фиксация закрывающего статуса: нет прошлой записи или предыдущий
 * статус был не закрывающим. Возврат из закрытого в закрытый не создаёт записей.
 */
export function closingTransitionStarted(previousStatusId, statusId) {
  if (!isClosingStatus(statusId)) return false;
  const previous = statusIdOf(previousStatusId);
  return !previous || !isClosingStatus(previous);
}

function historyList(localHistory) {
  return Array.isArray(localHistory) ? localHistory : [];
}

function transferToId(entry) {
  return entry && typeof entry === "object" ? text(entry.toId || entry.ToId) : "";
}

export function transferKind(entry) {
  const id = transferToId(entry);
  if (id === TRANSFER_TO_SC_ID) return TRANSFER_KIND_TO_SC;
  if (id === TRANSFER_ARRIVED_TO_SC_ID) return TRANSFER_KIND_ARRIVED;
  if (id && !CUSTOM_TRANSFER_IDS.has(id)) return TRANSFER_KIND_OUTSOURCER;
  return "";
}

/** Каких отметок не хватает в локальной истории заказа. */
export function missingTransferKinds(localHistory) {
  const kinds = new Set(historyList(localHistory).map(transferKind).filter(Boolean));
  const missing = [];
  if (!kinds.has(TRANSFER_KIND_TO_SC)) missing.push(TRANSFER_KIND_TO_SC);
  if (!kinds.has(TRANSFER_KIND_ARRIVED)) missing.push(TRANSFER_KIND_ARRIVED);
  return missing;
}

/** Была ли хотя бы одна запись с аутсорсером (или с конкретным аутсорсером). */
export function hasOutsourcerTransfer(localHistory, outsourcerId = null) {
  const wanted = text(outsourcerId);
  return historyList(localHistory).some((entry) => {
    const id = transferToId(entry);
    if (!id || CUSTOM_TRANSFER_IDS.has(id)) return false;
    if (!wanted) return true;
    return id.toLowerCase() === wanted.toLowerCase();
  });
}

/** Нужно ли спросить аутсорсера для заказа в статусе «Аутсорсер в работе». */
export function needsOutsourcerPrompt(statusId, localHistory, outsourcerId = null) {
  if (!isOutsourcerStatus(statusId)) return false;
  return !hasOutsourcerTransfer(localHistory, outsourcerId);
}

/** ISO-метка времени из OData; битую дату не выдаём за валидную. */
export function toIso(value) {
  const raw = text(value);
  if (!raw) return "";
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : "";
}

/**
 * Заказ попадает под автоматику, только если его статус менялся в пределах
 * окна ORDER_WATCH_LOOKBACK_MS. Старые и неразбираемые даты не трогаем.
 */
export function isRecentStatusChange(row, now = Date.now, lookbackMs = ORDER_WATCH_LOOKBACK_MS) {
  const iso = toIso(row && (row.StatusChangedDatetime || row.statusChangedAt));
  if (!iso) return false;
  const changed = Date.parse(iso);
  const current = Number(typeof now === "function" ? now() : now) || Date.now();
  const windowMs = Number(lookbackMs) > 0 ? Number(lookbackMs) : ORDER_WATCH_LOOKBACK_MS;
  return changed >= current - windowMs;
}

/** Запись карты orderStatusWatch для одного заказа. */
export function buildWatchEntry(row, now = Date.now) {
  const at = toIso(row && (row.StatusChangedDatetime || row.statusChangedAt));
  const stamp = typeof now === "function" ? now() : now;
  return {
    statusId: statusIdOf(row),
    at: at || new Date(Number(stamp) || Date.now()).toISOString()
  };
}

/** Можно ли показывать запрос аутсорсера (не чаще одного раза в сутки). */
export function isPromptDue(promptAt, now = Date.now, cooldownMs = OUTSOURCER_PROMPT_COOLDOWN_MS) {
  const raw = promptAt;
  const parsed = typeof raw === "number" ? raw : Date.parse(text(raw));
  if (!Number.isFinite(parsed) || parsed <= 0) return true;
  const current = Number(now) || Date.now();
  const cooldown = Number(cooldownMs) > 0 ? Number(cooldownMs) : OUTSOURCER_PROMPT_COOLDOWN_MS;
  return current - parsed >= cooldown;
}

/** Безопасная нормализация карты из storage.local (мусор → пустая карта). */
export function normalizeWatchMap(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result = {};
  for (const [orderId, entry] of Object.entries(value)) {
    const id = text(orderId);
    if (!id || !entry || typeof entry !== "object") continue;
    result[id] = { ...entry };
  }
  return result;
}
