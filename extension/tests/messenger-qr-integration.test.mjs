// Интеграционные тесты QR привязки мессенджера (зона Агента C).
// Проверяют СВЯЗКУ модулей (manifest / background / content / shared),
// а не математику QR — она покрыта в tests/messenger-qr.test.mjs (Агент A).
//
// Запуск: node --test crmfix-extension/tests/messenger-qr-integration.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import crypto from "node:crypto";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");

const MANIFEST_FILE = resolve(ROOT, "manifest.json");
const BACKGROUND_FILE = resolve(ROOT, "background/messages.js");
const CONTENT_FILE = resolve(ROOT, "content/messenger-qr.js");
const SHARED_INDEX_FILE = resolve(ROOT, "shared/messenger-qr/index.js");
const CART_FILE = resolve(ROOT, "content/cart.js");

const QR_TRIO = [
  "shared/messenger-qr/qr-encoder.js",
  "shared/messenger-qr/index.js",
  "content/messenger-qr.js"
];
const PAYLOAD = "https://pedant.ru/checkout?ServiceCenterCode=2644";

function read(file) {
  return readFileSync(file, "utf8");
}

function countMatches(src, re) {
  const global = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
  return (src.match(global) || []).length;
}

// Выделяем тело async function getMessengerQrCode() по её закрывающей скобке
// в начале строки (внутренние скобки всегда с отступом).
function extractFunctionBody(src, name) {
  const re = new RegExp(
    "(?:async\\s+)?function\\s+" + name + "\\s*\\([^)]*\\)\\s*\\{([\\s\\S]*?)\\n\\}"
  );
  const m = re.exec(src);
  assert.ok(m, `функция ${name} не найдена`);
  return m[1];
}

// ---------------------------------------------------------------------------
// 1. Manifest: версия, порядок скриптов, локальный хост, отсутствие туннелей
// ---------------------------------------------------------------------------

test("manifest: версия CFMod 2.1.0", () => {
  const manifest = JSON.parse(read(MANIFEST_FILE));
  assert.equal(manifest.name, "CFMod");
  assert.equal(manifest.version, "2.1.0");
  assert.equal(`${manifest.name} ${manifest.version}`, "CFMod 2.1.0");
  assert.match(manifest.version_name, /^2\.1\.0 CFMod/);
});

test("manifest: обе CRM-записи content_scripts грузят QR-триаду сразу после branding.js", () => {
  const manifest = JSON.parse(read(MANIFEST_FILE));
  assert.ok(manifest.content_scripts.length >= 2, "ожидались как минимум две записи content_scripts");
  const crmEntries = manifest.content_scripts.filter(entry =>
    (entry.matches || []).some(match => /crmfix\.ru/.test(match)));
  assert.equal(crmEntries.length, 2, "ожидались две CRM-записи content_scripts");

  for (const [index, entry] of crmEntries.entries()) {
    const js = entry.js;
    const branding = js.indexOf("content/branding.js");
    assert.notEqual(branding, -1, `запись ${index}: нет content/branding.js`);
    assert.deepEqual(
      js.slice(branding + 1, branding + 1 + QR_TRIO.length),
      QR_TRIO,
      `запись ${index}: QR-скрипты должны идти строго после branding.js в порядке encoder → index → content`
    );
    for (const file of QR_TRIO) {
      assert.equal(countMatches(js.join("\n"), new RegExp(escapeRe(file), "g")), 1,
        `запись ${index}: ${file} должен встречаться ровно один раз`);
    }
  }
});

test("manifest: локальный хост 8100 есть, публичных CloudPub-доменов нет", () => {
  const manifest = JSON.parse(read(MANIFEST_FILE));
  assert.ok(manifest.host_permissions.includes("http://127.0.0.1:8100/*"),
    "host http://127.0.0.1:8100/* должен присутствовать");

  const raw = read(MANIFEST_FILE);
  for (const forbidden of [/cloudpub/i, /https:\/\/concretely/i, /https:\/\/grumpily/i]) {
    assert.doesNotMatch(raw, forbidden, `manifest содержит запрещённый домен ${forbidden}`);
  }
});

function escapeRe(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ---------------------------------------------------------------------------
// 2. Background: контракт обработчика MESSENGER_QR_CODE
// ---------------------------------------------------------------------------

test("background: кейс MESSENGER_QR_CODE возвращает getMessengerQrCode()", () => {
  const src = read(BACKGROUND_FILE);
  assert.match(
    src,
    /case\s+["']MESSENGER_QR_CODE["']\s*:\s*return\s+await\s+getMessengerQrCode\(\)\s*;/,
    "expected: case \"MESSENGER_QR_CODE\": return await getMessengerQrCode();"
  );
});

test("background: getMessengerQrCode select-ит только Code и валидирует 1..6 цифр", () => {
  const body = extractFunctionBody(read(BACKGROUND_FILE), "getMessengerQrCode");

  assert.match(body, /\?\$select=Code\b/, "OData-запрос должен быть ?$select=Code");
  assert.doesNotMatch(body, /\$select=(?!Code\b)/, "нельзя select-ить другие поля");
  assert.match(body, /\/\^\\d\{1,6\}\$\//, "ожидалась проверка /^\\d{1,6}$/");
  assert.match(body, /\bsc\.Code\b/, "код должен браться только из поля Code");
  assert.doesNotMatch(body, /\b(?:sendFeedback|remoteRequest|queueEvent|fetch)\s*\(/,
    "QR-функция не должна вызывать отправку/телеметрию");
});

test("background: в теле getMessengerQrCode нет чувствительных полей", () => {
  const body = extractFunctionBody(read(BACKGROUND_FILE), "getMessengerQrCode");

  // Регистр важен: ctx.token (нижний регистр) — это существующий auth-токен
  // для уже разрешённого OData, он допустим. Запрещены именно поля из ТЗ:
  // ServiceCenterKey / Key / Token / JWT / install_id / queueEvent.
  const forbidden = {
    ServiceCenterKey: /\bServiceCenterKey\b/,
    Key: /\bKey\b/,
    Token: /\bToken\b/,
    JWT: /\bJWT\b/,
    install_id: /\binstall[_-]?id\b/i,
    queueEvent: /\bqueueEvent\b/
  };
  for (const [label, re] of Object.entries(forbidden)) {
    assert.doesNotMatch(body, re, `в теле getMessengerQrCode найдено: ${label}`);
  }
});

// ---------------------------------------------------------------------------
// 3. Content script: монтирование,observer, контракт, отсутствие сети/хранилища
// ---------------------------------------------------------------------------

test("content: mount guard, MutationObserver, message и маркер вставки", () => {
  const src = read(CONTENT_FILE);

  assert.match(src, /__crmfixMessengerQrMounted/, "нужен guard от повторного монтирования");
  assert.match(src, /\bnew\s+MutationObserver\s*\(/, "нужен MutationObserver");
  assert.match(
    src,
    /chrome\.runtime\.sendMessage\(\s*\{\s*type:\s*["']MESSENGER_QR_CODE["']\s*\}\s*,/,
    "нужен запрос chrome.runtime.sendMessage({type:'MESSENGER_QR_CODE'}, ...)"
  );
  assert.match(
    src,
    /data-cf\s*[=:]\s*["']messenger-qr["']/,
    "нужен маркер data-cf=\"messenger-qr\""
  );
});

test("content: используется контракт __cfMessengerQr, а не энкодер напрямую", () => {
  const src = read(CONTENT_FILE);
  assert.match(src, /window\.__cfMessengerQr/, "ожидается window.__cfMessengerQr");
  assert.doesNotMatch(src, /__cfQrEncoder/, "контент-скрипт не должен дёргать энкодер напрямую");
});

test("content: idempotency — блок ищется до вставки и не дублируется", () => {
  const src = read(CONTENT_FILE);
  assert.ok(countMatches(src, /querySelector\(BLOCK_SELECTOR\)/) >= 2,
    "BLOCK_SELECTOR должен проверяться и в paint(), и в scan()");
  assert.match(src, /if\s*\(\s*!block\s*\)/, "вставка должна быть под guard 'if (!block)'");
  assert.match(src, /if\s*\([^)]*querySelector\(BLOCK_SELECTOR\)[^)]*\)\s*return/,
    "scan() должен выходить, если блок уже есть");
});

test("content: подсказка QR удалена и кнопки «Скачать» нет", () => {
  const src = read(CONTENT_FILE);
  assert.doesNotMatch(src, /Отсканируйте для привязки заказа к боту клиента/,
    "подсказка под QR больше не должна отображаться");
  assert.doesNotMatch(src, /Отсканируйте QR-код в приложении Pedant/,
    "старая подсказка не должна оставаться в исходнике");
  assert.doesNotMatch(src, /Скачать|cf-messenger-qr__download|downloadName/,
    "кнопка «Скачать» и её хелпер должны быть удалены");
});

test("content: нет fetch, хранилища, телеметрии, CDN и внешних URL", () => {
  const src = read(CONTENT_FILE);
  const forbidden = {
    "fetch(": /\bfetch\s*\(/,
    "chrome.storage": /chrome\s*\.\s*storage/,
    "queueEvent": /\bqueueEvent\b/,
    "http(s) URL": /https?:\/\//i,
    "CDN": /cdn|unpkg|jsdelivr|cdnjs/i,
    "секреты": /\b(?:token|jwt|secret|install[_-]?id)\b/i
  };
  for (const [label, re] of Object.entries(forbidden)) {
    assert.doesNotMatch(src, re, `в контент-скрипте найдено: ${label}`);
  }
});

// ---------------------------------------------------------------------------
// 4. Cross-check с зоной Агента A: контракт shared/messenger-qr/index.js
// ---------------------------------------------------------------------------

test("cross-check: buildPayload + renderQrDataUrl через подставной __cfQrEncoder", () => {
  let encodedPayload = null;
  const encoder = {
    encode(payload) {
      encodedPayload = payload;
      return [[true, false], [false, true]]; // известная фиксированная матрица
    },
    toSvgDataUrl() {
      return "data:image/svg+xml;base64,AAAA";
    }
  };
  const sandbox = { window: { __cfQrEncoder: encoder }, console };
  const context = vm.createContext(sandbox);
  vm.runInContext(read(SHARED_INDEX_FILE), context, { filename: SHARED_INDEX_FILE });

  const api = sandbox.window.__cfMessengerQr;
  assert.ok(api && typeof api.buildPayload === "function");
  assert.equal(api.buildPayload("2644"), PAYLOAD);
  const url = api.renderQrDataUrl(api.buildPayload("2644"), { size: 240 });
  assert.match(url, /^data:image\//, "результат должен быть data URL");
  assert.equal(encodedPayload, PAYLOAD, "энкодер должен получить тот же payload");
});

// ---------------------------------------------------------------------------
// 5. Регрессия: observePriceModal() не тронут (жёсткий запрет ТЗ)
// ---------------------------------------------------------------------------

test("регрессия: observePriceModal() изменена не была — хеш сегмента зафиксирован", () => {
  const lines = read(CART_FILE).split(/\r?\n/);
  const start = lines.findIndex((line) => /function observePriceModal\(\)\s*\{/.test(line));
  assert.notEqual(start, -1, "observePriceModal() не найдена");
  let end = -1;
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i] === "  }") { end = i; break; }
  }
  assert.notEqual(end, -1, "не найдена закрывающая скобка observePriceModal()");

  // Сегмент = строки от сигнатуры до закрывающей скобки включительно,
  // переведённые на LF. Хеш стабилен к CRLF/LF исходника.
  const segment = lines.slice(start, end + 1).join("\n");
  const hash = crypto.createHash("sha256").update(segment, "utf8").digest("hex");
  assert.equal(
    hash,
    "12e1d600d68820dab6adca42d699ede9f90ef53e3a0a573477177393382e71f3",
    "observePriceModal() была изменена"
  );
});
