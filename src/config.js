/**
 * Конфигурация автономного локального сервера cfmod-local.
 * Адреса, решения и лимиты приходят из локального ./constants.js.
 * Переменные окружения задают путь данных, порт, каталог расширения и флаги.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ENDPOINTS, CLOUDPUB, DECISIONS, LIMITS } from "./constants.js";
import { readExtensionApiToken } from "./extension-token.js";
import { readPublicUrls } from "./public-urls.js";

/** Корень cfmod-local (каталог, содержащий этот src/). */
export const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const packageJson = JSON.parse(readFileSync(path.join(APP_DIR, "package.json"), "utf8"));

function envInt(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

const localUrl = new URL(ENDPOINTS.localApi);
const envExtensionDir = process.env.CFMOD_EXTENSION_DIR
  ? path.resolve(process.env.CFMOD_EXTENSION_DIR)
  : "";
const installerConfigFile = process.env.CFMOD_INSTALLER_CONFIG
  ? path.resolve(process.env.CFMOD_INSTALLER_CONFIG)
  : path.join(APP_DIR, "installer.local.json");

export const config = Object.freeze({
  service: "cfmod-local",
  version: packageJson.version,
  host: process.env.CFMOD_LOCAL_HOST || "127.0.0.1",
  port: envInt("CFMOD_LOCAL_PORT", Number(localUrl.port) || 8100),
  dataFile: process.env.CFMOD_DATA_FILE
    ? path.resolve(process.env.CFMOD_DATA_FILE)
    : path.join(APP_DIR, "data", "state.json"),
  /** Каталог распакованного расширения задаёт установщик; по умолчанию обновления не применяются. */
  extensionDir: envExtensionDir,
  installedVersion: process.env.CFMOD_EXTENSION_VERSION || "",
  /**
   *Bearer для расширения: env имеет приоритет, иначе токен читается из конфига
   * расширения, который записал инсталлятор. Пустая строка — Bearer выключен.
   */
  extensionApiToken: process.env.CFMOD_EXT_TOKEN || readExtensionApiToken({ extensionDir: envExtensionDir }),
  /** В разработке и тестах реальные исходящие вызовы отключены. */
  mainPollEnabled: process.env.CFMOD_MAIN_POLL === "1",
  mainPollIntervalMs: envInt("CFMOD_MAIN_POLL_MS", 60_000),
  outboxEnabled: process.env.CFMOD_OUTBOX === "1",
  outboxIntervalMs: envInt("CFMOD_OUTBOX_MS", 5_000),
  mainBaseUrl: ENDPOINTS.mainApiPublic,
  /** Публичные адреса приходят из installer.local.json, а не из констант. */
  publicUrlsFile: installerConfigFile,
  publicUrls: readPublicUrls(installerConfigFile, { extensionDir: envExtensionDir }),
  endpoints: ENDPOINTS,
  cloudpub: CLOUDPUB,
  decisions: DECISIONS,
  limits: LIMITS
});
