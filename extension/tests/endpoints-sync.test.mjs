// Синхронизация адресов EXT-BRIDGE и совместимость с MV3 service worker.
// Запуск: node --test tests/endpoints-sync.test.mjs
//
// Константы продуктов читаются как текст: тест не выполняет и не импортирует
// серверный код, а расширение остаётся автономным пакетом без каталогов продуктов.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const extensionConfig = read("../shared/endpoints.js");
const localConfig = read("../../src/constants.js");
const manifestText = read("../manifest.json");
const manifest = JSON.parse(manifestText);

/** Убирает комментарии, чтобы искать await только в исполняемом коде. */
function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

function parseFrozenObject(source, name) {
  let match = source.match(new RegExp(
    `export\\s+const\\s+${name}\\s*=\\s*Object\\.freeze\\s*\\(([\\s\\S]*?)\\);`
  ));
  if (!match) {
    // Автономное расширение экспортирует FALLBACK-* как обратно совместимый
    // алиас: значения должны совпадать с константами продуктов дословно.
    const alias = source.match(new RegExp(`export\\s+const\\s+${name}\\s*=\\s*([A-Za-z_][A-Za-z0-9_]*)\\s*;`));
    if (alias) {
      match = source.match(new RegExp(
        `const\\s+${alias[1]}\\s*=\\s*Object\\.freeze\\s*\\(([\\s\\S]*?)\\);`
      ));
    }
  }
  assert.ok(match, `не найден объект ${name}`);
  const body = stripComments(match[1]);
  const values = {};
  const pairRe = /([A-Za-z_][A-Za-z0-9_]*)\s*:\s*("(?:[^"\\]|\\.)*"|true|false|-?[\d_]+)/g;
  for (const pair of body.matchAll(pairRe)) {
    const raw = pair[2];
    if (raw.startsWith('"')) values[pair[1]] = JSON.parse(raw);
    else if (raw === "true" || raw === "false") values[pair[1]] = raw === "true";
    else values[pair[1]] = Number(raw.replace(/_/g, ""));
  }
  return values;
}

test("endpoints.js: нет динамического import и top-level await (MV3)", () => {
  const code = stripComments(extensionConfig);
  assert.doesNotMatch(code, /await\s*\(?\s*import\s*\(/);
  assert.doesNotMatch(code, /await\s+import\s*\(/);
  assert.doesNotMatch(code, /\bawait\b/, "service worker не поддерживает top-level await");
});

test("endpoints.js: ENDPOINTS/CLOUDPUB/DECISIONS/LIMITS совпадают с константами продуктов", () => {
  for (const name of ["ENDPOINTS", "CLOUDPUB", "DECISIONS", "LIMITS"]) {
    assert.deepEqual(parseFrozenObject(extensionConfig, name), parseFrozenObject(localConfig, name),
      `${name} в расширении не совпадает с src/constants.js`);
  }
});

test("CLOUDPUB.webClientAuthEnabled: basic auth/ACL отключены во всех константах", () => {
  for (const [name, source] of [
    ["cfmod", localConfig],
    ["extension", extensionConfig]
  ]) {
    const cloudpub = parseFrozenObject(source, "CLOUDPUB");
    assert.equal(cloudpub.webClientAuthEnabled, false,
      `${name}: веб-туннель не должен использовать basic auth или ACL`);
  }
});

test("endpoints.js: обратно совместимые экспорты сохранены", () => {
  assert.match(extensionConfig, /export const BACKEND_ORIGIN = ENDPOINTS\.extensionStatsLegacy;/);
  assert.match(extensionConfig, /export const LEGACY_BACKEND_ORIGIN = BACKEND_ORIGIN;/);
  assert.doesNotMatch(extensionConfig, /REMOTE_DEFAULT_BASE_URL/);
  assert.match(extensionConfig, /export const BROADCAST_DEFAULT_URL =/);
});

test("manifest.json: публичных CloudPub-хостов нет", () => {
  assert.doesNotMatch(manifestText, /cloudpub\.ru/i);
  assert.doesNotMatch(manifestText, /enchantingly-adapted-chow/i);
  assert.ok(manifest.host_permissions.includes("http://127.0.0.1:8100/*"));
  assert.ok(manifest.host_permissions.includes("http://127.0.0.1:8000/*"));
});
