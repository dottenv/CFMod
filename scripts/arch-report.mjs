#!/usr/bin/env node
// Отчёт о состоянии архитектуры расширения.
//
// Не блокирует тесты: печатает факты, по которым видно, перенесена ли логика
// из монолита background.js и остались ли зеркала в content-скриптах.
// Используется при приёмке релиза: новый релиз нельзя называть релизом новой
// архитектуры, пока отчёт показывает монолит и зеркала.

import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXT = path.join(ROOT, "extension");
const norm = (p) => p.replace(/\\/g, "/");

async function walk(dir, out = []) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (["node_modules", "docs", "icons", ".git"].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, out);
    else if (/\.(js|mjs)$/.test(entry.name)) out.push(norm(full));
  }
  return out;
}

function countTopLevel(source) {
  const re = /^(?:async\s+)?function\s+[A-Za-z0-9_$]+|^(?:const|let|var)\s+[A-Za-z0-9_$]+\s*=/;
  return source.split(/\r?\n/).filter((line) => re.test(line)).length;
}

async function fileLineCount(file) {
  const text = await readFile(file, "utf8");
  return text.split(/\r?\n/).length;
}

async function backgroundReport() {
  const file = path.join(EXT, "background.js");
  const text = await readFile(file, "utf8");
  const lines = text.split(/\r?\n/).length;
  const decls = countTopLevel(text);
  const dir = path.join(EXT, "background");
  let files = [];
  try {
    files = (await readdir(dir)).filter((name) => name.endsWith(".js"));
  } catch {
    files = [];
  }
  return { lines, decls, dirFiles: files.length, dirNames: files.sort() };
}

const MIRROR_MARKERS = [
  /\(зеркало для классического content script\)/,
  /Guard-зеркало/,
  /CFMOD_UI_RUNTIME_BEGIN/
];

async function mirrorReport() {
  const dir = path.join(EXT, "content");
  const rows = [];
  for (const name of (await readdir(dir)).filter((n) => n.endsWith(".js"))) {
    const text = await readFile(path.join(dir, name), "utf8");
    const hits = MIRROR_MARKERS
      .map((re, index) => (re.test(text) ? index : -1))
      .filter((index) => index >= 0);
    if (hits.length) rows.push({ name, markers: hits.length });
  }
  return rows;
}

function importSpecifiers(text) {
  const specs = new Set();
  for (const match of text.matchAll(/(?:import|export)\s+(?:[\s\S]*?)\s+from\s+["'](\.[^"']+)["']/g)) {
    specs.add(match[1]);
  }
  for (const match of text.matchAll(/import\s*\(\s*["'](\.[^"']+)["']\s*\)/g)) {
    specs.add(match[1]);
  }
  return [...specs];
}

async function cycleReport() {
  const files = await walk(EXT);
  const graph = new Map();
  for (const file of files) {
    const text = await readFile(file, "utf8");
    const deps = importSpecifiers(text)
      .map((spec) => norm(path.resolve(path.dirname(file), spec)))
      .filter((dep) => files.includes(dep));
    graph.set(file, deps);
  }
  const cycles = [];
  const state = new Map();
  const stack = [];
  function visit(node) {
    state.set(node, 1);
    stack.push(node);
    for (const dep of graph.get(node) || []) {
      if (state.get(dep) === 1) {
        const start = stack.indexOf(dep);
        cycles.push([...stack.slice(start), dep].map((f) => f.replace(EXT + path.sep, "")));
      } else if (!state.has(dep)) {
        visit(dep);
      }
    }
    stack.pop();
    state.set(node, 2);
  }
  for (const file of files) if (!state.has(file)) visit(file);
  return cycles;
}

async function main() {
  const bg = await backgroundReport();
  const mirrors = await mirrorReport();
  const cycles = await cycleReport();

  console.log("== Архитектура расширения ==");
  console.log(`background.js: ${bg.lines} строк, ${bg.decls} объявлений верхнего уровня`);
  console.log(`background/: ${bg.dirFiles} файлов${bg.dirFiles ? " (" + bg.dirNames.join(", ") + ")" : ""}`);
  console.log(`зеркала в content/: ${mirrors.length ? mirrors.map((m) => m.name).join(", ") : "нет"}`);
  console.log(`циклы импортов: ${cycles.length ? cycles.length : "нет"}`);
  for (const cycle of cycles) console.log("  " + cycle.join(" -> "));

  const monolithic = bg.lines > 800 || bg.dirFiles === 0;
  const mirrored = mirrors.length > 0;
  console.log("");
  if (monolithic || mirrored) {
    console.log("Вывод: новая архитектура не завершена (см. docs/REFACTOR-PLAN.md).");
    process.exitCode = monolithic && mirrored ? 2 : 1;
  } else {
    console.log("Вывод: монолит разложен, зеркал нет.");
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 3;
});
