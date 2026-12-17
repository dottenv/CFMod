// Сборка классических content-бандлов из ESM-модулей расширения.
//
// Chrome не даёт подключать ESM как content_script напрямую, поэтому общие
// модули собираются в один классический скрипт, который публикует API в
// window.__cf*. Content-скрипты больше не держат ручных копий.
//
// Запуск: node scripts/build-content.mjs

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXT = path.join(ROOT, "extension");
const OUT = path.join(EXT, "content", "generated");

const GENERATED = "// СГЕНЕРИРОВАНО scripts/build-content.mjs. Не редактировать вручную.";

function read(rel) {
  return readFileSync(path.join(EXT, rel), "utf8");
}

// ESM -> тело классического IIFE: срезаем import/export, оставляя объявления.
function stripModuleSyntax(source, file) {
  if (/^\s*export\s+default\b/m.test(source)) {
    throw new Error(`${file}: export default не поддерживается сборщиком`);
  }
  return source
    .replace(/export\s*\{[^}]*\};?/g, "")
    .split(/\r?\n/)
    .filter((line) => !/^import\s.+;$/.test(line))
    .map((line) => line.replace(/^export\s+(function|const|let|class)\b/, "$1"))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");
}

function topLevelNames(source, file) {
  const names = [];
  for (const line of source.split(/\r?\n/)) {
    const match = line.match(/^(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z_$][\w$]*)/);
    if (match) names.push(match[1]);
  }
  const seen = new Set();
  for (const name of names) {
    if (seen.has(name)) throw new Error(`${file}: повторное объявление ${name}`);
    seen.add(name);
  }
  return names;
}

function indent(source) {
  return source.split(/\r?\n/).map((line) => (line ? `  ${line}` : line)).join("\n");
}

function bundle(modules, globalName) {
  const parts = [];
  const names = [];
  for (const file of modules) {
    const source = stripModuleSyntax(read(file), file);
    parts.push(`// ${file}\n${source.trimEnd()}`);
    names.push(...topLevelNames(source, file));
  }
  return `${GENERATED}
(() => {
  "use strict";
  const GLOBAL = typeof window !== "undefined" && window ? window : globalThis;
  if (GLOBAL.${globalName}) return;

${indent(parts.join("\n\n"))}

  GLOBAL.${globalName} = Object.freeze({
${names.map((name) => `    ${name}`).join(",\n")}
  });
})();
`;
}

export function buildTodoShared() {
  return bundle(
    [
      "shared/todo/tasks.js",
      "shared/todo/fuzzy.js",
      "shared/todo/filters.js",
      "shared/todo/plan.js",
      "shared/todo/plan-entries.js",
      "shared/todo/overdue.js",
      "shared/todo/remote-client.js"
    ],
    "__cfTodoShared"
  );
}

export function buildPriceCalculator() {
  return bundle(["shared/price-calculator.js"], "__cfPriceCalculator");
}

export function buildUiDom() {
  return bundle(["shared/ui/dom.js"], "__cfUiDom");
}

export function buildCartOffers() {
  return bundle(["shared/cart-offers.js"], "__cfCartOffers");
}

export function buildUiBridge() {
  return bundle(["shared/ui/bridge.js"], "__cfBridge");
}

export function buildUiRuntime() {
  const source = stripModuleSyntax(read("shared/ui/styles.js"), "shared/ui/styles.js");
  return `${GENERATED}
(() => {
  "use strict";
  const GLOBAL = typeof window !== "undefined" && window ? window : globalThis;
  if (GLOBAL.__cfUi && typeof GLOBAL.__cfUi.injectUiStyles === "function") return;

${indent(source.trimEnd())}

  GLOBAL.__cfUi = { UI_CSS, injectUiStyles };
})();
`;
}

/**
 * Единственный список content-скриптов.
 *
 * Раньше одни и те же 18 имён были вручную продублированы в двух блоках
 * manifest.json, и добавление файла легко забывалось во втором блоке. Теперь
 * порядок загрузки живёт здесь, а manifest пересобирается скриптом.
 * `generated/ui-dom.js` и `generated/ui-bridge.js` идут сразу после
 * `ui-runtime.js`: они нужны всем остальным скриптам (window.__cfUiDom).
 */
export const CONTENT_SCRIPTS = {
  main: [
    "content/crmfix.js",
    "content/panel.js",
    "content/generated/ui-runtime.js",
    "content/generated/ui-dom.js",
    "content/generated/ui-bridge.js",
    "content/branding.js",
    "shared/messenger-qr/qr-encoder.js",
    "shared/messenger-qr/index.js",
    "content/messenger-qr.js",
    "shared/ui/launcher.js",
    "shared/ui/todo-stats.js",
    "shared/ui/toast.js",
    "shared/adverts/index.js",
    "content/adverts.js",
    "content/generated/price-calculator.js",
    "content/generated/cart-offers.js",
    "content/cart.js",
    "content/schedule.js",
    "content/generated/todo-shared.js",
    "content/todo.js",
    "content/cfmod-settings.js",
    "content/reconcile-ui.js"
  ],
  orders: [
    "content/crmfix.js",
    "content/generated/ui-runtime.js",
    "content/generated/ui-dom.js",
    "content/generated/ui-bridge.js",
    "content/branding.js",
    "shared/messenger-qr/qr-encoder.js",
    "shared/messenger-qr/index.js",
    "content/messenger-qr.js",
    "shared/ui/launcher.js",
    "shared/ui/todo-stats.js",
    "shared/ui/toast.js",
    "shared/adverts/index.js",
    "content/adverts.js",
    "content/orders.js",
    "shared/parts-filters.js",
    "content/generated/price-calculator.js",
    "content/generated/cart-offers.js",
    "content/cart.js",
    "content/schedule.js",
    "content/generated/todo-shared.js",
    "content/todo.js",
    "content/service-centers.js"
  ]
};

/** Manifest с js-списками из CONTENT_SCRIPTS; остальное не трогаем. */
export function buildManifest(manifest) {
  const next = JSON.parse(JSON.stringify(manifest));
  const keys = Object.keys(CONTENT_SCRIPTS);
  const scripts = Array.isArray(next.content_scripts) ? next.content_scripts : [];
  if (scripts.length !== keys.length) {
    throw new Error(`manifest.content_scripts: ожидалось ${keys.length} блока, найдено ${scripts.length}`);
  }
  scripts.forEach((entry, index) => {
    entry.js = CONTENT_SCRIPTS[keys[index]].slice();
  });
  return next;
}

/** Прочитать/переписать extension/manifest.json из CONTENT_SCRIPTS. */
export function writeManifest() {
  const file = path.join(EXT, "manifest.json");
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  const next = buildManifest(manifest);
  writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  return next;
}

export function buildContent({ write = true } = {}) {
  const outputs = {
    "todo-shared.js": buildTodoShared(),
    "price-calculator.js": buildPriceCalculator(),
    "ui-runtime.js": buildUiRuntime(),
    "ui-dom.js": buildUiDom(),
    "ui-bridge.js": buildUiBridge(),
    "cart-offers.js": buildCartOffers()
  };
  if (write) {
    mkdirSync(OUT, { recursive: true });
    for (const [name, code] of Object.entries(outputs)) {
      writeFileSync(path.join(OUT, name), code, "utf8");
    }
  }
  return outputs;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const outputs = buildContent();
  for (const name of Object.keys(outputs)) console.log(`content/generated/${name}`);
  if (process.argv.includes("--manifest")) {
    writeManifest();
    console.log("manifest.json: content_scripts обновлены из CONTENT_SCRIPTS");
  }
}
