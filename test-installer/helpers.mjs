import path from "node:path";
import { fileURLToPath } from "node:url";
import { CRX_FILE } from "../installer/lib/constants.js";

export const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const installerLib = path.join(projectRoot, "installer", "lib");

/** Минимальный UI для тестов: ничего не печатает, вызовы безопасны. */
export function fakeUi() {
  const lines = [];
  const push = (prefix) => (text) => lines.push(`${prefix}${text}`);
  return {
    lines,
    banner: () => {},
    step: (n, total, title) => lines.push(`[${n}/${total}] ${title}`),
    ok: push("ok: "),
    warn: push("warn: "),
    error: push("error: "),
    info: push("info: "),
    detail: push("detail: "),
    debug: () => {},
    blank: () => {},
    summary: (items) => lines.push(...items.map((item) => `summary: ${item}`))
  };
}

/** Prompter-заглушка: значения по умолчанию, без ввода. */
export function fakePrompter({ secretValue = "", confirmValue = true } = {}) {
  return {
    interactive: false,
    async ask(_message, { defaultValue = "" } = {}) {
      return defaultValue;
    },
    async confirm() {
      return confirmValue;
    },
    close() {}
  };
}

/** Транспорт, который отвечает заданным статусом на любой URL. */
export function transportWithHealth({ apiOk = true, webOk = true } = {}) {
  return {
    async get(url) {
      const isApi = String(url).includes("/api/health");
      const isWeb = String(url).includes("/manifest.webmanifest");
      const ok = isApi ? apiOk : isWeb ? webOk : true;
      return { ok, status: ok ? 200 : 503, text: async () => "", arrayBuffer: async () => new ArrayBuffer(0) };
    },
    async getText() {
      return "";
    },
    async getBuffer() {
      return Buffer.alloc(0);
    }
  };
}

/** io, который считает CRX существующим и запрещает любые реальные действия. */
export function preflightIo() {
  const writes = [];
  return {
    writes,
    async stat(file) {
      if (String(file).endsWith(CRX_FILE)) return { isFile: () => true, isDirectory: () => false };
      const error = new Error("ENOENT");
      error.code = "ENOENT";
      throw error;
    },
    async readFile() {
      throw new Error("readFile не должен вызываться до проверки сервисов");
    },
    async writeFile(file) {
      writes.push(String(file));
      throw new Error("writeFile не должен вызываться до проверки сервисов");
    },
    async mkdir() {},
    async rm() {},
    async rename() {},
    async readdir() {
      return [];
    },
    async access() {
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    },
    async isTty() {
      return false;
    }
  };
}
