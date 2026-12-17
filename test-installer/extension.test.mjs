import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  assertExtensionManifest,
  newExtensionApiToken,
  writeExtensionUrls
} from "../installer/lib/extension.js";
import { createIo } from "../installer/lib/io.js";

async function withTempDir(run) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cfmod-ext-"));
  try {
    return await run(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test("newExtensionApiToken: стойкий токен без повторов", () => {
  const a = newExtensionApiToken();
  const b = newExtensionApiToken();
  assert.match(a, /^[A-Za-z0-9_-]{40,}$/);
  assert.notEqual(a, b);
});

test("writeExtensionUrls: токен создаётся один раз и переиспользуется", async () => {
  await withTempDir(async (dir) => {
    const io = createIo();
    const first = await writeExtensionUrls({
      extensionDir: dir,
      apiPublicUrl: "https://api.example.test",
      webClientPublicUrl: "https://web.example.test",
      io
    });
    assert.equal(first.written, true);
    assert.ok(first.payload.extensionApiToken);
    assert.deepEqual(Object.keys(first.payload).sort(), [
      "apiPublicUrl",
      "extensionApiToken",
      "webClientPublicUrl"
    ]);

    const second = await writeExtensionUrls({
      extensionDir: dir,
      apiPublicUrl: "https://api.example.test",
      webClientPublicUrl: "https://web.example.test",
      io
    });
    assert.equal(second.skipped, true);
    assert.equal(second.payload.extensionApiToken, first.payload.extensionApiToken);
  });
});

test("writeExtensionUrls: dev-сборка без публичных адресов не создаёт токен", async () => {
  await withTempDir(async (dir) => {
    const { payload } = await writeExtensionUrls({ extensionDir: dir, io: createIo() });
    assert.equal(payload.apiPublicUrl, "");
    assert.equal(payload.webClientPublicUrl, "");
    assert.equal(payload.extensionApiToken, "");
  });
});

test("assertExtensionManifest: проверяет MV3 и version", async () => {
  await withTempDir(async (dir) => {
    const io = createIo();
    await fs.writeFile(path.join(dir, "manifest.json"), JSON.stringify({ manifest_version: 2, version: "1" }));
    await assert.rejects(() => assertExtensionManifest(dir, io), /manifest_version 3/);
    await fs.writeFile(path.join(dir, "manifest.json"), JSON.stringify({ manifest_version: 3, version: "1.2.3" }));
    const manifest = await assertExtensionManifest(dir, io);
    assert.equal(manifest.version, "1.2.3");
  });
});
