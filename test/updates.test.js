import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import test from "node:test";
import { createUpdates } from "../src/updates.js";
import { sha256Hex } from "../src/util.js";
import { createTestZip } from "../src/zip.js";
import { mockFetch, tempDir, tempStore } from "./helpers.js";

function makeRelease(zip, files = ["manifest.json"]) {
  return {
    version: "1.2.3.4",
    version_name: "Проверка обновления",
    sha256: sha256Hex(zip),
    size: zip.length,
    files,
    notes: "",
    minUpgradeFrom: null,
    publishedAt: "2026-01-01T00:00:00.000Z",
    active: true
  };
}

async function setup(t, zip, files) {
  const store = await tempStore(t);
  const dir = await tempDir(t);
  const extensionDir = path.join(dir, "extension");
  await fs.mkdir(extensionDir);
  await fs.writeFile(path.join(extensionDir, "old.txt"), "prev");
  const release = makeRelease(zip, files);
  const mainClient = { getReleaseCheck: async () => ({ ok: true, release }), markReleaseApplied: async () => {} };
  const fetchImpl = mockFetch(async () => ({ ok: true, status: 200, body: new Blob([zip]).stream() }));
  const updates = createUpdates({
    store,
    mainClient,
    config: { extensionDir },
    fetchImpl,
    baseUrl: "https://example.invalid"
  });
  return { updates, extensionDir, dir, release };
}

test("обновление требует подтверждения до распаковки", async (t) => {
  const zip = createTestZip({ "manifest.json": "new" });
  const { updates, extensionDir } = await setup(t, zip);
  const result = await updates.applyUpdate({ confirmed: false });
  assert.equal(result.status, "confirmation_required");
  assert.equal((await fs.readFile(path.join(extensionDir, "old.txt"), "utf8")), "prev");
});

test("несовпадение sha256 не меняет каталог расширения", async (t) => {
  const zip = createTestZip({ "manifest.json": "new" });
  const { updates, release, extensionDir } = await setup(t, zip);
  const bad = { ...release, sha256: "0".repeat(64) };
  const result = await updates.applyUpdate({ confirmed: true, release: bad });
  assert.equal(result.status, "hash_mismatch");
  assert.equal((await fs.readdir(extensionDir)).includes("manifest.json"), false);
});

test("whitelist путей отклоняет обход каталога", async (t) => {
  const unsafe = "../escape.js";
  const zip = createTestZip({ [unsafe]: "payload" });
  const { updates, release, extensionDir } = await setup(t, zip, [unsafe]);
  const result = await updates.applyUpdate({ confirmed: true, release });
  assert.equal(result.status, "invalid_archive");
  assert.equal((await fs.readdir(extensionDir)).includes("escape.js"), false);
});

test("успешная замена создаёт backup и не трогает состояние браузера", async (t) => {
  const zip = createTestZip({ "manifest.json": '{"version":"1.2.3.4"}' });
  const { updates, extensionDir, dir } = await setup(t, zip);
  const result = await updates.applyUpdate({ confirmed: true });
  assert.equal(result.status, "applied");
  assert.equal(
    await fs.readFile(path.join(extensionDir, "manifest.json"), "utf8"),
    '{"version":"1.2.3.4"}'
  );
  const backups = (await fs.readdir(dir)).filter((name) => name.startsWith("extension.bak-"));
  assert.equal(backups.length, 1);
  assert.equal((await fs.readFile(path.join(dir, backups[0], "old.txt"), "utf8")), "prev");
});
