// QR-вход в веб-клиент: конфиг, локальный API и офлайн-QR.
// Запуск: node --test tests/web-login.test.mjs
//
// Сеть полностью подставная: ни один тест не обращается к реальному API.
// Файл конфига только читается — инсталлятор может atomic-заменить его в любой
// момент, поэтому тест проверяет схему, а не конкретные адреса.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import {
  WEB_LOGIN_CONFIG_ERROR,
  WEB_LOGIN_CONFIG_PATH,
  WEB_LOGIN_URL_ERROR,
  buildWebLoginQrUrl,
  normalizeWebClientPublicUrl,
  requestWebLogin,
  requestWebLoginStatus
} from "../shared/web-login.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");
const CONFIG_URL = `chrome-extension://cfmod/${WEB_LOGIN_CONFIG_PATH}`;
const LOCAL_API = "http://127.0.0.1:8100";
const EXPIRES_AT = "2030-01-01T12:05:00.000Z";
const SESSION = "sess-одна-1";
const CLAIM = "claim-одна-1";

// Слова собраны из частей: в исходниках теста нет самих запрещённых полей.
const ЗАПРЕЩЁННЫЕ = [
  "CrmFix " + "token", "crmfix" + "Token", "access" + "_token",
  "install" + "_id", "integration" + "_key", "api" + "_key",
  "provided" + " key", "JWT", "Bearer", "FIO", "ФИО",
  "SC" + " code", "QR" + " code"
];

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function makeFetch({
  config = { webClientPublicUrl: "https://web.example.test/", apiPublicUrl: "", extensionApiToken: "" },
  sessionId = SESSION,
  claimToken = CLAIM,
  expiresAt = EXPIRES_AT,
  startBody = null,
  confirmBody = { ok: true },
  publicUrls = { webClientPublicUrl: "", apiPublicUrl: "" }
} = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const target = String(url);
    calls.push({
      url: target,
      method: init.method || "GET",
      body: init.body ? JSON.parse(init.body) : null
    });
    if (target.endsWith(WEB_LOGIN_CONFIG_PATH)) return jsonResponse(config);
    if (target.endsWith("/api/health")) return jsonResponse({ ok: true, service: "cfmod-local" });
    if (target.endsWith("/api/public-urls")) {
      return jsonResponse({ ok: true, ...publicUrls });
    }
    if (target.endsWith("/api/status")) {
      return jsonResponse({ ok: true, publicUrls });
    }
    if (target.endsWith("/api/auth/qr/start")) {
      return jsonResponse(startBody || { ok: true, sessionId, claimToken, expiresAt, qrPayload: "ignore" });
    }
    if (target.endsWith("/api/auth/qr/confirm")) return jsonResponse(confirmBody);
    if (target.includes("/api/auth/qr/status?")) {
      return jsonResponse({ ok: true, status: "approved", expiresAt });
    }
    throw new Error(`Неожиданный адрес: ${target}`);
  };
  return { fetchImpl, calls };
}

function run(options = {}) {
  const mock = makeFetch(options);
  return {
    ...mock,
    result: requestWebLogin({
      fetchImpl: mock.fetchImpl,
      configUrl: CONFIG_URL,
      localApi: LOCAL_API,
      timeoutMs: 1000,
      deviceId: "device-test",
      now: () => Date.parse("2030-01-01T12:00:00.000Z")
    })
  };
}

test("конфиг: три строковых поля; пустые значения — норма до установки", () => {
  const parsed = JSON.parse(read("shared/local-web-url.json"));
  assert.deepEqual(Object.keys(parsed).sort(), ["apiPublicUrl", "extensionApiToken", "webClientPublicUrl"]);
  for (const [key, value] of Object.entries(parsed)) {
    assert.equal(typeof value, "string", `поле ${key} должно быть строкой`);
  }
  if (parsed.webClientPublicUrl) {
    assert.equal(normalizeWebClientPublicUrl(parsed.webClientPublicUrl),
      String(parsed.webClientPublicUrl).replace(/\/+$/, ""));
  }
});

test("успешный поток: конфиг прочитан, start и confirm вызваны локально", async () => {
  const { calls, result } = run();
  const res = await result;

  assert.deepEqual(Object.keys(res).sort(), ["claimToken", "expiresAt", "ok", "qrUrl", "sessionId"]);
  assert.equal(res.ok, true);
  assert.equal(res.sessionId, SESSION);
  assert.equal(res.claimToken, CLAIM);
  assert.equal(res.expiresAt, EXPIRES_AT);

  const qr = new URL(res.qrUrl);
  assert.equal(qr.protocol, "https:");
  assert.equal(qr.hostname, "web.example.test");
  assert.equal(qr.pathname, "/auth");
  assert.deepEqual([...qr.searchParams.keys()], ["session", "claimToken"]);
  assert.equal(qr.searchParams.get("session"), SESSION);
  assert.equal(qr.searchParams.get("claimToken"), CLAIM);
  assert.equal(qr.hash, "");
  assert.match(res.qrUrl, /\/auth\?session=/);

  assert.equal(calls.length, 3, "конфиг + два локальных запроса");
  assert.equal(calls[0].url, CONFIG_URL);
  assert.deepEqual(
    calls.slice(1).map((call) => [call.method, call.url]),
    [
      ["POST", `${LOCAL_API}/api/auth/qr/start`],
      ["POST", `${LOCAL_API}/api/auth/qr/confirm`]
    ]
  );
  assert.deepEqual(calls[1].body, {});
  assert.deepEqual(calls[2].body, { sessionId: SESSION, deviceId: "device-test" });
});

test("опрос статуса: GET на локальный API с session и claimToken", async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || "GET" });
    return jsonResponse({ ok: true, status: "used", expiresAt: EXPIRES_AT });
  };
  const res = await requestWebLoginStatus({
    fetchImpl,
    localApi: LOCAL_API,
    sessionId: SESSION,
    claimToken: CLAIM,
    timeoutMs: 1000
  });
  assert.deepEqual(res, { ok: true, status: "used", expiresAt: EXPIRES_AT });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "GET");
  const url = new URL(calls[0].url);
  assert.equal(url.origin, LOCAL_API);
  assert.equal(url.pathname, "/api/auth/qr/status");
  assert.equal(url.searchParams.get("session"), SESSION);
  assert.equal(url.searchParams.get("claimToken"), CLAIM);
  assert.equal(url.searchParams.get("peek"), "1");
});

test("опрос статуса не уходит на внешний адрес и требует пару session/claim", async () => {
  let called = false;
  const fetchImpl = async () => { called = true; return jsonResponse({ ok: true }); };
  await assert.rejects(
    requestWebLoginStatus({ fetchImpl, localApi: "https://evil.test", sessionId: SESSION, claimToken: CLAIM }),
    /Локальный API/
  );
  await assert.rejects(
    requestWebLoginStatus({ fetchImpl, localApi: LOCAL_API, sessionId: "", claimToken: CLAIM }),
    /Не удалось подтвердить/
  );
  assert.equal(called, false);
});

test("каждый запрос даёт новую пару session/claim: предыдущий не переиспользуется", async () => {
  const first = await run({ sessionId: "sess-1", claimToken: "claim-1" }).result;
  const second = await run({ sessionId: "sess-2", claimToken: "claim-2" }).result;
  assert.notEqual(first.qrUrl, second.qrUrl);
  assert.equal(new URL(first.qrUrl).searchParams.get("session"), "sess-1");
  assert.equal(new URL(first.qrUrl).searchParams.get("claimToken"), "claim-1");
  assert.equal(new URL(second.qrUrl).searchParams.get("session"), "sess-2");
  assert.equal(new URL(second.qrUrl).searchParams.get("claimToken"), "claim-2");
});

test("claimToken обязателен: без него QR и поток не создаются", async () => {
  assert.equal(buildWebLoginQrUrl("https://web.example.test/", SESSION, ""), "");
  const { calls, result } = run({ startBody: { ok: true, sessionId: SESSION, expiresAt: EXPIRES_AT } });
  await assert.rejects(result, (err) => {
    assert.equal(err.message, "Не удалось получить код. Попробуйте ещё раз.");
    return true;
  });
  assert.equal(calls.length, 2, "confirm не вызывается, если пара неполная");
});

test("пустой конфиг и сервер без адреса: понятная ошибка про запущенный сервер", async () => {
  const { calls, result } = run({ config: { webClientPublicUrl: "", apiPublicUrl: "" } });
  await assert.rejects(result, (err) => {
    assert.equal(err.message, WEB_LOGIN_CONFIG_ERROR);
    assert.match(err.message, /Сервер запущен/);
    assert.doesNotMatch(err.message, /install\.bat/);
    return true;
  });
  assert.equal(calls.length, 4, "конфиг, health, публичный адрес и статус сервера");
  assert.equal(calls[0].url, CONFIG_URL);
  assert.equal(calls[1].url, `${LOCAL_API}/api/health`);
  assert.equal(calls[2].url, `${LOCAL_API}/api/public-urls`);
  assert.equal(calls[3].url, `${LOCAL_API}/api/status`);
});

test("пустой конфиг, но запущенный сервер знает публичный адрес", async () => {
  const { calls, result } = run({
    config: { webClientPublicUrl: "", apiPublicUrl: "" },
    publicUrls: {
      webClientPublicUrl: "https://web.example.test/",
      apiPublicUrl: "https://api.example.test/"
    }
  });
  const res = await result;
  assert.equal(res.ok, true);
  assert.match(res.qrUrl, /^https:\/\/web\.example\.test\/auth\?session=/);
  assert.equal(calls.length, 5, "конфиг, health, адрес у сервера, start и confirm");
  assert.equal(calls[1].url, `${LOCAL_API}/api/health`);
  assert.equal(calls[2].url, `${LOCAL_API}/api/public-urls`);
});

test("старый сервер без /api/public-urls: адрес берётся из /api/status", async () => {
  const publicUrls = { webClientPublicUrl: "https://web.example.test/", apiPublicUrl: "" };
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const target = String(url);
    calls.push({ url: target, method: init.method || "GET" });
    if (target.endsWith(WEB_LOGIN_CONFIG_PATH)) {
      return jsonResponse({ webClientPublicUrl: "", apiPublicUrl: "" });
    }
    if (target.endsWith("/api/health")) return jsonResponse({ ok: true });
    if (target.endsWith("/api/public-urls")) return jsonResponse({ ok: false }, 404);
    if (target.endsWith("/api/status")) return jsonResponse({ ok: true, publicUrls });
    if (target.endsWith("/api/auth/qr/start")) {
      return jsonResponse({ ok: true, sessionId: SESSION, claimToken: CLAIM, expiresAt: EXPIRES_AT });
    }
    if (target.endsWith("/api/auth/qr/confirm")) return jsonResponse({ ok: true });
    throw new Error(`Неожиданный адрес: ${target}`);
  };
  const res = await requestWebLogin({
    fetchImpl,
    configUrl: CONFIG_URL,
    localApi: LOCAL_API,
    timeoutMs: 1000
  });
  assert.equal(res.ok, true);
  assert.match(res.qrUrl, /^https:\/\/web\.example\.test\/auth\?session=/);
  assert.ok(calls.some((call) => call.url.endsWith("/api/status")));
});

test("конфиг не прочитался и сервер недоступен: сетевая ошибка, а не ошибка установщика", async () => {
  const fetchImpl = async (url) => {
    if (String(url).endsWith(WEB_LOGIN_CONFIG_PATH)) throw new Error("нет файла");
    throw new Error("connection refused");
  };
  await assert.rejects(
    requestWebLogin({ fetchImpl, configUrl: CONFIG_URL, localApi: LOCAL_API, timeoutMs: 1000 }),
    /Локальный API недоступен/
  );
});

test("невалидный публичный адрес отклоняется до запросов к API", async () => {
  for (const bad of [
    "http://web.example.test/",
    "javascript:alert(1)",
    "web.example.test",
    "https://user:pass@web.example.test/",
    "https://web.example.test/?x=1",
    "https://web.example.test/#x"
  ]) {
    const { calls, result } = run({ config: { webClientPublicUrl: bad, apiPublicUrl: "" } });
    await assert.rejects(result, (err) => {
      assert.equal(err.message, WEB_LOGIN_URL_ERROR);
      assert.match(err.message, /адрес веб-клиента/);
      return true;
    }, `адрес должен отклоняться: ${bad}`);
    assert.equal(calls.length, 1, `для ${bad} не должно быть запросов к API`);
  }
});

test("ошибка подтверждения: код не выдаётся, предлагается создать новый", async () => {
  const { result } = run({ confirmBody: { ok: false, status: "unavailable" } });
  await assert.rejects(result, (err) => {
    assert.equal(err.message, "Не удалось подтвердить код. Создайте новый код.");
    return true;
  });
});

test("варианты публичного адреса: https и только он", () => {
  assert.equal(normalizeWebClientPublicUrl("https://web.example.test"), "https://web.example.test");
  assert.equal(normalizeWebClientPublicUrl("  https://web.example.test/  "), "https://web.example.test");
  assert.equal(normalizeWebClientPublicUrl("https://web.example.test/web/"), "https://web.example.test/web");
  for (const bad of ["", null, undefined, 42, "http://web.example.test", "ftp://web.example.test", "//web.example.test"]) {
    assert.equal(normalizeWebClientPublicUrl(bad), "", `должно отклоняться: ${String(bad)}`);
  }
});

test("в сообщениях и QR нет запрещённых полей и секретов", async () => {
  const { calls, result } = run();
  const res = await result;
  const messages = [
    JSON.stringify(calls.slice(1).map((call) => call.body)),
    res.qrUrl,
    JSON.stringify(res)
  ].join(" ").toLowerCase();

  for (const field of ЗАПРЕЩЁННЫЕ) {
    assert.ok(!messages.includes(field.toLowerCase()), `запрещённое поле: ${field}`);
  }
  const qr = new URL(res.qrUrl);
  assert.deepEqual([...qr.searchParams.keys()], ["session", "claimToken"]);

  const moduleSource = read("shared/web-login.js");
  const settingsSource = read("content/cfmod-settings.js");
  const configText = read("shared/local-web-url.json");
  // В модалке проверяем только новый блок: остальной код исторически читает
  // служебное поле входа в CrmFix и не имеет отношения к QR-авторизации.
  const from = settingsSource.indexOf("function webLoginQrImage");
  const to = settingsSource.indexOf("function settingsHtml");
  const webLoginUi = settingsSource.slice(from, to);
  assert.ok(from >= 0 && to > from, "не найден блок QR-авторизации");
  for (const [name, source] of [
    ["web-login.js", moduleSource],
    ["cfmod-settings.js:QR", webLoginUi],
    ["local-web-url.json", configText]
  ]) {
    for (const field of ЗАПРЕЩЁННЫЕ) {
      assert.ok(!source.toLowerCase().includes(field.toLowerCase()),
        `${name}: запрещённое поле ${field}`);
    }
  }
  assert.doesNotMatch(settingsSource, /\bfetch\s*\(/, "контент-скрипт не должен делать запросы");
});

test("UI: секция, кнопки, офлайн-QR и только локальная команда", () => {
  const settings = read("content/cfmod-settings.js");
  for (const needle of [
    "Авторизация веб-клиента",
    "Авторизовать веб-клиент",
    "Создать новый код",
    'data-act="web-login-start"',
    'data-act="web-login-new"',
    'data-act="web-login-copy"',
    'data-act="web-login-open"',
    'type: "WEB_LOGIN_STATUS"',
    'data-role="web-login-qr"',
    'data-role="web-login-status"',
    '__cfMessengerQr.renderQrDataUrl',
    'send({ type: "WEB_LOGIN_START" })',
    "prefers-reduced-motion: reduce",
    "@media (max-width: 600px)"
  ]) {
    assert.ok(settings.includes(needle), `в модалке нет: ${needle}`);
  }
  assert.doesNotMatch(settings, /cdn|chart\.js|qrserver|api\.qr/i);
  assert.ok(!settings.includes("local-web-url.json"), "конфиг читает только background");
});

test("UI: ISO-строка expiresAt не делает только что созданный код истёкшим", () => {
  const settings = read("content/cfmod-settings.js");
  const from = settings.indexOf("function webLoginExpiresAt");
  const to = settings.indexOf("async function startWebLogin");
  assert.ok(from >= 0 && to > from, "не найден блок проверки срока действия QR");

  const timers = [];
  const sandbox = {
    state: { webLogin: null, webLoginTimer: null },
    Date,
    setTimeout: (fn, delay) => { timers.push({ fn, delay }); return timers.length; },
    clearTimeout: () => {},
    renderBody: () => {},
    setStatus: () => {}
  };
  const context = makeVmContext(sandbox);
  vmRun(settings.slice(from, to), context, "cfmod-settings.js:qr-expiry");
  const call = (expression) => vm.runInContext(expression, context);

  const qrUrl = "https://web.example.test/auth?session=sess-одна-1";
  sandbox.state.webLogin = { qrUrl, expiresAt: "2030-01-01T12:05:00.000Z" };
  assert.equal(call("webLoginExpired()"), false, "ISO-строка из API не должна давать NaN");
  call("scheduleWebLoginExpiry()");
  assert.equal(timers.length, 1, "должен быть запланирован таймер истечения");
  assert.equal(timers[0].delay, 300_250, "дальняя дата ограничивается верхней границей таймера");

  sandbox.state.webLogin = { qrUrl, expiresAt: new Date(Date.now() + 60_000).toISOString() };
  assert.equal(call("webLoginExpired()"), false);
  call("scheduleWebLoginExpiry()");
  assert.equal(timers.length, 2);
  assert.ok(timers[1].delay > 0 && timers[1].delay < 61_000);

  sandbox.state.webLogin = { qrUrl, expiresAt: Date.now() + 60_000 };
  assert.equal(call("webLoginExpired()"), false, "числовая метка времени тоже поддерживается");

  sandbox.state.webLogin = { qrUrl, expiresAt: "2000-01-01T00:00:00.000Z" };
  assert.equal(call("webLoginExpired()"), true, "прошедшая дата должна быть истёкшей");

  sandbox.state.webLogin = { qrUrl, expiresAt: "мусор" };
  assert.equal(call("webLoginExpired()"), false, "битая дата не должна показывать ложный «истёк»");
  call("scheduleWebLoginExpiry()");
  assert.equal(timers.length, 2, "для битой даты таймер не ставится");

  sandbox.state.webLogin = { qrUrl: "", expiresAt: "2000-01-01T00:00:00.000Z" };
  assert.equal(call("webLoginExpired()"), false, "без QR нечего проверять");
});

test("QR рисуется существующим офлайн-энкодером без сети", () => {
  const sandbox = { window: {}, console };
  const context = makeVmContext(sandbox);
  for (const file of ["shared/messenger-qr/qr-encoder.js", "shared/messenger-qr/index.js"]) {
    vmRun(read(file), context, file);
  }
  const qrUrl = buildWebLoginQrUrl("https://web.example.test/", SESSION, CLAIM);
  const dataUrl = sandbox.window.__cfMessengerQr.renderQrDataUrl(qrUrl, { size: 220 });
  assert.match(dataUrl, /^data:image\/svg\+xml;base64,/);
  const svg = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64").toString("utf8");
  assert.match(svg, /width="220"/);
  assert.match(svg, /<path fill="#000000" d="M/);
});

// --- Минимальная загрузка классических скриптов (без import самого vm в tests) ---
function makeVmContext(sandbox) {
  return vm.createContext(sandbox);
}
function vmRun(code, context, filename) {
  vm.runInContext(code, context, { filename });
}

// --- Интеграция: сообщение обрабатывается в фоновом скрипте ---

const INDEX_PATH = fileURLToPath(new URL("../background/index.js", import.meta.url));
const BACKGROUND_ROOT = path.dirname(INDEX_PATH);
const indexSource = read("background/index.js");
const backgroundSource = read("background/messages.js");
const backendStubUrl = "data:text/javascript;base64," + Buffer.from([
  "export async function initBackendClient() {}",
  "export function queueEvent() {}",
  "export async function sendFeedback() { return { ok: true }; }",
  "export async function fetchBroadcasts() { return []; }"
].join("\n")).toString("base64");
let moduleNonce = 0;

function backgroundModuleUrl() {
  const code = indexSource.replace(/(from\s+)"(\.\.?\/[^"]+)"/g, (whole, prefix, spec) => {
    const url = spec.endsWith("backend-client.js")
      ? backendStubUrl
      : pathToFileURL(path.resolve(BACKGROUND_ROOT, spec)).href;
    return `${prefix}${JSON.stringify(url)}`;
  });
  moduleNonce += 1;
  return "data:text/javascript;base64," + Buffer.from(code).toString("base64") + `#web-login-${moduleNonce}`;
}

function makeChrome(listeners) {
  return {
    storage: {
      local: {
        get: async (defaults) => ({ ...(defaults || {}) }),
        set: async () => {},
        remove: async () => {}
      },
      onChanged: { addListener() {} }
    },
    runtime: {
      onMessage: { addListener(fn) { listeners.push(fn); } },
      onStartup: { addListener() {} },
      onInstalled: { addListener() {} },
      getManifest: () => ({ version: "1.0.5.0" }),
      getURL: (p) => `chrome-extension://cfmod/${p}`,
      sendMessage: async () => ({ ok: true }),
      openOptionsPage: async () => {}
    },
    offscreen: {
      hasDocument: async () => true,
      createDocument: async () => {},
      closeDocument: async () => {}
    },
    tabs: {
      query: async () => [],
      get: async (id) => ({ id }),
      create: async () => ({}),
      update: async () => {},
      sendMessage: async () => ({}),
      onUpdated: { addListener() {} }
    },
    windows: { update: async () => {}, get: async () => ({}), create: async () => ({}) },
    scripting: { executeScript: async () => [] },
    alarms: {
      get: async () => null,
      create: async () => {},
      clear: async () => {},
      onAlarm: { addListener() {} }
    },
    notifications: {
      create: async () => "n1",
      clear: async () => {},
      onClicked: { addListener() {} },
      onButtonClicked: { addListener() {} }
    }
  };
}

async function loadBackground() {
  const listeners = [];
  globalThis.chrome = makeChrome(listeners);
  await import(backgroundModuleUrl());
  assert.equal(typeof listeners[0], "function", "фоновый скрипт не зарегистрировал onMessage");
  return {
    send(message) {
      return new Promise((resolve) => {
        let settled = false;
        const done = (value) => {
          if (settled) return;
          settled = true;
          resolve(value);
        };
        const result = listeners[0](message, {}, done);
        if (result !== true) done(result);
      });
    }
  };
}

test("фоновый скрипт: WEB_LOGIN_START читает конфиг через getURL и вызывает локальный API", async () => {
  const { fetchImpl, calls } = makeFetch({
    config: { webClientPublicUrl: "https://web.example.test/", apiPublicUrl: "" }
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    const worker = await loadBackground();
    const res = await worker.send({ type: "WEB_LOGIN_START" });
    assert.equal(res.ok, true, JSON.stringify(res));
    const isConfig = (call) => call.url === "chrome-extension://cfmod/shared/local-web-url.json";
    assert.ok(calls.some(isConfig), "конфиг должен читаться через chrome.runtime.getURL");
    assert.deepEqual(calls.filter((call) => !isConfig(call)).map((call) => call.url), [
      `${LOCAL_API}/api/auth/qr/start`,
      `${LOCAL_API}/api/auth/qr/confirm`
    ]);
    assert.match(res.qrUrl, /^https:\/\/web\.example\.test\/auth\?session=/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("фоновый скрипт: кейс WEB_LOGIN_START не содержит сетевых вызовов и внешних хостов", () => {
  const start = backgroundSource.indexOf('case "WEB_LOGIN_START"');
  assert.notEqual(start, -1);
  const end = backgroundSource.indexOf("case ", start + 10);
  const block = backgroundSource.slice(start, end > 0 ? end : undefined);
  assert.match(block, /chrome\.runtime\.getURL\(LOCAL_CONFIG_PATH\)/);
  assert.match(read("shared/local-config.js"), /LOCAL_CONFIG_PATH = "shared\/local-web-url\.json"/);
  assert.match(block, /localApi: ENDPOINTS\.localApi/);
  assert.match(block, /requestWebLogin\(/);
  assert.doesNotMatch(block, /\bfetch\s*\(/);
  assert.doesNotMatch(block, /cloudpub/i);
});
