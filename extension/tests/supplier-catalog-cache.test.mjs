// Регрессия: устаревший кэш cfSupplierCatalog (CRM-справочник) не должен
// попадать в реестр поставщиков. Harness взят из tests/supplier-enabled.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { listParsers } from "../modules/suppliers/index.js";

const INDEX_PATH = fileURLToPath(new URL("../background/index.js", import.meta.url));
const MESSAGES_PATH = fileURLToPath(new URL("../background/messages.js", import.meta.url));
const ROOT = path.dirname(INDEX_PATH);
const indexSource = readFileSync(INDEX_PATH, "utf8");
const backgroundSource = readFileSync(MESSAGES_PATH, "utf8");

const STALE_NAMES = ["Bridge", "Hydroflex", "Основной склад"];
const STALE_SUPPLIERS = STALE_NAMES.map((name, index) => ({
  id: `crm-stale-${index}`,
  key: `crm-stale-${index}`,
  parser: `crm-stale-${index}`,
  name,
  label: name,
  crmfixName: name,
  origin: "",
  source: "crmfix"
}));

function makeStore() {
  return {
    settings: { supplierLinks: [] },
    cfSupplierPrefs: {},
    // Старый формат: без version и с CRM-строками.
    cfSupplierCatalog: { at: Date.now(), suppliers: STALE_SUPPLIERS }
  };
}

function makeChrome(store, listeners) {
  const clone = (value) => (typeof structuredClone === "function" ? structuredClone(value) : value);
  return {
    storage: {
      local: {
        async get(defaults) {
          if (defaults == null) return clone(store);
          if (typeof defaults === "string") return { [defaults]: store[defaults] };
          const result = {};
          for (const [key, fallback] of Object.entries(defaults)) {
            result[key] = Object.prototype.hasOwnProperty.call(store, key) ? clone(store[key]) : fallback;
          }
          return result;
        },
        async set(patch) {
          for (const [key, value] of Object.entries(patch || {})) store[key] = clone(value);
        },
        async remove(keys) {
          for (const key of Array.isArray(keys) ? keys : [keys]) delete store[key];
        }
      }
    },
    runtime: {
      onMessage: { addListener(fn) { listeners.push(fn); } },
      onStartup: { addListener() {} },
      onInstalled: { addListener() {} },
      getManifest: () => ({}),
      getURL: (p) => `chrome-extension://test/${p}`,
      openOptionsPage: async () => {},
      async sendMessage(message) {
        if (message && message.target === "offscreen") {
          if (message.type === "OFFSCREEN_PING") return { ok: true };
          return { ok: true, data: {} };
        }
        return { ok: true };
      }
    },
    offscreen: {
      hasDocument: async () => true,
      createDocument: async () => {},
      closeDocument: async () => {}
    },
    tabs: {
      query: async () => [],
      sendMessage: async () => ({ ok: true, data: {} }),
      create: async () => ({}),
      update: async () => ({}),
      reload: async () => {},
      get: async (id) => ({ id, status: "complete", url: "https://example.test/" }),
      onUpdated: { addListener() {}, removeListener() {} }
    },
    scripting: { executeScript: async () => [] },
    alarms: {
      get: async () => null,
      create: async () => {},
      clear: async () => {},
      onAlarm: { addListener() {} }
    },
    notifications: {
      create: async () => {},
      clear: async () => {},
      onClicked: { addListener() {} },
      onButtonClicked: { addListener() {} }
    }
  };
}

const backendStubUrl =
  "data:text/javascript;base64," +
  Buffer.from(
    [
      "export async function initBackendClient() {}",
      "export function queueEvent() {}",
      "export async function sendFeedback() { return { ok: true }; }",
      "export async function fetchBroadcasts() { return []; }"
    ].join("\n")
  ).toString("base64");

const moduleCode = indexSource.replace(/(from\s+)"(\.\.?\/[^"]+)"/g, (whole, prefix, spec) => {
  const url = spec.endsWith("backend-client.js")
    ? backendStubUrl
    : pathToFileURL(path.resolve(ROOT, spec)).href;
  return `${prefix}${JSON.stringify(url)}`;
});
const backgroundModuleUrl = "data:text/javascript;base64," + Buffer.from(moduleCode).toString("base64");

async function loadBackground(store) {
  const listeners = [];
  globalThis.chrome = makeChrome(store, listeners);
  await import(backgroundModuleUrl);
  assert.equal(typeof listeners[0], "function", "service worker не зарегистрировал onMessage");
  return {
    async send(message) {
      return await new Promise((resolve) => {
        let settled = false;
        const done = (value) => {
          if (settled) return;
          settled = true;
          resolve(value);
        };
        const result = listeners[0](message, {}, done);
        if (result !== true) done(result);
      });
    }
  };
}

test("LIST_SUPPLIERS игнорирует старый кэш CRM-строк и пишет version:2", async () => {
  const store = makeStore();
  const worker = await loadBackground(store);
  const res = await worker.send({ type: "LIST_SUPPLIERS", includeDisabled: true });

  assert.equal(res.ok, true, JSON.stringify(res));
  const expected = listParsers().map((p) => p.key).sort();
  assert.deepEqual(res.suppliers.map((s) => s.key).sort(), expected);
  assert.equal(res.suppliers.every((s) => s.source === "parser"), true);
  for (const stale of STALE_NAMES) {
    assert.equal(
      res.suppliers.some((s) => [s.name, s.label, s.crmfixName].includes(stale)),
      false,
      `в реестре осталась старая строка «${stale}»`
    );
  }

  const cached = store.cfSupplierCatalog;
  assert.equal(cached.version, 2);
  assert.deepEqual(cached.suppliers.map((s) => s.key).sort(), expected);
  for (const stale of STALE_NAMES) {
    assert.equal(JSON.stringify(cached).includes(stale), false, `в кэше остался «${stale}»`);
  }
});
