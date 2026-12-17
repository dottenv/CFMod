import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { buildPlan, parseArgs, portOf } from "../installer/lib/args.js";
import { ENDPOINTS } from "../installer/lib/constants.js";
import { installerLib, projectRoot } from "./helpers.mjs";

test("parseArgs: корень по умолчанию — каталог проекта, а не вложенный cfmod-local", () => {
  const options = parseArgs([], { installerDir: installerLib });
  assert.equal(options.root, projectRoot);
});

test("parseArgs: флаги и значения разбираются без побочных эффектов", () => {
  const options = parseArgs([
    "--yes",
    "--update",
    "--root", "C:\\work\\cfmod",
    "--extension-dir=C:\\plugins\\cfmod",
    "--skip-cloudpub",
    "--no-autostart"
  ]);
  assert.equal(options.yes, true);
  assert.equal(options.update, true);
  assert.equal(options.root, path.resolve("C:\\work\\cfmod"));
  assert.equal(options.extensionDir, path.resolve("C:\\plugins\\cfmod"));
  assert.equal(options.skipCloudpub, true);
  assert.equal(options.autostart, false);
});

test("parseArgs: неизвестный флаг и пустое значение отвергаются", () => {
  assert.throws(() => parseArgs(["--nope"]), /Неизвестный флаг/);
  assert.throws(() => parseArgs(["--root"]), /требует значение/);
  assert.throws(() => parseArgs(["--token-env", "не имя"]), /Некорректное имя переменной/);
});

test("buildPlan: перезапуск серверов, автозапуск и отключение через --no-start", () => {
  const plan = buildPlan({ root: projectRoot, autostart: true }).join("\n");
  assert.match(plan, /Автозапуск с системой/);
  assert.match(plan, /Перезапуск сервера и туннелей/);
  assert.match(plan, /чужие сервисы не затрагиваются/);

  const manual = buildPlan({ root: projectRoot, autostart: false, noStart: true }).join("\n");
  assert.match(manual, /Автозапуск: отключён/);
  assert.match(manual, /Перезапуск сервера и туннелей: отключён/);
});

test("portOf: порты берутся из единственного источника адресов", () => {
  assert.equal(portOf(ENDPOINTS.localApi), "8100");
  assert.equal(portOf(ENDPOINTS.localWeb), "8080");
});
