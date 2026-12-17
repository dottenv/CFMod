import os from "node:os";
import path from "node:path";

/**
 * Файл конфигурации CloudPub CLI. Сюда вписывается ключ API:
 * `token = "<ключ из кабинета CloudPub>"`.
 */
export function cloudpubConfigPath({
  platform = process.platform,
  env = process.env,
  home = os.homedir()
} = {}) {
  // Сепараторы берём от проверяемой платформы, чтобы функцию можно было
  // протестировать под любой ОС.
  const p = platform === "win32" ? path.win32 : path.posix;
  if (platform === "win32") {
    const appData = String(env.APPDATA ?? "").trim() || p.join(home, "AppData", "Roaming");
    return p.join(appData, "cloudpub", "client.toml");
  }
  if (platform === "darwin") {
    return p.join(home, "Library", "Application Support", "cloudpub", "client.toml");
  }
  const configHome = String(env.XDG_CONFIG_HOME ?? "").trim() || p.join(home, ".config");
  return p.join(configHome, "cloudpub", "client.toml");
}

/** Все команды clo идут через runner: без shell и с маскировкой секретов. */
export function createCloudPub({ runner, executable }) {
  const call = (args, label, secrets = []) =>
    runner.run({ command: executable, args, label, secrets });

  /**
   * `clo register http <port>` идемпотентен по своей природе: повторный вызов
   * может завершиться ненулевым кодом «уже зарегистрирован», но в выводе всё
   * равно остаётся рабочий https-URL. Такой результат считаем успешным.
   */
  async function registerPort(port, { label = "clo register http" } = {}) {
    const args = ["register", "http", String(port)];
    let result;
    try {
      result = await call(args, label);
    } catch (error) {
      const text = [error?.message, error?.stdout, error?.stderr]
        .filter((part) => Boolean(part))
        .join("\n");
      const url = extractPublicUrl(text);
      if (!url) throw error;
      return {
        code: Number(error?.code ?? 1) || 1,
        stdout: String(error?.stdout ?? ""),
        stderr: String(error?.stderr ?? ""),
        url,
        alreadyRegistered: true
      };
    }

    const text = `${result?.stdout ?? ""}\n${result?.stderr ?? ""}`;
    const url = extractPublicUrl(text);
    if (Number(result?.code ?? 0) !== 0 && !url) {
      throw new Error(`${label}: завершилось с кодом ${result.code}: ${text.trim() || "без вывода"}`);
    }
    return { ...result, ...(url ? { url } : {}) };
  }

  /** Актуальный список туннелей: ровно `clo ls`, без токена в аргументах. */
  async function list() {
    const result = await call(["ls"], "clo ls");
    const text = `${result?.stdout ?? ""}\n${result?.stderr ?? ""}`;
    return { ...result, services: parseServiceList(text) };
  }

  /** Есть ли рабочий токен: `clo ls` не печатает секрет и падает без токена. */
  async function isAuthorized() {
    try {
      await list();
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Проверка после сохранения токена: сервер мог отклонить ключ
   * («Неверный ключ API»), и молча продолжать установку нельзя.
   */
  async function verifyToken() {
    try {
      await list();
      return { ok: true };
    } catch (error) {
      const text = String(error?.message ?? error ?? "");
      const invalid = /ключ API|auth|unauthorized|401|403/i.test(text);
      return {
        ok: false,
        invalid,
        error: invalid
          ? "CloudPub отклонил ключ API. Возьмите актуальный ключ в личном кабинете CloudPub и повторите установку."
          : `CloudPub недоступен: ${text || "нет ответа"}`
      };
    }
  }

  return {
    setToken(token) {
      return call(["set", "token", token], "clo set token", [token]);
    },
    list,
    ls: list,
    isAuthorized,
    verifyToken,
    register(port) {
      return registerPort(port);
    },
    registerPort,
    registerWeb(port) {
      return registerPort(port, { label: "clo register web" });
    },
    publishApi(port) {
      return call(["publish", "http", String(port)], "clo publish api");
    },
    publishWeb({ port }) {
      return call(["publish", "http", String(port)], "clo publish web");
    },
    service(action) {
      return call(["service", action], `clo service ${action}`);
    }
  };
}

const SERVICE_LINE = /^\s*(\S+)\s+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s+http:\/\/localhost:(\d{1,5})\s*->\s*(https:\/\/[^\s"'<>]+)\s*$/i;

/**
 * Разбор вывода `clo ls`:
 * `<status> <guid> http://localhost:<port> -> https://<host>.cloudpub.ru[:443]`.
 */
export function parseServiceList(text, { allowedSuffix = "" } = {}) {
  const clean = String(text ?? "").replace(/\u001b\[[0-9;]*m/g, "");
  const services = [];
  for (const line of clean.split(/\r?\n/)) {
    const match = SERVICE_LINE.exec(line);
    if (!match) continue;
    const [, status, guid, rawPort, rawUrl] = match;
    const port = Number(rawPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    let url;
    try {
      url = new URL(rawUrl.replace(/[.,;)\]]+$/, ""));
    } catch {
      continue;
    }
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) continue;
    if (url.pathname !== "/" && url.pathname !== "") continue;
    if (allowedSuffix && !url.hostname.endsWith(allowedSuffix)) continue;
    services.push({ status, guid: guid.toLowerCase(), port, url: url.origin });
  }
  return services;
}

/** Достаём первый корректный публичный https-URL из вывода clo. */
export function extractPublicUrl(text, { allowedSuffix = "" } = {}) {
  const clean = String(text ?? "").replace(/\u001b\[[0-9;]*m/g, "");
  const matches = clean.match(/https:\/\/[^\s"'<>]+/g) ?? [];
  for (const raw of matches) {
    try {
      const url = new URL(raw.replace(/[.,;)\]]+$/, ""));
      if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) continue;
      if (allowedSuffix && !url.hostname.endsWith(allowedSuffix)) continue;
      return url.origin + url.pathname.replace(/\/+$/, "");
    } catch {
      continue;
    }
  }
  return "";
}

/** Публичный URL из значения сохранённого шага (url/stdout/публичное поле). */
export function publicUrlFromStep(value) {
  if (!value || typeof value !== "object") return "";
  const direct = typeof value.url === "string"
    ? value.url
    : typeof value.publicUrl === "string" ? value.publicUrl : "";
  if (direct) return extractPublicUrl(direct) || "";
  if (typeof value.stdout === "string") return extractPublicUrl(value.stdout);
  return "";
}
