/**
 * Клиент админ-бэкенда CFMod.
 *
 * Адрес и секрет подписи зашиты в код намеренно: пользователь не должен
 * настраивать подключение в UI. Это legacy-канал на http://127.0.0.1:8000,
 * оставлен для обратной совместимости.
 *
 * ВАЖНО: бэкенд не имеет доступа к CRM. Отправляем ТОЛЬКО метаданные:
 * какие парсеры запускались, какие сайты опрашивались, сколько раз,
 * ошибки, версию расширения и (для совместимости) обратную связь — её UI
 * удалён. Никаких токенов CrmFix, номеров заказов, названий деталей, цен
 * и позиций корзины здесь нет.
 */

import { ENDPOINTS } from "./endpoints.js";

// Адрес legacy-канала берётся из единого конфига, без настроек в интерфейсе.
const BACKEND_ORIGIN = ENDPOINTS.extensionStatsLegacy;
const EVENTS_URL = `${BACKEND_ORIGIN}/api/v1/stats/events`;
const FEEDBACK_URL = `${BACKEND_ORIGIN}/api/v1/feedback/submit`;
const BROADCASTS_URL = `${BACKEND_ORIGIN}/api/v1/broadcasts`;

// Секрет legacy-канала. Сервер main удалён, значение оставлено для совместимости.
const JWT_SECRET = "change-me-plugin-secret";
const INSTALL_KEY = "install_id";
const INSTALL_REPORTED_KEY = "backendInstallReported";

const MAX_BATCH = 20;
const FLUSH_INTERVAL_MS = 5000;
const REQUEST_TIMEOUT_MS = 3000;
const RETRY_MIN_MS = 10000;
const RETRY_MAX_MS = 300000;

let queue = [];
let flushTimer = null;
let flushing = false;
let installIdPromise = null;
let tokenPromise = null;
let lastFailureAt = 0;
let retryDelayMs = 0;

function extensionVersion() {
  try {
    const manifest = chrome.runtime.getManifest();
    return String(manifest.version_name || manifest.version || "").slice(0, 32);
  } catch (_) {
    return "";
  }
}

/** Стабильный ID установки: один профиль Chrome = одна запись в админке. */
async function ensureInstallId() {
  if (installIdPromise) return installIdPromise;
  installIdPromise = (async () => {
    const stored = await chrome.storage.local.get({ [INSTALL_KEY]: "" });
    let id = String(stored[INSTALL_KEY] || "").trim();
    if (!id) {
      // Ровно 36 символов: дочерние таблицы БД хранят install_id как String(36).
      id = globalThis.crypto && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `xxxxxxxx-xxxx-4xxx-yxxx-${Date.now().toString(16).padStart(12, "0")}`;
      await chrome.storage.local.set({ [INSTALL_KEY]: id });
    }
    return id;
  })().catch((err) => {
    installIdPromise = null;
    throw err;
  });
  return installIdPromise;
}

function base64url(value) {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/** HS256-JWT с install_id — бэкенд сам создаёт запись при первом запросе. */
async function ensureToken() {
  if (tokenPromise) return tokenPromise;
  tokenPromise = (async () => {
    const installId = await ensureInstallId();
    const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
    const payload = base64url(JSON.stringify({ install_id: installId }));
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(JWT_SECRET),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    const signature = await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(`${header}.${payload}`)
    );
    return `${header}.${payload}.${base64url(signature)}`;
  })().catch((err) => {
    tokenPromise = null;
    throw err;
  });
  return tokenPromise;
}

/** Жёсткая санитизация payload: только примитивы, короткие строки и плоские
 * структуры. Сюда не должны попасть объекты предложений/корзины из CRM.
 */
function sanitize(value, depth = 0) {
  if (value == null) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return value.slice(0, 120);
  if (depth >= 2) return undefined;
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((v) => sanitize(v, depth + 1)).filter((v) => v !== undefined);
  }
  if (typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value).slice(0, 20)) {
      const clean = sanitize(item, depth + 1);
      if (clean !== undefined) out[String(key).slice(0, 40)] = clean;
    }
    return out;
  }
  return undefined;
}

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushEvents();
  }, FLUSH_INTERVAL_MS);
}

/**
 * Список СЦ — единственный вложенный массив, ему нужны свои лимиты.
 */
function sanitizeCenters(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const item of value.slice(0, 50)) {
    if (!item || typeof item !== "object") continue;
    const number = String(item.number || "").slice(0, 64);
    const address = String(item.address || "").slice(0, 200);
    const key = `${number}|${address}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ number, address });
  }
  return out;
}

/**
 * Поставить событие в очередь. Немедленно возвращается — работа плагина
 * никогда не зависит от доступности бэкенда.
 */
export function queueEvent(eventType, { parser = "", payload = {} } = {}) {
  if (!eventType) return;
  const clean = sanitize({ extension_version: extensionVersion(), ...payload });
  if (eventType === "service_centers") {
    clean.service_centers = sanitizeCenters(payload.service_centers);
  }
  queue.push({
    event_type: String(eventType).slice(0, 32),
    parser: String(parser || "").slice(0, 32),
    payload: clean
  });
  if (queue.length >= MAX_BATCH) flushEvents();
  else scheduleFlush();
}

async function fetchWithTimeout(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** Отправить накопленные события батчем. Ошибки глотаются намеренно. */
export async function flushEvents() {
  if (flushing || !queue.length) return false;
  // После неудачи делаем паузу, чтобы не долбить недоступный локальный сервер.
  // Таймер перезаводим обязательно: иначе очередь «зависнет» без новых событий.
  if (Date.now() - lastFailureAt < retryDelayMs) {
    scheduleFlush();
    return false;
  }

  flushing = true;
  const batch = queue.splice(0, MAX_BATCH);
  try {
    const token = await ensureToken();
    const res = await fetchWithTimeout(EVENTS_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${token}`
      },
      body: JSON.stringify(batch)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    lastFailureAt = 0;
    retryDelayMs = 0;
    return true;
  } catch (_) {
    queue.unshift(...batch);
    lastFailureAt = Date.now();
    retryDelayMs = retryDelayMs ? Math.min(retryDelayMs * 2, RETRY_MAX_MS) : RETRY_MIN_MS;
    return false;
  } finally {
    flushing = false;
    if (queue.length) scheduleFlush();
  }
}

/** Одноразовая отметка установки — появляется в списке installs админки. */
export async function initBackendClient() {
  try {
    const stored = await chrome.storage.local.get({ [INSTALL_REPORTED_KEY]: false });
    if (stored[INSTALL_REPORTED_KEY]) return;
    await ensureInstallId();
    queueEvent("install", { payload: { extension_version: extensionVersion() } });
    // Флаг ставим только после реальной отправки: если бэкенд был выключен,
    // событие install уйдёт при следующем запуске воркера.
    const sent = await flushEvents();
    if (sent) await chrome.storage.local.set({ [INSTALL_REPORTED_KEY]: true });
  } catch (_) {
    // Бэкенд может быть не запущен — повторим при следующем старте воркера.
  }
}

/** Обратная связь; только по сообщению FEEDBACK_SUBMIT, UI удалён (совместимость с бэкендом). */
export async function sendFeedback({ category = "other", message = "", contact = "" } = {}) {
  const text = String(message || "").trim();
  if (!text) return { ok: false, error: "Пустое сообщение." };
  try {
    const token = await ensureToken();
    const res = await fetchWithTimeout(FEEDBACK_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${token}`
      },
      body: JSON.stringify({
        category: ["feature", "bug", "other"].includes(category) ? category : "other",
        message: text.slice(0, 2000),
        contact: String(contact || "").slice(0, 200)
      })
    });
    const data = await res.json().catch(() => ({}));
    return res.ok ? { ok: true, id: data.id } : { ok: false, error: data.error || `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

/**
 * Активные рассылки админки. Это отдельное чтение, а не событие статистики:
 * счётчик лимита запросов не трогаем. Админка запускается редко, поэтому любые
 * сетевые ошибки гасятся молча — плагин обязан работать офлайн без спама
 * в консоли. При недоступности возвращаем ровно { ok:false, items:[] }.
 */
export async function fetchBroadcasts() {
  try {
    const token = await ensureToken();
    const res = await fetchWithTimeout(BROADCASTS_URL, {
      method: "GET",
      headers: {
        "Accept": "application/json",
        "Authorization": `Bearer ${token}`
      }
    });
    if (!res.ok) return { ok: false, items: [] };

    const data = await res.json().catch(() => ({}));
    if (!data || data.ok !== true || !Array.isArray(data.items)) {
      return { ok: false, items: [] };
    }

    // Приводим ответ к плоской форме: в уведомление идут только строки.
    const items = [];
    for (const raw of data.items.slice(0, 20)) {
      const id = Number(raw && raw.id);
      if (!Number.isInteger(id) || id <= 0) continue;
      items.push({
        id,
        title: String((raw && raw.title) || "CFMod: рассылка").slice(0, 200),
        message: String((raw && raw.message) || "Новая рассылка").slice(0, 500),
        url: String((raw && raw.url) || "").slice(0, 2000),
        image_url: String((raw && raw.image_url) || "").slice(0, 2000),
        notification_type: String((raw && raw.notification_type) || "browser").slice(0, 16)
      });
    }
    return { ok: true, items };
  } catch (_) {
    // Нет сети, нет токена или битый ответ — тихий офлайн, без логирования.
    return { ok: false, items: [] };
  }
}