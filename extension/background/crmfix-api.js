// HTTP-доступ к CrmFix (OData) и классификация ошибок API.
//
// Модуль не знает о chrome.*, DOM и состоянии расширения: сюда передаётся
// токен, здесь выполняется запрос и возвращается разобранный ответ либо
// ApiError. Вся site-специфика CrmFix (пути OData) остаётся в этом файле,
// чтобы background.js не держал HTTP-детали.

import { normName } from "../shared/reconcile.js";

export const API = "https://api.base.pedant.ru";
export const SERVICE_CENTER_CODE = "2644";

// CrmFix (OData) разрешает $top максимум 100 - больше даёт 400.
export const MAX_TOP = 100;

export class ApiError extends Error {
  constructor(message, status, body, kind = "error", transient = false) {
    super(message);
    this.status = status;
    this.body = body;
    this.kind = kind;
    this.transient = transient;
  }
}

// Единственное место, где HTTP-ответ превращается в текст для пользователя.
// 401/403 - только авторизация; 408/429/5xx - временная недоступность сервера;
// обрыв сети - отдельное сообщение. Тело ответа (HTML прокси/страницы
// обслуживания, JWT, заголовки) наружу не отдаём - максимум код статуса.
export const CRMFIX_AUTH_ERROR_MESSAGE =
  "Токен CrmFix истёк. Откройте CrmFix, обновите страницу и повторите.";
export const CRMFIX_NETWORK_ERROR_MESSAGE =
  "Нет связи с CrmFix. Проверьте интернет и повторите.";

export function classifyCrmfixApiError(status) {
  const code = Number(status) || 0;
  if (code === 401 || code === 403) {
    return { kind: "auth", transient: false, message: CRMFIX_AUTH_ERROR_MESSAGE };
  }
  if (code === 408 || code === 429 || code >= 500) {
    return {
      kind: "transient",
      transient: true,
      message: `CrmFix временно недоступен (${code}), попробуйте позже.`
    };
  }
  return {
    kind: "error",
    transient: false,
    message: code
      ? `CrmFix вернул ошибку ${code}. Повторите позже.`
      : "Не удалось выполнить запрос к CrmFix."
  };
}

import { recordChannelStatus } from "./channel-status.js";

// Короткое пояснение для «прочих» 4xx: только JSON-поле message, без HTML,
// токенов, заголовков и длинных дампов тела.
export function sanitizeApiDetail(data) {
  const raw = data && data.error && data.error.message;
  const text = typeof raw === "string" ? raw : "";
  if (!text || /<\s*(?:!doctype|html|head|body|title|script)\b/i.test(text)) return "";
  if (/eyJ[A-Za-z0-9_-]{5,}|bearer\s|authorization|install_id|set-cookie/i.test(text)) return "";
  return text.replace(/\s+/g, " ").trim().slice(0, 160);
}

export async function odata(token, path, { method = "GET", body } = {}) {
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json; charset=utf-8";

  let res;
  try {
    res = await fetch(`${API}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  } catch (_) {
    // Оффлайн/DNS/CORS - это не проблема токена и не ответ сервера.
    void recordChannelStatus("crmfix", { ok: false, error: CRMFIX_NETWORK_ERROR_MESSAGE });
    throw new ApiError(CRMFIX_NETWORK_ERROR_MESSAGE, 0, null, "network", true);
  }

  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch (_) {
      data = text;
    }
  }

  if (!res.ok) {
    const classified = classifyCrmfixApiError(res.status);
    const detail = classified.kind === "error" ? sanitizeApiDetail(data) : "";
    const message = detail ? `${classified.message} ${detail}` : classified.message;
    // Тело ответа не храним: оно может быть HTML/JWT и не должно утечь в логи.
    void recordChannelStatus("crmfix", { ok: false, error: message });
    throw new ApiError(message, res.status, null, classified.kind, classified.transient);
  }
  void recordChannelStatus("crmfix", { ok: true });
  return data;
}

export function odataQuery(params) {
  const parts = [];
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    const v = key === "top" ? Math.min(Number(value) || MAX_TOP, MAX_TOP) : value;
    parts.push(`$${key}=${encodeURIComponent(v)}`);
  }
  return parts.length ? `?${parts.join("&")}` : "";
}

export async function odataAll(token, path, { select, filter, expand, orderby } = {}) {
  const all = [];
  for (let skip = 0; skip < 5000; skip += MAX_TOP) {
    const data = await odata(
      token,
      `${path}${odataQuery({ select, filter, expand, orderby, top: MAX_TOP, skip })}`
    );
    const value = data.value || [];
    all.push(...value);
    if (value.length < MAX_TOP) break;
  }
  return all;
}

export function odataString(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

export async function findSupplier(token, crmfixName) {
  const suppliers = await odataAll(token, "/odata/warehouseSuppliers", { select: "Id,Name", orderby: "Name asc" });
  const target = normName(crmfixName);
  const found = suppliers.find((s) => normName(s.Name) === target);
  if (!found) {
    throw new Error(`Не найден поставщик «${crmfixName}» в CrmFix. Доступны: ${suppliers.map((s) => s.Name).join(", ")}`);
  }
  return found;
}

export async function findServiceCenter(token, preferredId) {
  // Идентификатор филиала приходит из localStorage вкладки. На другом
  // компьютере там мог остаться чужой/устаревший Id - тогда запросы уходили
  // в неверный филиал и все закупки выглядели «не проведёнными».
  // Поэтому сверяем Id со списком филиалов аккаунта и при промахе падаем
  // на филиал по коду.
  const list = await odataAll(token, "/odata/servicecenters", { select: "Id,Name", orderby: "Name asc" });
  if (preferredId && list.some((s) => s.Id === preferredId)) return preferredId;
  const byCode = list.find((s) => String(s.Name || "").includes(SERVICE_CENTER_CODE));
  if (byCode) return byCode.Id;
  if (preferredId) return preferredId;
  throw new Error(`Не найден сервисный центр ${SERVICE_CENTER_CODE}. Откройте CrmFix на нужном филиале.`);
}
