/** Общие тестовые помощники. Реальные внешние вызовы не выполняются. */
import http from "node:http";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../src/storage.js";

export async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cfmod-local-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }).catch(() => {}));
  return dir;
}

export async function tempStore(t, deviceId) {
  const dir = await tempDir(t);
  return createStore({ file: path.join(dir, "state.json"), deviceId });
}

export function makeTask(overrides = {}) {
  return {
    id: "task-a",
    title: "Проверка",
    notes: "",
    kind: "system",
    status: "todo",
    priority: "normal",
    dueAt: null,
    checklist: [],
    orderRef: null,
    source: "web",
    planKey: null,
    syncHash: null,
    syncUpdatedAt: null,
    assignee: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    deleted: false,
    ...overrides
  };
}

export function makeChange(overrides = {}) {
  return {
    op: "upsert",
    clientId: "client-a",
    clientUpdatedAt: "2026-01-01T00:00:01.000Z",
    task: makeTask(),
    ...overrides
  };
}

export function emptyDraft() {
  return {
    revision: 0,
    tasks: {},
    appliedClients: {},
    lastSyncAt: null
  };
}

export function mockFetch(handler) {
  return async (url, init) => handler(String(url), init);
}

/** Прямой запрос к локальному тестовому серверу с возможностью подменить Host. */
export function httpRequest(base, requestPath, { method = "GET", host, headers = {}, body } = {}) {
  const url = new URL(base);
  const payload = body === undefined ? "" : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        method,
        path: requestPath,
        headers: {
          ...(host ? { host } : {}),
          ...(payload
            ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) }
            : {}),
          ...headers
        }
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          let parsed = null;
          try {
            parsed = raw ? JSON.parse(raw) : null;
          } catch {
            parsed = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, raw, body: parsed });
        });
      }
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

export function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    body: new Blob([JSON.stringify(body)], { type: "application/json" }).stream()
  };
}
