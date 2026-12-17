// Регрессия бага «CrmFix вернул 503 → пользователь видит "токен истёк"».
// Запуск: node --test tests/orders-comment-map-errors.test.mjs
//
// Чистые классификаторы ошибок выгружаются из background.js и content/orders.js
// по маркерам и исполняются в vm без chrome API, DOM и сети (тот же приём, что
// в tests/overdue-zero.test.mjs). Дополнительно проверяются исходники на то,
// что тело ответа (HTML) и секреты больше не попадают в сообщение.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import {
  classifyCrmfixApiError,
  sanitizeApiDetail,
  CRMFIX_AUTH_ERROR_MESSAGE
} from "../background/crmfix-api.js";

const BG_FILE = fileURLToPath(new URL("../background/messages.js", import.meta.url));
const API_FILE = fileURLToPath(new URL("../background/crmfix-api.js", import.meta.url));
const ORDERS_FILE = fileURLToPath(new URL("../content/orders.js", import.meta.url));
const backgroundSource = readFileSync(BG_FILE, "utf8");
const apiSource = readFileSync(API_FILE, "utf8");
const ordersSource = readFileSync(ORDERS_FILE, "utf8");

function slice(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, `не найден блок: ${startMarker}`);
  const end = source.indexOf(endMarker, start);
  assert.ok(end > start, `не найден конец блока: ${endMarker}`);
  return source.slice(start, end);
}

// ---------- background: классификатор HTTP-ответов CrmFix ----------
// Классификатор вынесен в background/crmfix-api.js и импортируется напрямую:
// это чистый модуль без chrome.*, DOM и сети.

// ---------- content/orders: классификатор ответа ORDERS_COMMENT_MAP ----------

const ORDERS_BLOCK = slice(
  ordersSource,
  "// ---------- классификация ошибок ORDERS_COMMENT_MAP ----------",
  "async function refresh(force = false, allowRetry = true) {"
);

// Весь блок refresh() целиком — чтобы проверить не только классификатор, но и
// поведение: сколько раз ушло сообщение, когда запланирован ретрай и когда
// реально пишется warning. Никаких chrome API/DOM/сети: всё подменяем в vm.
const ORDERS_REFRESH_BLOCK = slice(
  ordersSource,
  "// ---------- классификация ошибок ORDERS_COMMENT_MAP ----------",
  "async function resolveOrderId(num) {"
);

function loadOrdersRefresh(responses) {
  const sent = [];
  const warnings = [];
  const timers = [];
  const localState = {
    map: {}, ids: {}, error: "", loading: false, context: null,
    drawer: { num: null, tab: null, seq: 0 },
    reloadRetryScheduled: false, apiRetryScheduled: false
  };
  const sandbox = {
    state: localState,
    console: { warn: (...args) => warnings.push(args.join(" ")) },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    send: async (msg) => {
      sent.push(msg);
      return responses.shift();
    },
    decorateAll: () => {},
    syncDrawerTitle: () => {}
  };
  vm.runInNewContext(
    ORDERS_REFRESH_BLOCK + "\n;globalThis.__api = { refresh, state };",
    sandbox,
    { filename: ORDERS_FILE }
  );
  return { refresh: sandbox.__api.refresh, state: localState, sent, warnings, timers };
}

const RES_503 = { ok: false, apiStatus: 503, apiKind: "transient", error: "Service Unavailable" };
const RES_401 = { ok: false, apiStatus: 401, apiKind: "auth", error: "Unauthorized" };
const RES_NETWORK = { ok: false, apiKind: "network", error: "Failed to fetch" };
const RES_OK = { ok: true, map: { "123": { id: 7, count: 1, text: "ok" } }, ids: { "123": 7 } };

async function runScheduledRetry(handle) {
  assert.equal(handle.timers.length, 1, "должен быть ровно один отложенный ретрай");
  handle.timers.shift().fn();
  // Ретрай вызывается без await внутри таймера — дожидаемся его микрозадач.
  await new Promise((resolve) => setImmediate(resolve));
}

function loadOrdersClassifier() {
  const sandbox = {};
  vm.runInNewContext(
    ORDERS_BLOCK +
      "\n;globalThis.__api = { classifyOrdersMapError, sanitizeOrdersMapError," +
      " ORDERS_MAP_AUTH_ERROR, ORDERS_MAP_NETWORK_ERROR };",
    sandbox,
    { filename: ORDERS_FILE }
  );
  return sandbox.__api;
}

const TOKEN_HINT = /токен/i;

test("classifyCrmfixApiError: только 401 и 403 дают сообщение об истёкшем токене", () => {
  for (const status of [401, 403]) {
    const info = classifyCrmfixApiError(status);
    assert.equal(info.kind, "auth");
    assert.equal(info.transient, false);
    assert.equal(info.message, CRMFIX_AUTH_ERROR_MESSAGE);
  }
});

test("classifyCrmfixApiError: 408/429/5xx — временный сбой, а не токен", () => {
  for (const status of [408, 429, 500, 502, 503, 504]) {
    const info = classifyCrmfixApiError(status);
    assert.equal(info.kind, "transient", `статус ${status}`);
    assert.equal(info.transient, true, `статус ${status}`);
    assert.match(info.message, new RegExp(`CrmFix временно недоступен \\(${status}\\), попробуйте позже\\.`));
    assert.doesNotMatch(info.message, TOKEN_HINT, `статус ${status} не должен упоминать токен`);
  }
});

test("classifyCrmfixApiError: прочие 4xx — нейтральная ошибка, не auth и не transient", () => {
  const info = classifyCrmfixApiError(400);
  assert.equal(info.kind, "error");
  assert.equal(info.transient, false);
  assert.doesNotMatch(info.message, TOKEN_HINT);
  assert.match(info.message, /CrmFix вернул ошибку 400/);
});

test("sanitizeApiDetail: HTML и токены не проходят, короткий JSON-message проходит", () => {
  assert.equal(sanitizeApiDetail({ error: { message: "<!DOCTYPE html><title>HTTP 503</title>" } }), "");
  assert.equal(sanitizeApiDetail({ error: { message: "Bearer eyJhbGciOiJIUzI1NiJ9" } }), "");
  assert.equal(sanitizeApiDetail({ error: { message: "install_id=abc" } }), "");
  assert.equal(sanitizeApiDetail("plain text"), "");
  assert.equal(sanitizeApiDetail({ error: { message: "Свойство не найдено" } }), "Свойство не найдено");
});

test("classifyOrdersMapError: 401/403 → токен истёк, без повторов", () => {
  const { classifyOrdersMapError, ORDERS_MAP_AUTH_ERROR } = loadOrdersClassifier();
  for (const status of [401, 403]) {
    const info = classifyOrdersMapError({ apiStatus: status, apiKind: "auth" });
    assert.equal(info.kind, "auth");
    assert.equal(info.retryable, false);
    assert.equal(info.message, ORDERS_MAP_AUTH_ERROR);
  }
});

test("classifyOrdersMapError: 503/500/502/504/429 → временное сообщение, никогда не «токен»", () => {
  const { classifyOrdersMapError } = loadOrdersClassifier();
  for (const status of [503, 500, 502, 504, 429]) {
    const info = classifyOrdersMapError({ apiStatus: status, apiKind: "transient" });
    assert.equal(info.kind, "transient", `статус ${status}`);
    assert.equal(info.retryable, true, `статус ${status} допускает одну тихую попытку`);
    assert.match(info.message, new RegExp(`CrmFix временно недоступен \\(${status}\\), попробуйте позже\\.`));
    assert.doesNotMatch(info.message, TOKEN_HINT, `статус ${status} не должен упоминать токен`);
  }
});

test("classifyOrdersMapError: сеть/оффлайн → отдельное сообщение", () => {
  const { classifyOrdersMapError, ORDERS_MAP_NETWORK_ERROR } = loadOrdersClassifier();
  const byKind = classifyOrdersMapError({ apiKind: "network" });
  assert.equal(byKind.kind, "network");
  assert.equal(byKind.message, ORDERS_MAP_NETWORK_ERROR);

  // Фон может не успеть проставить apiKind — текстовая эвристика тоже работает.
  const byText = classifyOrdersMapError({ error: "Failed to fetch" });
  assert.equal(byText.kind, "network");
  assert.equal(byText.message, ORDERS_MAP_NETWORK_ERROR);
  assert.doesNotMatch(byText.message, TOKEN_HINT);
});

test("classifyOrdersMapError: HTML-тело (503 proxy) не утекает в сообщение", () => {
  const { classifyOrdersMapError } = loadOrdersClassifier();
  const html = "<!DOCTYPE html><html lang=\"ru\"><head><title>HTTP 503</title></head><body>maintenance</body></html>";

  const transient = classifyOrdersMapError({ apiKind: "transient", apiStatus: 503, error: html });
  assert.match(transient.message, /\(503\)/);
  assert.doesNotMatch(transient.message, /[<>]|DOCTYPE|maintenance/i);
  assert.doesNotMatch(transient.message, TOKEN_HINT);

  const generic = classifyOrdersMapError({ error: html });
  assert.doesNotMatch(generic.message, /[<>]|DOCTYPE|maintenance/i);
  assert.doesNotMatch(generic.message, TOKEN_HINT);
});

test("classifyOrdersMapError: JWT/токен/install_id в тексте вырезаются", () => {
  const { classifyOrdersMapError } = loadOrdersClassifier();
  for (const raw of [
    "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
    "Authorization: Basic abc",
    "install_id=deadbeef",
    "Set-Cookie: session=xyz"
  ]) {
    const info = classifyOrdersMapError({ error: raw });
    assert.doesNotMatch(info.message, /eyJ|Bearer|Authorization|install_id|Set-Cookie/i);
    assert.equal(info.message, "Не удалось загрузить данные заказов");
  }
});

test("background odata больше не встраивает тело ответа в сообщение", () => {
  // Раньше здесь было `String(text).slice(0, 300)` — 503 отдавал HTML прокси.
  assert.doesNotMatch(apiSource, /String\(text\)\.slice\(0, 300\)/);
  assert.match(apiSource, /classifyCrmfixApiError\(res\.status\)/);
  assert.match(apiSource, /classified\.kind === "error" \? sanitizeApiDetail\(data\) : ""/);
});

test("background слушатель передаёт apiStatus/apiKind/apiRetryable", () => {
  assert.match(backgroundSource, /apiStatus: status/);
  assert.match(backgroundSource, /apiKind: kind/);
  assert.match(backgroundSource, /apiRetryable: kind === "transient"/);
  // Поле transient остаётся зарезервированным под перезапуск service worker,
  // чтобы другие content-скрипты не начали агрессивно ретраить 5xx.
  assert.doesNotMatch(backgroundSource, /sendResponse\(\{[\s\S]{0,200}transient:/);
});

test("orders refresh: повторная попытка ограничена одной, без бесконечного таймера", () => {
  assert.match(ordersSource, /async function refresh\(force = false, allowRetry = true\)/);
  assert.match(ordersSource, /if \(allowRetry && \(state\.apiRetryScheduled \|\| state\.reloadRetryScheduled\)\) return;/);
  assert.match(ordersSource, /if \(info\.retryable && allowRetry\) \{/);
  assert.match(ordersSource, /refresh\(force, false\)/);
  assert.match(ordersSource, /state\.apiRetryScheduled = true/);
  assert.doesNotMatch(ordersSource, /if \(info\.retryable && allowRetry && !state\.apiRetryScheduled\)/);
  assert.doesNotMatch(ordersSource, /console\.warn\("\[crmfix\] ORDERS_COMMENT_MAP:", state\.error\)/);
  // Классификатор используется в refresh, а не сырой res.error.
  assert.match(ordersSource, /const info = classifyOrdersMapError\(res\);/);
});

test("orders refresh: 503 → одна тихая попытка, затем ровно один спокойный warn", async () => {
  const handle = loadOrdersRefresh([RES_503, RES_503]);

  await handle.refresh();
  assert.equal(handle.sent.length, 1);
  assert.equal(handle.warnings.length, 0, " warning до ретрая писать нельзя");
  assert.equal(handle.state.apiRetryScheduled, true);
  assert.equal(handle.timers[0].ms, 800);

  // Фокус/visibilitychange во время ожидания: ни лишнего запроса, ни warning.
  await handle.refresh();
  assert.equal(handle.sent.length, 1);
  assert.equal(handle.warnings.length, 0);

  await runScheduledRetry(handle);
  assert.equal(handle.sent.length, 2, "всего должно быть два запроса");
  assert.equal(handle.warnings.length, 1, "warning пишется только после второй попытки");
  assert.match(handle.warnings[0], /^\[crmfix\] ORDERS_COMMENT_MAP: CrmFix временно недоступен \(503\), попробуйте позже\.$/);
  assert.doesNotMatch(handle.warnings[0], /\bat\s|Error:|Service Unavailable/);
  assert.equal(handle.timers.length, 0, "третьего ретрая быть не должно");
  assert.equal(handle.state.apiRetryScheduled, false);
});

test("orders refresh: успешный ретрай очищает ошибку и не пишет warn", async () => {
  const handle = loadOrdersRefresh([RES_503, RES_OK]);

  await handle.refresh();
  await runScheduledRetry(handle);

  assert.equal(handle.sent.length, 2);
  assert.equal(handle.warnings.length, 0);
  assert.equal(handle.state.error, "");
  assert.deepEqual(handle.state.map, RES_OK.map);
  assert.deepEqual(handle.state.ids, RES_OK.ids);
});

test("orders refresh: 401 и сеть не ретраятся и дают по одному warn", async () => {
  for (const [res, expected] of [
    [RES_401, /токен/i],
    [RES_NETWORK, /Нет связи с CrmFix/]
  ]) {
    const handle = loadOrdersRefresh([res]);
    await handle.refresh();
    assert.equal(handle.sent.length, 1);
    assert.equal(handle.timers.length, 0);
    assert.equal(handle.warnings.length, 1);
    assert.match(handle.warnings[0], expected);
  }
});

test("orders refresh: transient перезапуска — одна тихая попытка без warn", async () => {
  const restarting = { ok: false, transient: true, error: "Связь с расширением прервалась." };
  const handle = loadOrdersRefresh([restarting, restarting]);

  await handle.refresh();
  assert.equal(handle.warnings.length, 0);
  assert.equal(handle.timers[0].ms, 1500);
  await handle.refresh();
  assert.equal(handle.sent.length, 1);

  await runScheduledRetry(handle);
  assert.equal(handle.sent.length, 2);
  assert.equal(handle.warnings.length, 0);
  assert.equal(handle.timers.length, 0);
});
