// Бюджет архитектуры: тонкий вход service worker и чистый граф модулей.
// Запуск: node --test tests/architecture-budget.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const BACKGROUND_DIR = path.join(ROOT, "background");

function read(file) {
  return readFileSync(file, "utf8");
}

function backgroundFiles() {
  return readdirSync(BACKGROUND_DIR).filter((name) => name.endsWith(".js")).sort();
}

function relativeImports(source) {
  const out = [];
  for (const match of source.matchAll(/(?:from\s+|import\s+)"(\.\.?\/[^"]+)"/g)) {
    out.push(match[1]);
  }
  return out;
}

test("background.js — тонкий вход не больше 30 строк", () => {
  const entry = read(path.join(ROOT, "background.js"));
  const lines = entry.split(/\r?\n/).filter((line) => line.trim()).length;
  assert.ok(lines <= 30, `background.js: ${lines} непустых строк`);
  assert.match(entry, /import\s+"\.\/background\/index\.js"/);
});

test("в графе background/*.js нет циклов", () => {
  const files = backgroundFiles();
  const graph = new Map();
  for (const name of files) {
    const deps = relativeImports(read(path.join(BACKGROUND_DIR, name)))
      .map((spec) => path.resolve(BACKGROUND_DIR, spec))
      .filter((target) => path.dirname(target) === BACKGROUND_DIR)
      .map((target) => path.basename(target.endsWith(".js") ? target : `${target}.js`))
      .filter((target) => files.includes(target));
    graph.set(name, deps);
  }

  const visiting = new Set();
  const done = new Set();
  const stack = [];
  const visit = (name) => {
    if (done.has(name)) return;
    if (visiting.has(name)) {
      const cycle = [...stack.slice(stack.indexOf(name)), name];
      assert.fail(`цикл импортов: ${cycle.join(" -> ")}`);
    }
    visiting.add(name);
    stack.push(name);
    for (const dep of graph.get(name) || []) visit(dep);
    stack.pop();
    visiting.delete(name);
    done.add(name);
  };
  for (const name of files) visit(name);
});

test("подписки chrome.* регистрируются только в background/index.js", () => {
  for (const name of backgroundFiles()) {
    if (name === "index.js") continue;
    const source = read(path.join(BACKGROUND_DIR, name));
    assert.doesNotMatch(source, /chrome\.[A-Za-z0-9_.]+\.addListener/, name);
  }
});
