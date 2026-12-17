import path from "node:path";
import { randomBytes } from "node:crypto";

/** Любые ключи, похожие на секрет, запрещены в локальном конфиге. */
const FORBIDDEN_KEY = /(?:secret|token|password|passwd|pwd|jwt|credential|authorization|cookie|install_?id|integration_?key|provided_?key|api_?key|crmfix)/i;

export function defaultConfig() {
  return {
    version: 1,
    extensionDir: "",
    aclEmail: "",
    cloudpub: {
      apiPublicUrl: "",
      webClientPublicUrl: ""
    },
    steps: {}
  };
}

/** Публичный URL: только https, без учётных данных, параметров и фрагмента. */
export function assertSafePublicUrl(value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error("Публичный URL некорректен");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("Публичный URL содержит недопустимые компоненты");
  }
  return url.origin + url.pathname.replace(/\/+$/, "");
}

function assertNoSecretKeys(value, label = "конфиг") {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoSecretKeys(item, `${label}[${index}]`));
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, nested] of Object.entries(value)) {
    if (FORBIDDEN_KEY.test(key)) {
      throw new Error(`Попытка сохранить секрет в local config запрещена: ${label}.${key}`);
    }
    assertNoSecretKeys(nested, `${label}.${key}`);
  }
}

function sanitizeValue(value, label) {
  assertNoSecretKeys(value, label);
  if (value === null || ["string", "number", "boolean"].includes(typeof value)) return value;
  if (Array.isArray(value)) return value.map((item, index) => sanitizeValue(item, `${label}[${index}]`));
  if (typeof value === "object") {
    const result = {};
    for (const [key, nested] of Object.entries(value)) {
      result[key] = sanitizeValue(nested, `${label}.${key}`);
    }
    return result;
  }
  throw new Error(`Неподдерживаемое значение в local config: ${label}`);
}

/** Конфигурация хранит только пути, URL и значения шагов. Секреты запрещены. */
export function sanitizeConfig(value) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  assertNoSecretKeys(source, "local config");

  const result = defaultConfig();
  if (Number.isInteger(source.version) && source.version > 0) result.version = source.version;
  if (typeof source.extensionDir === "string") result.extensionDir = source.extensionDir;
  if (typeof source.aclEmail === "string") result.aclEmail = source.aclEmail;

  result.cloudpub.apiPublicUrl = assertSafePublicUrl(source.cloudpub?.apiPublicUrl);
  result.cloudpub.webClientPublicUrl = assertSafePublicUrl(source.cloudpub?.webClientPublicUrl);

  const steps = source.steps && typeof source.steps === "object" && !Array.isArray(source.steps)
    ? source.steps
    : {};
  for (const [name, state] of Object.entries(steps)) {
    if (!state || typeof state !== "object" || Array.isArray(state)) continue;
    result.steps[name] = {
      status: state.status === "done" ? "done" : "failed",
      at: typeof state.at === "string" ? state.at : "",
      ...(Object.prototype.hasOwnProperty.call(state, "value")
        ? { value: sanitizeValue(state.value, `steps.${name}.value`) }
        : {})
    };
  }
  return result;
}

export async function readConfig({ configPath, io }) {
  let raw;
  try {
    raw = await io.readFile(configPath, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return defaultConfig();
    throw error;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Файл ${path.basename(configPath)} повреждён`);
  }
  return sanitizeConfig(parsed);
}

/** Атомарная запись конфига с ограниченными правами доступа. */
export async function writeConfig({ configPath, config, io }) {
  const clean = sanitizeConfig(config);
  await io.mkdir(path.dirname(configPath), { recursive: true });
  const temp = `${configPath}.tmp-${randomBytes(6).toString("hex")}`;
  try {
    await io.writeFile(temp, `${JSON.stringify(clean, null, 2)}\n`, { mode: 0o600 });
    await io.rename(temp, configPath);
  } catch (error) {
    await io.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
  return clean;
}
