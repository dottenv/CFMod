// Content-скрипты не держат ручных копий общих модулей: всё, что можно
// переиспользовать, собирается в content/generated/*.js из ESM-источников.
// Запуск: node --test tests/content-no-mirrors.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");

test("в content/*.js нет маркеров зеркал общих модулей", () => {
  const todo = read("content/todo.js");
  assert.doesNotMatch(todo, /---- (?:зеркало|копия) shared\//);
  assert.doesNotMatch(todo, /^function normalizeTask\(/m);
  assert.doesNotMatch(todo, /function normalizeRemoteSettings\(/);

  for (const file of ["content/todo.js", "content/cart.js"]) {
    assert.doesNotMatch(read(file), /function launcherIsAuthed\(/, `${file}: guard-зеркало`);
    assert.doesNotMatch(read(file), /AUTH_EVENT = "cf-crmfix-auth"/, `${file}: копия лаунчера`);
  }
  assert.doesNotMatch(read("content/branding.js"), /CFMOD_UI_RUNTIME_(?:BEGIN|END)/);
});

test("todo-shared покрывает все имена, которые берёт content/todo.js", () => {
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(read("content/generated/todo-shared.js"), sandbox, {
    filename: "content/generated/todo-shared.js"
  });
  const api = sandbox.window.__cfTodoShared;
  assert.ok(api && typeof api === "object");

  const source = read("content/todo.js");
  const start = source.indexOf("} = window.__cfTodoShared;");
  assert.ok(start > 0, "не найден блок деструктуризации todo-shared");
  const blockStart = source.lastIndexOf("const {", start);
  const names = source
    .slice(blockStart, start)
    .replace(/^const \{/, "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);

  assert.ok(names.length >= 20, `подозрительно мало имён: ${names.length}`);
  for (const name of names) {
    assert.ok(Object.prototype.hasOwnProperty.call(api, name), `todo-shared не содержит ${name}`);
    assert.notEqual(api[name], undefined, `todo-shared: ${name} === undefined`);
  }
});

test("manifest грузит собранные бандлы раньше потребителей", () => {
  const manifest = JSON.parse(read("manifest.json"));
  let checked = 0;
  for (const entry of manifest.content_scripts || []) {
    const js = entry.js || [];
    const todo = js.indexOf("content/todo.js");
    if (todo >= 0) {
      assert.ok(js.indexOf("content/generated/todo-shared.js") >= 0);
      assert.ok(js.indexOf("content/generated/todo-shared.js") < todo);
      checked += 1;
    }
    const branding = js.indexOf("content/branding.js");
    if (branding >= 0) {
      assert.ok(js.indexOf("content/generated/ui-runtime.js") >= 0);
      assert.ok(js.indexOf("content/generated/ui-runtime.js") < branding);
      checked += 1;
    }
  }
  assert.equal(checked, 4);
});

test("content/generated/*.js совпадает с результатом сборки", async () => {
  const { buildContent } = await import(
    pathToFileURL(path.join(ROOT, "..", "scripts", "build-content.mjs")).href
  );
  const outputs = buildContent({ write: false });
  for (const [name, code] of Object.entries(outputs)) {
    assert.equal(read(`content/generated/${name}`), code, `устаревший бандл ${name}: node scripts/build-content.mjs`);
  }
});
