/**
 * QR-вход в веб-клиент: оркестрация на стороне service worker.
 *
 * Чистый ESM-модуль: сам не читает chrome API и не вызывает сеть —
 * зависимости передаются аргументами. Поэтому тесты проверяют реальный поток
 * на подставных функциях, а расширение вызывает его из background.js.
 *
 * В QR-код попадает только публичный HTTPS-адрес веб-клиента и пара одноразовых
 * идентификаторов сеанса, выданных локальным API: session и claimToken.
 * claimToken нужен веб-клиенту, чтобы опрашивать статус; сам токен локального
 * API в QR и сообщениях не участвует.
 */

import { LOCAL_CONFIG_PATH, normalizePublicHttpsUrl } from "./local-config.js";

export const WEB_LOGIN_CONFIG_PATH = LOCAL_CONFIG_PATH;
export const WEB_LOGIN_INSTALL_ERROR = "Сначала запустите установщик CFMod.";
export const WEB_LOGIN_URL_ERROR = "Некорректный адрес веб-клиента. Запустите установщик CFMod заново.";
export const WEB_LOGIN_START_ERROR = "Не удалось получить код. Попробуйте ещё раз.";
export const WEB_LOGIN_CONFIRM_ERROR = "Не удалось подтвердить код. Создайте новый код.";
export const WEB_LOGIN_NETWORK_ERROR = "Локальный API недоступен. Запустите локальный сервер.";
export const WEB_LOGIN_CONFIG_ERROR = "Сервер запущен, но публичный адрес веб-клиента не найден. Проверьте туннели CloudPub в установщике.";
export const WEB_LOGIN_TTL_MS = 300_000;

const MAX_SESSION_LENGTH = 256;
const MAX_CLAIM_LENGTH = 256;
const EMPTY_PUBLIC_URLS = Object.freeze({ apiPublicUrl: "", webClientPublicUrl: "" });

function trimText(value) {
  return typeof value === "string" ? value.trim() : "";
}

/** Публичный адрес веба: та же проверка, что и у apiPublicUrl из конфига. */
export function normalizeWebClientPublicUrl(value) {
  return normalizePublicHttpsUrl(value);
}

/**
 * Ссылка для QR: публичный адрес и пара одноразовых параметров.
 * Без claimToken веб-клиент не сможет опросить /api/auth/qr/status.
 */
export function buildWebLoginQrUrl(publicUrl, sessionId, claimToken) {
  const base = normalizeWebClientPublicUrl(publicUrl);
  const session = trimText(sessionId);
  const claim = trimText(claimToken);
  if (!base || !session || session.length > MAX_SESSION_LENGTH) return "";
  if (!claim || claim.length > MAX_CLAIM_LENGTH) return "";
  return `${base}/auth?session=${encodeURIComponent(session)}&claimToken=${encodeURIComponent(claim)}`;
}

/** Запросы разрешены только на локальный API расширения. */
function localApiBase(value) {
  const raw = trimText(value);
  if (!raw) return "";
  let url;
  try {
    url = new URL(raw);
  } catch (_) {
    return "";
  }
  if (url.protocol !== "http:") return "";
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") return "";
  if (url.username || url.password || url.search || url.hash) return "";
  return url.toString().replace(/\/+$/, "");
}

/** Конфиг читает background через chrome.runtime.getURL(...). */
export async function readWebClientPublicUrl(fetchImpl, configUrl) {
  if (typeof fetchImpl !== "function" || !trimText(configUrl)) {
    throw new Error(WEB_LOGIN_INSTALL_ERROR);
  }
  let response;
  try {
    response = await fetchImpl(configUrl, { cache: "no-store" });
  } catch (_) {
    throw new Error(WEB_LOGIN_INSTALL_ERROR);
  }
  if (!response || !response.ok) throw new Error(WEB_LOGIN_INSTALL_ERROR);
  let config = null;
  try {
    config = await response.json();
  } catch (_) {
    throw new Error(WEB_LOGIN_INSTALL_ERROR);
  }
  const raw = config && config.webClientPublicUrl;
  const url = normalizeWebClientPublicUrl(raw);
  if (url) return url;
  if (!trimText(raw)) throw new Error(WEB_LOGIN_INSTALL_ERROR);
  throw new Error(WEB_LOGIN_URL_ERROR);
}

/** GET JSON с таймаутом: сетевые ошибки не превращаются в исключения. */
async function getJson(fetchImpl, url, timeoutMs) {
  if (typeof fetchImpl !== "function") return { ok: false, status: 0, data: null };
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timeout = Number(timeoutMs) > 0 ? Number(timeoutMs) : 4000;
  const timer = controller ? setTimeout(() => controller.abort(), timeout) : null;
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      ...(controller ? { signal: controller.signal } : {})
    });
    if (!response) return { ok: false, status: 0, data: null };
    const status = Number(response.status);
    if (!response.ok) return { ok: false, status: Number.isFinite(status) ? status : 0, data: null };
    const data = await response.json().catch(() => null);
    return { ok: true, status, data };
  } catch (_) {
    return { ok: false, status: 0, data: null };
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

function publicUrlsOf(value) {
  const src = value && typeof value === "object" ? value : {};
  return {
    apiPublicUrl: normalizePublicHttpsUrl(src.apiPublicUrl),
    webClientPublicUrl: normalizeWebClientPublicUrl(src.webClientPublicUrl)
  };
}

/**
 * Состояние уже запущенного сервера: отвечает ли health и знает ли он адреса.
 * `/api/public-urls` — основной источник; `/api/status` нужен для серверов,
 * где публичный маршрут ещё не появился (или вернул пустой адрес).
 */
async function probeLocalApi(fetchImpl, api, timeoutMs) {
  if (typeof fetchImpl !== "function") return { reachable: false, ...EMPTY_PUBLIC_URLS };
  const health = await getJson(fetchImpl, `${api}/api/health`, timeoutMs);
  if (!health.ok) return { reachable: false, ...EMPTY_PUBLIC_URLS };

  const direct = await getJson(fetchImpl, `${api}/api/public-urls`, timeoutMs);
  let urls = direct.ok ? publicUrlsOf(direct.data) : { ...EMPTY_PUBLIC_URLS };
  if (!urls.webClientPublicUrl) {
    const status = await getJson(fetchImpl, `${api}/api/status`, timeoutMs);
    const fromStatus = status.ok ? publicUrlsOf(status.data?.publicUrls ?? status.data) : EMPTY_PUBLIC_URLS;
    urls = {
      apiPublicUrl: urls.apiPublicUrl || fromStatus.apiPublicUrl,
      webClientPublicUrl: urls.webClientPublicUrl || fromStatus.webClientPublicUrl
    };
  }
  return { reachable: true, ...urls };
}

async function postJson(fetchImpl, url, body, timeoutMs) {  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timeout = Number(timeoutMs) > 0 ? Number(timeoutMs) : 4000;
  const timer = controller ? setTimeout(() => controller.abort(), timeout) : null;
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(body),
      ...(controller ? { signal: controller.signal } : {})
    });
    if (!response || !response.ok) throw new Error(WEB_LOGIN_NETWORK_ERROR);
    return await response.json();
  } catch (err) {
    if (err && err.name === "AbortError") throw new Error(WEB_LOGIN_NETWORK_ERROR);
    if (err instanceof Error && [
      WEB_LOGIN_NETWORK_ERROR,
      WEB_LOGIN_INSTALL_ERROR,
      WEB_LOGIN_URL_ERROR
    ].includes(err.message)) throw err;
    throw new Error(WEB_LOGIN_NETWORK_ERROR);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

function responseExpiresAt(value, now) {
  const parsed = Date.parse(value);
  if (Number.isFinite(parsed) && parsed > now()) return new Date(parsed).toISOString();
  return new Date(now() + WEB_LOGIN_TTL_MS).toISOString();
}

/**
 * Полный поток: конфиг → start → confirm → QR. Один вызов всегда создаёт
 * новую сессию: идентификатор выдаёт локальный API, клиент его не придумывает.
 */
export async function requestWebLogin({
  fetchImpl,
  configUrl,
  localApi,
  timeoutMs,
  deviceId = "",
  now = Date.now
} = {}) {
  const api = localApiBase(localApi);
  if (!api) throw new Error(WEB_LOGIN_NETWORK_ERROR);
  let webClientPublicUrl = "";
  try {
    webClientPublicUrl = await readWebClientPublicUrl(fetchImpl, configUrl);
  } catch (err) {
    // Некорректный непустой адрес не лечится опросом сервера.
    if (err && err.message === WEB_LOGIN_URL_ERROR) throw err;
    // Файла может не быть: ниже проверим уже запущенный сервер.
  }
  if (!webClientPublicUrl) {
    // Конфиг мог не записаться, а сервер уже запущен: сначала проверяем его.
    const server = await probeLocalApi(fetchImpl, api, timeoutMs);
    if (!server.reachable) throw new Error(WEB_LOGIN_NETWORK_ERROR);
    webClientPublicUrl = server.webClientPublicUrl;
    if (!webClientPublicUrl) {
      // Сервер жив, но адреса нет: это не повод отправлять пользователя
      // переустанавливать всё заново.
      throw new Error(WEB_LOGIN_CONFIG_ERROR);
    }
  }

  const started = await postJson(fetchImpl, `${api}/api/auth/qr/start`, {}, timeoutMs);
  if (!started || started.ok !== true) throw new Error(WEB_LOGIN_START_ERROR);
  const sessionId = trimText(started.sessionId);
  if (!sessionId || sessionId.length > MAX_SESSION_LENGTH) throw new Error(WEB_LOGIN_START_ERROR);
  const claimToken = trimText(started.claimToken);
  if (!claimToken || claimToken.length > MAX_CLAIM_LENGTH) throw new Error(WEB_LOGIN_START_ERROR);

  const qrUrl = buildWebLoginQrUrl(webClientPublicUrl, sessionId, claimToken);
  if (!qrUrl) throw new Error(WEB_LOGIN_URL_ERROR);

  // Подтверждение уходит на тот же локальный адрес: сервер пустит только
  // запрос с локального хоста. В теле — выданный идентификатор сеанса и
  // постоянный id этого компьютера: известное устройство входит без кода
  // приглашения, новое — по коду администратора.
  const confirmBody = deviceId ? { sessionId, deviceId } : { sessionId };
  const confirmed = await postJson(fetchImpl, `${api}/api/auth/qr/confirm`, confirmBody, timeoutMs);
  if (!confirmed || confirmed.ok !== true) throw new Error(WEB_LOGIN_CONFIRM_ERROR);

  // claimToken возвращается только инициировавшему локальному клиенту:
  // веб-клиент получит его из QR и приложит к опросу статуса.
  return {
    ok: true,
    sessionId,
    qrUrl,
    claimToken,
    expiresAt: responseExpiresAt(started.expiresAt, now)
  };
}

/**
 * Опрос статуса QR-сессии из расширения: тот же локальный API, что и start.
 * claimToken не покидает расширение и веб-клиент, в URL внешнего туннеля
 * он не уходит.
 */
export async function requestWebLoginStatus({
  fetchImpl,
  localApi,
  sessionId,
  claimToken,
  timeoutMs
} = {}) {
  if (typeof fetchImpl !== "function") throw new Error(WEB_LOGIN_NETWORK_ERROR);
  const api = localApiBase(localApi);
  if (!api) throw new Error(WEB_LOGIN_NETWORK_ERROR);
  const session = trimText(sessionId);
  const claim = trimText(claimToken);
  if (!session || !claim || session.length > MAX_SESSION_LENGTH || claim.length > MAX_CLAIM_LENGTH) {
    throw new Error(WEB_LOGIN_CONFIRM_ERROR);
  }
  const url = `${api}/api/auth/qr/status?session=${encodeURIComponent(session)}`
    + `&claimToken=${encodeURIComponent(claim)}&peek=1`;
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timeout = Number(timeoutMs) > 0 ? Number(timeoutMs) : 4000;
  const timer = controller ? setTimeout(() => controller.abort(), timeout) : null;
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      ...(controller ? { signal: controller.signal } : {})
    });
    if (!response || !response.ok) throw new Error(WEB_LOGIN_NETWORK_ERROR);
    const data = await response.json().catch(() => null);
    return {
      ok: Boolean(data && data.ok === true),
      status: trimText(data && data.status) || "unavailable",
      expiresAt: trimText(data && data.expiresAt)
    };
  } catch (err) {
    if (err && err.name === "AbortError") throw new Error(WEB_LOGIN_NETWORK_ERROR);
    if (err instanceof Error && err.message === WEB_LOGIN_NETWORK_ERROR) throw err;
    throw new Error(WEB_LOGIN_NETWORK_ERROR);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}
