// CFMod Todo — контракт реального софтфона CrmFix. Чистые функции.
// Точное соответствие компоненту D3e и функциям afr/ifr из CRM-бандла:
//   start: GET /api/orders/call/begin?entityId=…&entityType=…
//              &visiblePhone=<телефон СЦ>&customerPhone=<номер из OData>&employeeId=<оператор>
//   end:   GET /api/orders/call/finish?callSessionId=…
// Никаких логинов, ключей и телеметрии — только параметры звонка.

const CALL_ENTITY_TYPES = ["Enrollment", "Order", "Call"];

function callStr(value, limit = 120) {
  return String(value === null || value === undefined ? "" : value).trim().slice(0, limit);
}

/**
 * Параметры GET /api/orders/call/begin.
 * CRM добавляет entityId/entityType только когда заданы оба — повторяем это.
 * customerPhone берётся из OData (может быть замаскирован — так делает CRM),
 * visiblePhone — телефон СЦ, employeeId — онлайн-трубка.
 */
export function buildCallParams(src = {}) {
  const input = src && typeof src === "object" && !Array.isArray(src) ? src : {};
  const params = new URLSearchParams();
  const id = callStr(input.entityId, 100);
  const type = callStr(input.entityType, 40);
  if (id && type) {
    params.set("entityId", id);
    params.set("entityType", CALL_ENTITY_TYPES.includes(type) ? type : "Enrollment");
  }
  const visible = callStr(input.visiblePhone, 40);
  const customer = callStr(input.customerPhone, 40);
  const operator = callStr(input.employeeId, 40);
  if (visible) params.set("visiblePhone", visible);
  if (customer) params.set("customerPhone", customer);
  if (operator) params.set("employeeId", operator);
  return params;
}

/** Проверка обязательных полей до сетевого вызова — без сюрпризов в бэкенде. */
export function validateCallParams(params) {
  const missing = [];
  for (const key of ["visiblePhone", "customerPhone", "employeeId"]) {
    if (!params || !params.get(key)) missing.push(key);
  }
  return missing.length ? `Нет параметров для звонка: ${missing.join(", ")}` : null;
}

export function buildCallEndParams(sessionId) {
  const params = new URLSearchParams();
  const id = callStr(sessionId, 100);
  if (id) params.set("callSessionId", id);
  return params;
}

export function extractCallSessionId(data) {
  const id = data && data.Result && data.Result.Data && data.Result.Data.call_session_id;
  return id ? callStr(id, 100) : null;
}

export { CALL_ENTITY_TYPES };
