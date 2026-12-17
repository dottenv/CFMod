import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  extractPublicUrl,
  parseServiceList,
  publicUrlFromStep
} from "../installer/lib/cloudpub.js";
import { createIo } from "../installer/lib/io.js";
import { CRX_FILE } from "../installer/lib/constants.js";
import { createStepRunner } from "../installer/lib/steps.js";
import { ensureClo, parseCloCacheDir } from "../installer/lib/tools.js";
import {
  installAutostart,
  psQuote,
  systemdQuote,
  windowsStartupDir
} from "../installer/lib/autostart.js";

test("parseServiceList: читает port -> https URL и игнорирует мусор", () => {
  const text = [
    "running 11111111-2222-3333-4444-555555555555 http://localhost:8100 -> https://api.example.cloudpub.ru",
    "stopped 66666666-7777-8888-9999-000000000000 http://localhost:8080 -> https://web.example.cloudpub.ru:443",
    "посторонняя строка"
  ].join("\n");
  const services = parseServiceList(text);
  assert.equal(services.length, 2);
  assert.equal(services[0].port, 8100);
  assert.equal(services[0].url, "https://api.example.cloudpub.ru");
  assert.equal(services[1].port, 8080);
  assert.equal(services[1].url, "https://web.example.cloudpub.ru");
});

test("extractPublicUrl: берёт только https без параметров", () => {
  assert.equal(
    extractPublicUrl("Готово: http://localhost:8080 -> https://web.example.test\n"),
    "https://web.example.test"
  );
  assert.equal(extractPublicUrl("http://insecure.example.test"), "");
});

test("publicUrlFromStep: понимает url, publicUrl и stdout", () => {
  assert.equal(publicUrlFromStep({ url: "https://a.example.test" }), "https://a.example.test");
  assert.equal(publicUrlFromStep({ publicUrl: "https://b.example.test" }), "https://b.example.test");
  assert.equal(
    publicUrlFromStep({ stdout: "x -> https://c.example.test\n" }),
    "https://c.example.test"
  );
  assert.equal(publicUrlFromStep(null), "");
});

test("createStepRunner: пропускает done, сохраняет результат и фиксирует ошибку", async () => {
  const state = { steps: {} };
  let saves = 0;
  const logs = [];
  const runner = createStepRunner({
    state,
    onSave: async () => { saves += 1; },
    onLog: (line) => logs.push(line),
    now: () => "2026-01-01T00:00:00.000Z"
  });

  const first = await runner("demo", async () => ({ answer: 42 }));
  assert.equal(first.skipped, false);
  assert.equal(state.steps.demo.status, "done");
  assert.equal(state.steps.demo.value.answer, 42);
  assert.equal(saves, 1);

  const second = await runner("demo", async () => ({ answer: 7 }));
  assert.equal(second.skipped, true);
  assert.equal(state.steps.demo.value.answer, 42);

  await assert.rejects(() => runner("broken", async () => { throw new Error("сбой"); }), /сбой/);
  assert.equal(state.steps.broken.status, "failed");
  assert.ok(logs.some((line) => line.includes("[пропуск] demo")));
});

test("autostart: PowerShell-строки экранируются, пути Startup корректны", () => {
  assert.equal(psQuote("C:\\O'Brien\\cfmod"), "'C:\\O''Brien\\cfmod'");
  assert.match(windowsStartupDir({ APPDATA: "C:\\Users\\x\\AppData\\Roaming" }), /Startup$/);
  assert.equal(systemdQuote("/home/u/My Project"), '"/home/u/My Project"');
  assert.equal(systemdQuote("/home/u/50%"), '"/home/u/50%%"');
});

test("installAutostart: systemd использует подготовленный Node.js и не стартует сервер", async () => {
  const files = new Map();
  const io = {
    async mkdir() {},
    async writeFile(file, data) { files.set(String(file), String(data)); }
  };
  const calls = [];
  const runner = {
    async run(call) {
      calls.push(call);
      return { code: 0, stdout: "", stderr: "" };
    }
  };
  const root = path.join(os.tmpdir(), "cfmod autostart");
  const nodePath = path.join(os.tmpdir(), "node 20", "bin", "node");
  const result = await installAutostart({
    target: { os: "linux", key: "linux-x64" },
    root,
    cacheDir: path.join(root, ".installer-cache"),
    io,
    runner,
    env: { HOME: path.join(os.tmpdir(), "cfmod-home") },
    nodePath
  });
  assert.equal(result.applied, true);
  const unitEntry = [...files.entries()].find(([file]) => file.endsWith("cfmod.service"));
  assert.ok(unitEntry, "unit-файл записан");
  const unit = unitEntry[1];
  assert.ok(unit.includes(`ExecStart=${systemdQuote(nodePath)} ${systemdQuote(path.join(root, "src", "index.js"))}`));
  assert.ok(unit.includes(`WorkingDirectory=${systemdQuote(root)}`));
  assert.ok(calls.some((call) => call.args?.includes("--user") && call.args.includes("enable")));
  assert.ok(calls.every((call) => !call.args?.includes("--now")));
});

test("parseCloCacheDir: каталоги чужих платформ не переиспользуются", () => {
  assert.equal(parseCloCacheDir("clo-3.7.1043-win32-x64", "win32-x64"), "3.7.1043");
  assert.equal(parseCloCacheDir("clo-3.7.1043-linux-x64", "win32-x64"), "");
  assert.equal(parseCloCacheDir("clo-latest-win32-x64", "win32-x64"), "");
  assert.equal(parseCloCacheDir("node-v24-win32-x64", "win32-x64"), "");
});

function layoutIo(layout) {
  const normal = (value) => String(value).replace(/\\/g, "/");
  const map = new Map(Object.entries(layout).map(([key, value]) => [normal(key), value]));
  return {
    async stat() {
      return { isFile: () => true };
    },
    async readdir(dir) {
      const key = normal(dir);
      const names = map.get(key);
      if (!names) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return names.map((name) => ({
        name,
        isDirectory: () => map.has(`${key}/${name}`)
      }));
    }
  };
}

test("ensureClo: кэш берётся только для текущей платформы", async () => {
  const root = path.join(os.tmpdir(), "cfmod-clo-cache");
  const tools = path.join(root, ".installer-cache", "tools");
  const io = layoutIo({
    [tools]: ["clo-3.7.1043-linux-x64", "clo-3.7.1043-win32-x64"],
    [path.join(tools, "clo-3.7.1043-linux-x64")]: ["clo"],
    [path.join(tools, "clo-3.7.1043-win32-x64")]: ["clo.exe"]
  });
  const prepared = await ensureClo({
    io,
    transport: {},
    root,
    target: { os: "win32", arch: "x64", key: "win32-x64" },
    config: { steps: {} }
  });
  assert.equal(prepared.version, "3.7.1043");
  assert.equal(prepared.source, "cache");
  assert.match(prepared.path.replace(/\\/g, "/"), /clo-3\.7\.1043-win32-x64\/clo\.exe$/);
});

test("ensureClo: force игнорирует сохранённый путь и сверяет релиз", async () => {
  const io = layoutIo({});
  await assert.rejects(
    () => ensureClo({
      io,
      transport: { async getText() { return "без версии"; } },
      root: path.join(os.tmpdir(), "cfmod-clo-force"),
      target: { os: "win32", arch: "x64", key: "win32-x64" },
      config: { steps: { "clo:1.0.0": { status: "done", value: { path: "C:/old/clo.exe", version: "1.0.0" } } } },
      force: true
    }),
    /Не удалось определить версию CloudPub CLI/
  );
});

test("archive: безопасные пути и распаковка реального CRX", async () => {
  const { safeRelativePath, unpackCrx } = await import("../installer/lib/archive.js");
  const { projectRoot } = await import("./helpers.mjs");
  assert.equal(safeRelativePath("shared/local-web-url.json"), "shared/local-web-url.json");
  assert.throws(() => safeRelativePath("../evil"), /Обход каталога/);
  assert.throws(() => safeRelativePath("C:\\evil"), /Абсолютный путь/);

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cfmod-crx-"));
  try {
    const target = path.join(dir, "unpacked");
    const result = await unpackCrx({
      crxPath: path.join(projectRoot, CRX_FILE),
      targetDir: target,
      io: createIo()
    });
    assert.ok(result.files.length > 0);
    const manifest = JSON.parse(await fs.readFile(path.join(target, "manifest.json"), "utf8"));
    assert.equal(manifest.manifest_version, 3);
    assert.equal(typeof manifest.version, "string");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
