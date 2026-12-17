/**
 * Единая точка чтения публичных адресов и токена локального API, которые
 * записывает инсталлятор cfmod-local. Файл shared/local-web-url.json —
 * единственный источник apiPublicUrl / webClientPublicUrl / extensionApiToken.
 *
 * Чистый ESM-модуль: сам не вызывает chrome API и не знает, откуда берётся
 * fetch — зависимости передаются аргументами. Service worker читает конфиг
 * через chrome.runtime.getURL(WEB_LOGIN_CONFIG_PATH).
 */

export const LOCAL_CONFIG_PATH = "shared/local-web-url.json";

/** Только публичный HTTPS без учётных данных, запроса и фрагмента. */
export function normalizePublicHttpsUrl(value) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return "";
  let url;
  try {
    url = new URL(raw);
  } catch (_) {
    return "";
  }
  if (url.protocol !== "https:" || !url.hostname) return "";
  if (url.username || url.password || url.search || url.hash) return "";
  return url.toString().replace(/\/+$/, "");
}

const MAX_API_TOKEN_LENGTH = 200;

/**
 * Секрет локального API: только строка без пробелов и контрольных символов,
 * не длиннее 200 символов. Пустое значение — штатный режим без Bearer.
 * Токен не логируется и не попадает в сообщения content ↔ background.
 */
export function normalizeExtensionApiToken(value) {
  if (typeof value !== "string") return "";
  const raw = value.trim();
  if (!raw || raw.length > MAX_API_TOKEN_LENGTH) return "";
  if (/[\u0000-\u0020\u007f-\u009f\s]/.test(raw)) return "";
  return raw;
}

/** Пустой конфиг = штатный режим «только локальная работа». */
export function normalizeLocalConfig(value) {
  const src = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  return {
    apiPublicUrl: normalizePublicHttpsUrl(src.apiPublicUrl),
    webClientPublicUrl: normalizePublicHttpsUrl(src.webClientPublicUrl),
    extensionApiToken: normalizeExtensionApiToken(src.extensionApiToken)
  };
}

/**
 * Прочитать конфиг инсталлятора. Ошибки чтения и некорректные адреса
 * превращаются в пустой конфиг: пользователь продолжает работать локально,
 * без ошибок и частых повторов.
 */
export async function readLocalConfig({ fetchImpl, configUrl } = {}) {
  if (typeof fetchImpl !== "function" || typeof configUrl !== "string" || !configUrl) {
    return normalizeLocalConfig(null);
  }
  try {
    const response = await fetchImpl(configUrl, { cache: "no-store" });
    if (!response || !response.ok) return normalizeLocalConfig(null);
    return normalizeLocalConfig(await response.json());
  } catch (_) {
    return normalizeLocalConfig(null);
  }
}
