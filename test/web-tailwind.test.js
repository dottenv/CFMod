/** Регрессия: каждый cf-цвет, используемый в JSX, обязан быть в конфиге Tailwind. */
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import cfTheme from "../web/tailwind.theme.mjs";
import tailwindConfig from "../web/tailwind.config.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = path.join(root, "web", "src");

async function collect(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await collect(full)));
    else if (entry.name.endsWith(".tsx")) files.push(full);
  }
  return files;
}

test("все cf-цвета из JSX определены в Tailwind (сайдбар не остаётся прозрачным)", async () => {
  const colors = {
    ...(cfTheme.colors?.cf ?? {}),
    ...(tailwindConfig.theme?.extend?.colors?.cf ?? {})
  };
  const used = new Map();
  for (const file of await collect(src)) {
    const text = await fs.readFile(file, "utf8");
    for (const match of text.matchAll(/\b(bg|text|border)-cf-([a-z0-9-]+)/g)) {
      const token = match[2];
      if (!used.has(token)) used.set(token, path.relative(root, file));
    }
  }

  const missing = [...used].filter(([token]) => !(token in colors));
  assert.deepEqual(
    missing.map(([token, file]) => `${token} (${file})`),
    [],
    "недостающие токены нужно добавить в tailwind.theme.mjs или tailwind.config.js"
  );

  // Явная фиксация: именно эти два класса отвечают за фон сайдбара и подписей.
  assert.equal(colors["sidebar-bg"], "var(--cf-sidebar-bg)");
  assert.equal(colors["muted-2"], "var(--cf-muted-2)");
});
