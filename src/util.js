/** Общие утилиты: Only-safe логирование, разбор JSON, хеширование, ответы. */
import { createHash, randomUUID } from "node:crypto";

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

export const newId = () => randomUUID();
export const nowIso = (ms = Date.now()) => new Date(ms).toISOString();

const LOCAL_HOSTNAMES = new Set(["127.0.0.1", "localhost", "::1"]);

/** Локальный Host из заголовка запроса: имя хоста с любым портом или без него. */
export function isLocalHostHeader(value) {
  if (typeof value !== "string") return false;
  const raw = value.trim().toLowerCase();
  if (!raw || /[\s/@?#\\]/.test(raw)) return false;
  if (raw.startsWith("[")) {
    const end = raw.indexOf("]");
    if (end < 0) return false;
    const hostname = raw.slice(1, end);
    const rest = raw.slice(end + 1);
    if (rest && !/^:\d+$/.test(rest)) return false;
    return LOCAL_HOSTNAMES.has(hostname);
  }
  const match = /^([^:]+)(?::(\d+))?$/.exec(raw);
  return Boolean(match && LOCAL_HOSTNAMES.has(match[1]));
}

export function toMs(value) {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

/** Хеш с доменным префиксом: в хранилище не попадают исходные идентификаторы. */
export function hashValue(prefix, value) {
  return createHash("sha256")
    .update(prefix)
    .update("\u0000")
    .update(String(value))
    .digest("hex");
}

export function sendJson(res, status, body) {
  if (res.writableEnded) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload)
  });
  res.end(payload);
}

export async function readJson(req, { maxBytes = 2 * 1024 * 1024 } = {}) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new HttpError(413, "Слишком большой запрос");
    chunks.push(chunk);
  }
  if (total === 0) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("not object");
    }
    return parsed;
  } catch {
    throw new HttpError(400, "Некорректный JSON");
  }
}

/** Разрешённые поля лога: никаких заголовков, текстов задач, токенов и идентификаторов. */
const LOG_KEYS = ["event", "status", "code", "revision", "size", "count", "version", "type"];

export function safeLog(logger, event, fields = {}) {
  const safe = { event };
  for (const key of LOG_KEYS) {
    if (key !== "event" && fields[key] !== undefined) safe[key] = fields[key];
  }
  try {
    logger(safe);
  } catch {
    /* логирование никогда не должно ломать запрос */
  }
}
