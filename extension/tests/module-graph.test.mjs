// Целостность автозагрузки: все статические импорты и файлы манифеста существуют.
// Запуск: node --test tests/module-graph.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const BACKGROUND = resolve(ROOT, "background.js");

function importSpecifiers(source) {
  const found = new Set();
  for (const match of source.matchAll(/\bfrom\s+["']([^"']+)["']/g)) found.add(match[1]);
  for (const match of source.matchAll(/^\s*import\s+["']([^"']+)["']/gm)) found.add(match[1]);
  for (const match of source.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) found.add(match[1]);
  return [...found];
}

function walk(entry) {
  const seen = new Set();
  const missing = [];
  const stack = [entry];

  while (stack.length) {
    const file = stack.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!existsSync(file)) {
      missing.push(file);
      continue;
    }
    const source = readFileSync(file, "utf8");
    for (const spec of importSpecifiers(source)) {
      if (!spec.startsWith(".")) continue;
      stack.push(resolve(dirname(file), spec));
    }
  }

  return { visited: seen, missing };
}

test("граф статических импортов background.js замкнут и не содержит битых путей", () => {
  const { visited, missing } = walk(BACKGROUND);
  assert.deepEqual(missing, [], `нет файлов: ${missing.join(", ")}`);
  assert.ok(visited.size > 20, "граф подозрительно мал");
});

test("модули ядра, CrmFix, UI и поставщиков есть в графе background.js", () => {
  const { visited } = walk(BACKGROUND);
  for (const rel of [
    "core/registry.js",
    "core/storage.js",
    "core/contract.js",
    "modules/autoload.js",
    "modules/core/index.js",
    "modules/crmfix/index.js",
    "modules/ui/index.js",
    "modules/suppliers/module.js",
    "modules/suppliers/loader.js",
    "modules/suppliers/parsers/moba.js",
    "modules/suppliers/parsers/liberti.js",
    "modules/suppliers/parsers/partsdirect.js",
    "modules/suppliers/parsers/mlservice.js"
  ]) {
    const expected = resolve(ROOT, rel);
    assert.ok(visited.has(expected), `модуль ${rel} не подключён к автозагрузке`);
  }
});

test("все файлы из manifest.json существуют", () => {
  const manifest = JSON.parse(readFileSync(resolve(ROOT, "manifest.json"), "utf8"));
  const files = new Set();

  for (const script of manifest.content_scripts || []) {
    for (const file of script.js || []) files.add(file);
    for (const file of script.css || []) files.add(file);
  }
  const worker = manifest.background && manifest.background.service_worker;
  if (worker) files.add(worker);
  for (const file of manifest.web_accessible_resources || []) {
    for (const resource of file.resources || []) {
      if (!resource.includes("*")) files.add(resource);
    }
  }
  for (const file of Object.values(manifest.icons || {})) files.add(file);
  if (manifest.action && manifest.action.default_icon) {
    const icon = manifest.action.default_icon;
    if (typeof icon === "string") files.add(icon);
    else for (const value of Object.values(icon)) files.add(value);
  }

  const missing = [...files].filter((file) => !existsSync(resolve(ROOT, file)));
  assert.deepEqual(missing, [], `манифест ссылается на отсутствующие файлы: ${missing.join(", ")}`);
});
