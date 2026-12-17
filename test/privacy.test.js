import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { ENDPOINTS } from "../src/constants.js";
import { createStore } from "../src/storage.js";
import { tempDir } from "./helpers.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function sourceFiles(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    // node_modules, сборки, installer, extension и scripts — отдельные
    // продукты и генерируемые зоны.
    if (
      entry.name === "node_modules" ||
      entry.name === "data" ||
      entry.name === "dist" ||
      entry.name === "installer" ||
      entry.name === "extension" ||
      entry.name === "scripts"
    ) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await sourceFiles(full)));
    else if (/\.(js|mjs)$/.test(entry.name)) files.push(full);
  }
  return files;
}

test("в коде и тестах зоны нет запрещённых секретных идентификаторов", async () => {
  const files = await sourceFiles(root);
  const forbidden = [
    ["install", "_id"].join(""),
    ["J", "WT"].join(""),
    ["Crm", "Fix"].join(""),
    ["pro", "vided key"].join(""),
    ["integration", " key"].join(""),
    ["SC ", "code"].join("")
  ];
  for (const file of files) {
    const raw = (await fs.readFile(file, "utf8")).toLocaleLowerCase();
    for (const needle of forbidden) {
      assert.equal(raw.includes(needle.toLocaleLowerCase()), false, `${path.basename(file)}: ${needle}`);
    }
  }
});

test("адреса main и local не дублируются вне локальных констант", async () => {
  const files = await sourceFiles(path.join(root, "src"));
  const publicHost = new URL(ENDPOINTS.mainApiPublic).hostname.split(".").slice(-2).join(".");
  const localHost = new URL(ENDPOINTS.localApi).host;
  for (const file of files) {
    if (path.basename(file) === "constants.js") continue;
    const raw = await fs.readFile(file, "utf8");
    assert.equal(raw.includes(publicHost), false, path.basename(file));
    assert.equal(raw.includes(localHost), false, path.basename(file));
  }
});

test("исходящие запросы ограничены whitelist путей main API", async () => {
  const src = await fs.readFile(path.join(root, "src", "main-client.js"), "utf8");
  assert.match(src, /\/api\/manifest/);
  const outbox = await fs.readFile(path.join(root, "src", "outbox.js"), "utf8");
  assert.match(outbox, /\/api\/commands\/ack/);
  assert.match(outbox, /\/api\/events\/ingest/);
  const updates = await fs.readFile(path.join(root, "src", "updates.js"), "utf8");
  assert.match(updates, /\/api\/releases\//);
});

test("device_id локального сервера — случайный UUID, не идентификатор расширения", async (t) => {
  const dir = await tempDir(t);
  const store = await createStore({ file: path.join(dir, "state.json") });
  const state = await store.read();
  assert.match(
    state.deviceId,
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
  );
  assert.equal(Object.keys(state).includes("extensionDeviceId"), false);
});
