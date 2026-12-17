import path from "node:path";
import { randomBytes } from "node:crypto";
import { LOCAL_WEB_URL_RELATIVE_PATH } from "./constants.js";
import { assertSafePublicUrl } from "./config.js";

/** В файл попадают только корректные публичные HTTPS-адреса или пустая строка. */
function publicOrEmpty(value) {
  try {
    return assertSafePublicUrl(value);
  } catch {
    return "";
  }
}

/** Стойкий секрет для Authorization: Bearer локального API. */
export function newExtensionApiToken() {
  return randomBytes(32).toString("base64url");
}

async function readExisting(io, file) {
  try {
    return await io.readFile(file, "utf8");
  } catch {
    return "";
  }
}

function tokenFromText(text) {
  try {
    const parsed = JSON.parse(text);
    return typeof parsed?.extensionApiToken === "string" && parsed.extensionApiToken
      ? parsed.extensionApiToken
      : "";
  } catch {
    return "";
  }
}

/**
 * Токен не перегенерируется, если файл расширения уже содержит его:
 * повторный запуск установки сохраняет рабочий секрет.
 */
export async function resolveExtensionApiToken({
  extensionDir,
  io,
  extensionApiToken = "",
  apiPublicUrl = "",
  webClientPublicUrl = "",
  existing = null
} = {}) {
  let text = existing;
  if (text === null) {
    const dir = path.resolve(String(extensionDir ?? ""));
    if (!dir) return "";
    text = await readExisting(io, path.join(dir, LOCAL_WEB_URL_RELATIVE_PATH));
  }
  const previous = tokenFromText(text);
  if (previous) return previous;
  if (typeof extensionApiToken === "string" && extensionApiToken) return extensionApiToken;
  if (!publicOrEmpty(apiPublicUrl) && !publicOrEmpty(webClientPublicUrl)) return "";
  return newExtensionApiToken();
}

/**
 * Идемпотентная atomic-запись: сначала TMP рядом с файлом, затем rename.
 * Существующий файл заменяется ровно тремя полями.
 */
export async function writeExtensionUrls({
  extensionDir,
  apiPublicUrl = "",
  webClientPublicUrl = "",
  extensionApiToken,
  io,
  onLog = () => {}
}) {
  const dir = path.resolve(String(extensionDir ?? ""));
  if (!dir) throw new Error("Не указан путь к распакованному расширению CFMod");

  const web = publicOrEmpty(webClientPublicUrl);
  const api = publicOrEmpty(apiPublicUrl);
  const file = path.join(dir, LOCAL_WEB_URL_RELATIVE_PATH);
  const existing = await readExisting(io, file);
  const token = await resolveExtensionApiToken({
    extensionDir: dir,
    io,
    extensionApiToken,
    apiPublicUrl: api,
    webClientPublicUrl: web,
    existing
  });
  const payload = {
    webClientPublicUrl: web,
    apiPublicUrl: api,
    extensionApiToken: token
  };
  const text = JSON.stringify(payload);

  if (existing === text) {
    return { file, payload, written: false, skipped: true };
  }

  await io.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp-${randomBytes(6).toString("hex")}`;
  try {
    await io.writeFile(temp, text, { mode: 0o600 });
    await io.rename(temp, file);
  } catch (error) {
    await io.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
  onLog(`Публичные адреса расширения: ${file}`);
  return { file, payload, written: true, skipped: false };
}

/** Проверка manifest.json распакованного расширения. */
export async function assertExtensionManifest(extensionDir, io) {
  const manifestPath = path.join(path.resolve(String(extensionDir)), "manifest.json");
  let manifest;
  try {
    manifest = JSON.parse(await io.readFile(manifestPath, "utf8"));
  } catch {
    throw new Error("В указанной папке нет корректного manifest.json расширения CFMod");
  }
  if (manifest?.manifest_version !== 3) {
    throw new Error("manifest.json расширения должен иметь manifest_version 3");
  }
  if (typeof manifest?.version !== "string" || !manifest.version) {
    throw new Error("В manifest.json расширения отсутствует version");
  }
  return manifest;
}
