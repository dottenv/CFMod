import { ENDPOINTS } from "./constants.js";

const DEFAULT_TIMEOUT_MS = 4000;

/** Адрес health-проверки API по его локальному корневому URL. */
export function healthUrl(apiUrl) {
  return `${String(apiUrl ?? "").replace(/\/+$/, "")}/api/health`;
}

/**
 * Публичный адрес готовности веб-хоста. Корень `/` требует cookie QR-входа,
 * поэтому проверяем доступность манифеста PWA — он открыт без авторизации.
 */
export function webHealthUrl(webUrl) {
  return `${String(webUrl ?? "").replace(/\/+$/, "")}/manifest.webmanifest`;
}

/** Адрес для сообщений: учётные данные, параметры и фрагмент не выводятся. */
export function safeLogUrl(url) {
  try {
    const parsed = new URL(String(url));
    const suffix = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname.replace(/\/+$/, "") : "";
    return `${parsed.protocol}//${parsed.host}${suffix}`;
  } catch {
    return "[адрес скрыт]";
  }
}

/** GET с таймаутом; готовностью считаем только HTTP 2xx. */
export async function checkUrl(fetchImpl, url, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { signal: controller.signal });
    if (response?.ok === false) return false;
    const status = Number(response?.status);
    return Number.isFinite(status) ? status >= 200 && status < 300 : Boolean(response?.ok);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Проверка обоих локальных адресов. Установщик ничего не запускает и не
 * завершает: он только сообщает, отвечают ли уже работающие сервисы.
 */
export async function probeLocal({
  fetchImpl = globalThis.fetch,
  apiUrl = ENDPOINTS.localApi,
  webUrl = ENDPOINTS.localWeb,
  timeoutMs = DEFAULT_TIMEOUT_MS
} = {}) {
  const apiHealth = healthUrl(apiUrl);
  const webHealth = webHealthUrl(webUrl);
  const [apiOk, webOk] = await Promise.all([
    checkUrl(fetchImpl, apiHealth, timeoutMs),
    checkUrl(fetchImpl, webHealth, timeoutMs)
  ]);
  return { apiOk, webOk, apiHealth, webHealth };
}

/** Причины недоступности для понятного сообщения об ошибке. */
export function describeProbe(probe, { apiUrl = ENDPOINTS.localApi, webUrl = ENDPOINTS.localWeb } = {}) {
  const lines = [];
  lines.push(`API ${safeLogUrl(healthUrl(apiUrl))}: ${probe.apiOk ? "отвечает" : "не отвечает"}`);
  lines.push(`веб-хост ${safeLogUrl(webHealthUrl(webUrl))}: ${probe.webOk ? "отвечает" : "не отвечает"}`);
  return lines;
}
