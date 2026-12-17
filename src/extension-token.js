/**
 * Токен расширения для локального API.
 *
 * Инсталлятор кладёт его в shared/local-web-url.json alongside с публичными
 * адресами. Сервер читает тот же файл при старте: второго источника правды
 * не нужно, а секрет не попадает ни в state.json, ни в логи, ни в ответы API.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const INSTALLER_CONFIG_FILE = path.join(APP_DIR, "installer.local.json");
export const MAX_TOKEN_LENGTH = 200;

function objectValue(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function readJson(file) {
  try {
    return objectValue(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return null;
  }
}

/** Пустые, слишком длинные и значения с управляющими символами не принимаем. */
export function cleanExtensionToken(value) {
  if (typeof value !== "string") return "";
  const token = value.trim();
  if (!token || token.length > MAX_TOKEN_LENGTH) return "";
  if (/[\u0000-\u001f\u007f]/.test(token)) return "";
  return token;
}

/**
 * @param {{installerFile?: string, extensionDir?: string, configFile?: string}} options
 * @returns {string} пустая строка, если токен не настроен
 */
export function readExtensionApiToken({
  installerFile = INSTALLER_CONFIG_FILE,
  extensionDir = "",
  configFile
} = {}) {
  const installer = readJson(installerFile);
  const configuredDir =
    extensionDir || (typeof installer?.extensionDir === "string" ? installer.extensionDir.trim() : "");
  // Явно переданный пустой configFile означает «файла нет» и не включает fallback.
  const file = configFile !== undefined
    ? configFile
    : configuredDir ? path.join(configuredDir, "shared", "local-web-url.json") : "";
  if (!file) return "";
  return cleanExtensionToken(readJson(file)?.extensionApiToken);
}
