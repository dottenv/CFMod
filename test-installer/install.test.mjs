import assert from "node:assert/strict";
import { test } from "node:test";
import { parseArgs } from "../installer/lib/args.js";
import { runInstall } from "../installer/lib/install.js";
import {
  fakePrompter,
  fakeUi,
  preflightIo,
  projectRoot,
  transportWithHealth
} from "./helpers.mjs";

test("runInstall --dry-run: только план, без записи и сети", async () => {
  const options = parseArgs(["--dry-run"], { installerDir: `${projectRoot}/installer/lib` });
  const io = preflightIo();
  const result = await runInstall(options, {
    io,
    transport: {
      async get() {
        throw new Error("сеть в dry-run запрещена");
      }
    },
    ui: fakeUi(),
    prompter: fakePrompter()
  });
  assert.equal(result.code, 0);
  assert.equal(result.dryRun, true);
  assert.ok(Array.isArray(result.plan));
  assert.equal(io.writes.length, 0);
});

test("runInstall: сервисы не запущены — установщик предупреждает, а не падает", async () => {
  const options = parseArgs(["--skip-health"], { installerDir: `${projectRoot}/installer/lib` });
  const io = preflightIo();
  const ui = fakeUi();
  const result = await runInstall(options, {
    io,
    transport: transportWithHealth({ apiOk: false, webOk: false }),
    ui,
    prompter: fakePrompter({ confirmValue: false })
  });
  // Проверка сервисов больше не блокирует: их поднимает перезапуск в конце.
  assert.equal(result.cancelled, true);
  assert.equal(io.writes.length, 0);
  assert.ok(ui.lines.some((line) => line.includes("Проверка окружения")));
});

test("runInstall: --no-start не перезапускает серверы", async () => {
  const options = parseArgs(["--skip-health", "--no-start"], { installerDir: `${projectRoot}/installer/lib` });
  assert.equal(options.noStart, true);
  const io = preflightIo();
  const result = await runInstall(options, {
    io,
    transport: { async get() { throw new Error("проверка здоровья пропущена"); } },
    ui: fakeUi(),
    prompter: fakePrompter({ confirmValue: false })
  });
  assert.equal(result.cancelled, true);
  assert.equal(io.writes.length, 0);
});

test("runInstall: отмена подтверждения не трогает конфиг и расширение", async () => {
  const options = parseArgs([], { installerDir: `${projectRoot}/installer/lib` });
  const io = preflightIo();
  const result = await runInstall(options, {
    io,
    transport: transportWithHealth(),
    ui: fakeUi(),
    prompter: fakePrompter({ confirmValue: false })
  });
  assert.equal(result.cancelled, true);
  assert.equal(io.writes.length, 0);
});
