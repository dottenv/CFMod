/**
 * Публичные URL читаются из installer.local.json.
 * Если установщик не успел записать верхнеуровневые поля, адреса берутся из
 * сохранённых результатов шагов cloudpub. Когда и их нет, последний шанс —
 * shared/local-web-url.json уже распакованного расширения: сервер запущен,
 * а конфиг могли обновить после его старта.
 * Отсутствующий или повреждённый файл даёт пустые строки и не ломает сервер.
 * Никаких токенов и секретов из локального конфигуратора наружу не отдаём.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const INSTALLER_CONFIG_FILE = path.join(APP_DIR, "installer.local.json");
export const EXTENSION_CONFIG_RELATIVE = path.join("shared", "local-web-url.json");
export const EMPTY_PUBLIC_URLS = Object.freeze({ apiPublicUrl: "", webClientPublicUrl: "" });

/** Объект без массивов — безопасная проверка формы вложенных значений JSON. */
function objectValue(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

/** Принимаем только корректный абсолютный https URL без учётных данных. */
function httpsUrl(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  const raw = value.trim();
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" || !parsed.hostname) return "";
    if (parsed.username || parsed.password) return "";
    return raw;
  } catch {
    return "";
  }
}

/** Достаём первый корректный публичный https-URL из вывода clo. */
function extractPublicUrl(text) {
  const clean = String(text ?? "").replace(/\u001b\[[0-9;]*m/g, "");
  const matches = clean.match(/https:\/\/[^\s"'<>]+/g) ?? [];
  for (const raw of matches) {
    try {
      const url = new URL(raw.replace(/[.,;)\]]+$/, ""));
      if (
        url.protocol !== "https:" ||
        !url.hostname ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      ) {
        continue;
      }
      return url.origin + url.pathname.replace(/\/+$/, "");
    } catch {
      continue;
    }
  }
  return "";
}

/**
 * Локальная копия разбора результата шага: сервер не должен зависеть от installer.
 * Старые версии писали сырой результат runner (stdout/stderr), новые — `{ url }`.
 */
function publicUrlFromStep(value) {
  if (typeof value === "string") return extractPublicUrl(value);
  const step = objectValue(value);
  if (!step) return "";
  for (const key of ["url", "publicUrl"]) {
    if (typeof step[key] === "string") {
      const direct = extractPublicUrl(step[key]);
      if (direct) return direct;
    }
  }
  return extractPublicUrl(`${step.stdout ?? ""}\n${step.stderr ?? ""}`);
}

function stepValue(steps, name) {
  if (!steps) return undefined;
  const entry = steps[name];
  const step = objectValue(entry);
  return step && "value" in step ? step.value : entry;
}

/** Конфиг расширения — только два публичных адреса, без токена. */
function readExtensionPublicUrls(extensionDir) {
  const dir = typeof extensionDir === "string" ? extensionDir.trim() : "";
  if (!dir) return { ...EMPTY_PUBLIC_URLS };
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path.join(dir, EXTENSION_CONFIG_RELATIVE), "utf8"));
  } catch {
    return { ...EMPTY_PUBLIC_URLS };
  }
  const config = objectValue(parsed);
  if (!config) return { ...EMPTY_PUBLIC_URLS };
  return {
    apiPublicUrl: httpsUrl(config.apiPublicUrl),
    webClientPublicUrl: httpsUrl(config.webClientPublicUrl)
  };
}

/** Путь к расширению: явный аргумент важнее поля extensionDir в конфиге. */
function resolveExtensionDir(root, provided) {
  const explicit = typeof provided === "string" ? provided.trim() : "";
  if (explicit) return explicit;
  return typeof root?.extensionDir === "string" ? root.extensionDir.trim() : "";
}

/**
 * @param {string} [file] installer.local.json
 * @param {{extensionDir?: string, fallback?: {apiPublicUrl?: string, webClientPublicUrl?: string}}} [options]
 *   fallback используется только если installer.local.json отсутствует или битый:
 *   пустой, но валидный конфиг считается актуальным.
 */
export function readPublicUrls(file = INSTALLER_CONFIG_FILE, options = {}) {
  let parsed;
  let found = false;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
    found = true;
  } catch {
    parsed = null;
  }
  const root = objectValue(parsed);
  if (!found || !root) {
    const fallback = objectValue(options.fallback);
    if (!fallback) return { ...EMPTY_PUBLIC_URLS };
    return {
      apiPublicUrl: httpsUrl(fallback.apiPublicUrl),
      webClientPublicUrl: httpsUrl(fallback.webClientPublicUrl)
    };
  }

  const cloudpub = objectValue(root.cloudpub);
  const steps = objectValue(root.steps);
  const urls = {
    apiPublicUrl:
      httpsUrl(cloudpub?.apiPublicUrl) ||
      publicUrlFromStep(stepValue(steps, "cloudpub-register")) ||
      publicUrlFromStep(stepValue(steps, "cloudpub-publish-api")),
    webClientPublicUrl:
      httpsUrl(cloudpub?.webClientPublicUrl) ||
      publicUrlFromStep(stepValue(steps, "cloudpub-register-web")) ||
      publicUrlFromStep(stepValue(steps, "cloudpub-publish-web"))
  };

  if (urls.apiPublicUrl && urls.webClientPublicUrl) return urls;

  // Конфиг расширения мог обновиться, пока сервер уже работает.
  const extension = readExtensionPublicUrls(resolveExtensionDir(root, options.extensionDir));
  return {
    apiPublicUrl: urls.apiPublicUrl || extension.apiPublicUrl,
    webClientPublicUrl: urls.webClientPublicUrl || extension.webClientPublicUrl
  };
}
