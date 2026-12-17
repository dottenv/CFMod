import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  assertSafePublicUrl,
  defaultConfig,
  readConfig,
  sanitizeConfig,
  writeConfig
} from "../installer/lib/config.js";
import { createIo } from "../installer/lib/io.js";

async function withTempDir(run) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cfmod-config-"));
  try {
    return await run(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test("defaultConfig: секретов нет, только пути и публичные адреса", () => {
  const config = defaultConfig();
  assert.equal(config.extensionDir, "");
  assert.equal(config.cloudpub.apiPublicUrl, "");
  assert.deepEqual(config.steps, {});
});

test("sanitizeConfig: ключи-секреты отвергаются на любой глубине", () => {
  assert.throws(
    () => sanitizeConfig({ steps: { x: { status: "done", value: { extensionApiToken: "secret" } } } }),
    /секрет/
  );
  assert.throws(() => sanitizeConfig({ cloudpub: { password: "x" } }), /секрет/);
});

test("assertSafePublicUrl: только https без параметров и учётных данных", () => {
  assert.equal(assertSafePublicUrl("https://example.test/"), "https://example.test");
  assert.throws(() => assertSafePublicUrl("http://example.test"), /недопустимые/);
  assert.throws(() => assertSafePublicUrl("https://user:pass@example.test"), /недопустимые/);
  assert.throws(() => assertSafePublicUrl("https://example.test/?a=1"), /недопустимые/);
});

test("readConfig/writeConfig: атомарная запись и чтение статусов шагов", async () => {
  await withTempDir(async (dir) => {
    const io = createIo();
    const configPath = path.join(dir, "installer.local.json");
    const written = await writeConfig({
      configPath,
      config: {
        extensionDir: "C:\\plugins\\cfmod",
        cloudpub: { apiPublicUrl: "https://api.example.test", webClientPublicUrl: "" },
        steps: { node: { status: "done", at: "2026-01-01T00:00:00.000Z", value: { path: "node.exe" } } }
      },
      io
    });
    assert.equal(written.cloudpub.apiPublicUrl, "https://api.example.test");

    const read = await readConfig({ configPath, io });
    assert.equal(read.extensionDir, "C:\\plugins\\cfmod");
    assert.equal(read.steps.node.status, "done");
    assert.equal(read.steps.node.value.path, "node.exe");
    const raw = await fs.readFile(configPath, "utf8");
    assert.match(raw, /"version": 1/);
    assert.ok(!raw.includes("secret"));
  });
});

test("readConfig: отсутствующий файл даёт конфиг по умолчанию", async () => {
  await withTempDir(async (dir) => {
    const config = await readConfig({
      configPath: path.join(dir, "missing.json"),
      io: createIo()
    });
    assert.deepEqual(config, defaultConfig());
  });
});
