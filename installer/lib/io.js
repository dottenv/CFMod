import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import { REDACTED } from "./constants.js";

const MAX_CAPTURE = 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;

function truncate(value) {
  const text = String(value ?? "");
  return text.length > MAX_CAPTURE ? `${text.slice(0, MAX_CAPTURE)}\n[усечено]` : text;
}

/** Маскировка известных секретов и типовых шаблонов в любом выводе. */
export function redact(text, secrets = []) {
  let result = String(text ?? "");
  for (const secret of secrets) {
    const value = String(secret ?? "");
    if (value.length > 0) result = result.split(value).join(REDACTED);
  }
  return result
    .replace(/(--(?:token|password|passwd|secret|key)\s*=\s*)([^\s]+)/gi, `$1${REDACTED}`)
    .replace(/(\b(?:token|password|passwd|secret)\s*[:=]\s*)([^\s,;]+)/gi, `$1${REDACTED}`)
    .replace(/(Bearer\s+)[^\s]+/gi, `$1${REDACTED}`)
    .replace(/(CLOUDPUB_TOKEN\s*=\s*)([^\s]+)/gi, `$1${REDACTED}`);
}

/** Команда для лога: аргументы-секреты заменяются маской. */
export function formatCommand({ command, args = [], secrets = [] }) {
  return [command, ...args].map((part) => {
    const value = String(part ?? "");
    if (secrets.some((secret) => String(secret ?? "").length > 0 && value.includes(String(secret)))) {
      return REDACTED;
    }
    return redact(value, secrets);
  }).join(" ");
}

/**
 * Выполнение внешних команд без shell: spawn получает массив аргументов напрямую.
 * Массив secrets живёт по ссылке — токен можно добавить после создания runner.
 */
export function createRunner({ io, secrets = [], onLog = () => {}, dryRun = false }) {
  async function run({ command, args = [], cwd, env, label = "", secrets: extraSecrets = [], timeoutMs }) {
    const allSecrets = [...secrets, ...extraSecrets];
    onLog(`> ${formatCommand({ command, args, secrets: allSecrets })}`);
    if (dryRun) return { dryRun: true, code: 0, stdout: "", stderr: "" };
    const result = await io.exec({ command, args, cwd, env, timeoutMs });
    if (result.code !== 0) {
      const details = redact(
        [result.stderr, result.stdout].filter((part) => String(part ?? "").trim()).join("\n") || "без вывода",
        allSecrets
      );
      throw new Error(`${label || command}: завершилось с кодом ${result.code}: ${details}`);
    }
    return result;
  }
  return {
    run,
    redact: (text, extra = []) => redact(text, [...secrets, ...extra])
  };
}

/** Реальная файловая система и запуск процессов. Все операции подменяемы в тестах. */
export function createIo() {
  return {
    readFile: (file, options) => fs.readFile(file, options),
    writeFile: (file, data, options) => fs.writeFile(file, data, options),
    mkdir: (dir, options) => fs.mkdir(dir, options),
    rm: (target, options) => fs.rm(target, options),
    rename: (from, to) => fs.rename(from, to),
    stat: (target) => fs.stat(target),
    lstat: (target) => fs.lstat(target),
    readdir: (dir, options) => fs.readdir(dir, options),
    chmod: (file, mode) => fs.chmod(file, mode),
    access: (file) => fs.access(file),
    realpath: (file) => fs.realpath(file),
    isTty: () => Boolean(process.stdin.isTTY && process.stdout.isTTY),
    exec: ({ command, args = [], cwd, env, timeoutMs = DEFAULT_TIMEOUT_MS }) =>
      new Promise((resolve, reject) => {
        const child = spawn(command, args, {
          cwd,
          env: env ? { ...process.env, ...env } : process.env,
          windowsHide: true,
          shell: false
        });
        let stdout = "";
        let stderr = "";
        child.stdout?.setEncoding("utf8");
        child.stderr?.setEncoding("utf8");
        child.stdout?.on("data", (chunk) => { stdout = truncate(stdout + chunk); });
        child.stderr?.on("data", (chunk) => { stderr = truncate(stderr + chunk); });
        const timer = setTimeout(() => child.kill(), timeoutMs);
        child.on("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.on("close", (code) => {
          clearTimeout(timer);
          resolve({ code: code ?? 1, stdout, stderr });
        });
      })
  };
}

/** Файл существует и является обычным файлом. */
export async function isFile(io, file) {
  try {
    const info = await io.stat(file);
    return Boolean(info?.isFile?.() ?? true);
  } catch {
    return false;
  }
}

/** Каталог существует. */
export async function isDirectory(io, dir) {
  try {
    const info = await io.stat(dir);
    return Boolean(info?.isDirectory?.() ?? true);
  } catch {
    return false;
  }
}

/** Сетевой транспорт: только реальный запуск, в тестах подменяется. */
export function createTransport() {
  return {
    get: (url, options) => fetch(url, options),
    async getText(url) {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Не удалось загрузить манифест: HTTP ${response.status}`);
      return response.text();
    },
    async getBuffer(url) {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Не удалось загрузить архив: HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    }
  };
}
