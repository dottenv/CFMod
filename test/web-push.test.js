import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto";
import path from "node:path";
import test from "node:test";
import { ENDPOINTS } from "../src/constants.js";
import { config as baseConfig } from "../src/config.js";
import { ScheduleBulkSchema, ScheduleTemplateSchema, PushSubscriptionSchema } from "../src/schemas.js";
import { createSchedule } from "../src/schedule.js";
import { createLocalServer } from "../src/server.js";
import { createWebPush } from "../src/web-push.js";
import { makeTask, mockFetch, tempDir, tempStore } from "./helpers.js";

const LOCAL_HOST = new URL(ENDPOINTS.localApi).host;

async function adminCookie(server) {
  const started = await server.accounts.start();
  await server.accounts.confirm(started.sessionId, { req: { headers: { host: LOCAL_HOST } } });
  const response = {
    headers: {},
    setHeader(name, value) {
      this.headers[name] = value;
    }
  };
  const status = await server.accounts.status(started.sessionId, started.claimToken, response);
  assert.equal(status.status, "approved");
  const raw = response.headers["Set-Cookie"];
  return raw.slice("cfmod_session=".length, raw.indexOf(";"));
}

async function startServer(t) {
  const dir = await tempDir(t);
  const server = await createLocalServer({
    config: {
      ...baseConfig,
      host: "127.0.0.1",
      port: 0,
      dataFile: path.join(dir, "state.json"),
      extensionApiToken: "",
      mainPollEnabled: false,
      outboxEnabled: false
    },
    fetchImpl: mockFetch(() => ({ ok: true, status: 201 }))
  });
  await server.start();
  t.after(() => server.stop());
  return { server, base: `http://127.0.0.1:${server.server.address().port}` };
}

function jsonPost(body) {
  return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

function hkdf(ikm, salt, info, length) {
  return Buffer.from(hkdfSync("sha256", ikm, salt, info, length));
}

function createBrowserSubscription(endpoint = "https://push.example.test/sub/1") {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(32);
  return {
    subscription: {
      endpoint,
      keys: {
        p256dh: ecdh.getPublicKey().toString("base64url"),
        auth: auth.toString("base64url")
      },
      expirationTime: null
    },
    ecdh,
    auth
  };
}

function decryptPayload(body, browser) {
  const salt = body.subarray(0, 16);
  const keyIdLength = body[20];
  const asPublic = body.subarray(21, 21 + keyIdLength);
  const ciphertext = body.subarray(21 + keyIdLength);
  const shared = browser.ecdh.computeSecret(asPublic);
  const ikm = hkdf(
    shared,
    salt,
    Buffer.concat([Buffer.from("WebPush: info\0"), browser.ecdh.getPublicKey(), browser.auth]),
    32
  );
  const cek = hkdf(ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12);
  const tag = ciphertext.subarray(ciphertext.length - 16);
  const encrypted = ciphertext.subarray(0, ciphertext.length - 16);
  const decipher = createDecipheriv("aes-128-gcm", cek, nonce, { authTagLength: 16 });
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return JSON.parse(plain.subarray(0, plain.length - 1).toString("utf8"));
}

function verifyVapid(authorization, vapid) {
  const token = /vapid t=([^,]+),k=/.exec(authorization)?.[1];
  assert.ok(token, "Authorization содержит токен VAPID");
  const [header, payload, signature] = token.split(".");
  const jwk = { kty: vapid.kty, crv: vapid.crv, x: vapid.x, y: vapid.y };
  const key = createPublicKey({ key: jwk, format: "jwk" });
  assert.equal(
    verify(
      "sha256",
      Buffer.from(`${header}.${payload}`),
      key,
      Buffer.from(signature, "base64url")
    ),
    true
  );
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
}

test("push: VAPID-ключ создаётся один раз и не отдаёт приватную часть", async (t) => {
  const store = await tempStore(t);
  const push = createWebPush({ store, fetchImpl: mockFetch(() => ({ status: 201 })) });
  const first = await push.publicKey();
  const second = await push.publicKey();
  assert.equal(first, second);
  assert.equal(Buffer.from(first, "base64url").length, 65);
  const state = await store.read();
  assert.ok(state.webPush.vapid.privateKey.d, "приватный ключ хранится локально");
  const status = await push.status();
  assert.equal(status.configured, true);
  assert.deepEqual(Object.keys(status).sort(), ["configured", "ok", "subscriptions"]);
});

test("push: подписка проходит схему и шифрование сообщения расшифровывается браузером", async (t) => {
  const store = await tempStore(t);
  const browser = createBrowserSubscription();
  let captured = null;
  const push = createWebPush({
    store,
    fetchImpl: mockFetch((url, init) => {
      captured = { url, init };
      return { ok: true, status: 201 };
    })
  });
  const parsed = PushSubscriptionSchema.safeParse(browser.subscription);
  assert.equal(parsed.success, true);
  await push.subscribe({ ...browser.subscription, clientId: "client-browser" }, { id: "u1", name: "Иван" });

  const payload = { title: "Назначена задача", body: "Проверка", url: "/", tag: "task-1" };
  const result = await push.send(browser.subscription, payload);
  assert.equal(result.sent, true);
  assert.equal(captured.url, browser.subscription.endpoint);
  assert.equal(captured.init.headers["Content-Encoding"], "aes128gcm");
  assert.match(captured.init.headers.Authorization, /^vapid t=/);
  const token = verifyVapid(captured.init.headers.Authorization, (await store.read()).webPush.vapid.privateKey);
  assert.match(token.sub, /^mailto:/);
  assert.equal(token.aud, "https://push.example.test");
  assert.deepEqual(decryptPayload(captured.init.body, browser), payload);
});

test("push: уведомление уходит исполнителю, но не инициатору правки", async (t) => {
  const store = await tempStore(t);
  const browser = createBrowserSubscription();
  const calls = [];
  const push = createWebPush({
    store,
    fetchImpl: mockFetch((url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 201 };
    })
  });
  await push.subscribe(browser.subscription, { id: "u1", name: "Иван  Иванов" });
  const task = makeTask({ id: "task-1", title: "Позвонить клиенту", assignee: "Иван Иванов" });

  const skipped = await push.notifyTaskChanges({ tasks: [task], clientIds: [""] });
  assert.equal(skipped.sent, 1);
  assert.equal(calls.length, 1);
  assert.deepEqual(decryptPayload(calls[0].init.body, browser), {
    title: "Назначена задача",
    body: "Позвонить клиенту",
    url: "/",
    tag: "task-task-1",
    taskId: "task-1"
  });

  await push.subscribe({ ...browser.subscription, clientId: "client-browser" }, { id: "u1", name: "Иван Иванов" });
  const own = await push.notifyTaskChanges({ tasks: [task], clientIds: ["client-browser"] });
  assert.equal(own.sent, 0);
  assert.equal(calls.length, 1);
});

test("push: подписка с ответом 410 удаляется из состояния", async (t) => {
  const store = await tempStore(t);
  const browser = createBrowserSubscription();
  const push = createWebPush({ store, fetchImpl: mockFetch(() => ({ status: 410 })) });
  await push.subscribe(browser.subscription, { id: "u1", name: "Иван" });
  const result = await push.send(browser.subscription, { title: "Тест", body: "Текст" });
  assert.equal(result.reason, "gone");
  assert.equal((await push.status()).subscriptions, 0);
});

test("график: схемы массовой правки и шаблонов отклоняют мусор", () => {
  const shift = { start: "09:00", end: "18:00", code: "" };
  assert.equal(
    ScheduleBulkSchema.safeParse({
      month: "2026-12",
      cells: [{ serviceCenterId: "c1", employeeId: "e1", day: 17, shift }]
    }).success,
    true
  );
  assert.equal(
    ScheduleBulkSchema.safeParse({
      month: "2026-13",
      cells: [{ serviceCenterId: "c1", employeeId: "e1", day: 17, shift }]
    }).success,
    false
  );
  assert.equal(
    ScheduleBulkSchema.safeParse({
      month: "2026-12",
      cells: [{ serviceCenterId: "c1", employeeId: "e1", day: 17, shift: { start: "18:00", end: "09:00", code: "" } }]
    }).success,
    false
  );
  assert.equal(ScheduleTemplateSchema.safeParse({ name: "Утро", shift }).success, true);
  assert.equal(ScheduleTemplateSchema.safeParse({ name: "", shift }).success, false);
});

test("график: массовая правка меняет только выбранные ячейки, шаблоны CRUD", async (t) => {
  const store = await tempStore(t);
  const schedule = createSchedule({ store, now: () => Date.parse("2026-12-17T10:00:00.000Z") });
  await schedule.setShift({ month: "2026-12", serviceCenterId: "c1", employeeId: "e1", day: 1, shift: { start: "09:00", end: "18:00", code: "" } });

  const result = await schedule.setShifts({
    month: "2026-12",
    cells: [
      { serviceCenterId: "c1", employeeId: "e2", day: 2, shift: { start: "10:00", end: "19:00", code: "" } },
      { serviceCenterId: "c1", employeeId: "e1", day: 1, shift: null }
    ]
  });
  assert.equal(result.count, 2);
  const month = await schedule.readMonth("2026-12");
  assert.equal(month.shifts.length, 1);
  assert.equal(month.shifts[0].employeeId, "e2");
  assert.equal(month.shifts[0].day, 2);

  const saved = await schedule.saveTemplate({ name: "Утро", shift: { start: "09:00", end: "18:00", code: "" } });
  assert.equal(saved.template.name, "Утро");
  await schedule.saveTemplate({ id: saved.template.id, name: "Утро 2", shift: { start: "", end: "", code: "В" } });
  let templates = (await schedule.listTemplates()).templates;
  assert.equal(templates.length, 1);
  assert.equal(templates[0].name, "Утро 2");
  await schedule.removeTemplate(saved.template.id);
  templates = (await schedule.listTemplates()).templates;
  assert.equal(templates.length, 0);
});

test("HTTP: публичный VAPID, подписка по сессии и тестовая отправка", async (t) => {
  const { server, base } = await startServer(t);
  const key = await (await fetch(`${base}/api/push/vapid`)).json();
  assert.equal(typeof key.publicKey, "string");
  assert.equal(Buffer.from(key.publicKey, "base64url").length, 65);

  const browser = createBrowserSubscription();
  const denied = await fetch(`${base}/api/push/subscribe`, jsonPost(browser.subscription));
  assert.equal(denied.status, 401);

  const cookie = `cfmod_session=${await adminCookie(server)}`;
  const subscribed = await fetch(`${base}/api/push/subscribe`, {
    ...jsonPost({ ...browser.subscription, clientId: "client-http" }),
    headers: { "content-type": "application/json", cookie }
  });
  assert.equal(subscribed.status, 200);
  assert.equal((await subscribed.json()).ok, true);

  const status = await (await fetch(`${base}/api/push/status`)).json();
  assert.equal(status.subscriptions, 1);

  const sent = await fetch(`${base}/api/push/test`, { method: "POST", headers: { cookie } });
  assert.equal(sent.status, 200);
  assert.equal((await sent.json()).sent, 1);

  const removed = await fetch(`${base}/api/push/unsubscribe`, jsonPost({ endpoint: browser.subscription.endpoint }));
  assert.equal(removed.status, 200);
  assert.equal((await (await fetch(`${base}/api/push/status`)).json()).subscriptions, 0);
});

test("HTTP: массовая правка графика и шаблоны доступны по роли", async (t) => {
  const { server, base } = await startServer(t);
  const body = {
    month: "2026-12",
    cells: [
      { serviceCenterId: "sc-1", employeeId: "e1", day: 3, shift: { start: "09:00", end: "18:00", code: "" } },
      { serviceCenterId: "sc-1", employeeId: "e2", day: 4, shift: null }
    ]
  };
  const denied = await fetch(`${base}/api/schedule/bulk`, jsonPost(body));
  assert.equal(denied.status, 401);

  const cookie = `cfmod_session=${await adminCookie(server)}`;
  const bulk = await fetch(`${base}/api/schedule/bulk`, {
    ...jsonPost(body),
    headers: { "content-type": "application/json", cookie }
  });
  assert.equal(bulk.status, 200);
  assert.equal((await bulk.json()).count, 2);
  const month = await (await fetch(`${base}/api/schedule?month=2026-12`)).json();
  assert.deepEqual(month.shifts.map((shift) => [shift.employeeId, shift.day]), [["e1", 3]]);

  const template = { name: "Утро", shift: { start: "09:00", end: "18:00", code: "" } };
  const saved = await fetch(`${base}/api/schedule/templates`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify(template)
  });
  assert.equal(saved.status, 200);
  const created = (await saved.json()).template;
  const listed = await (await fetch(`${base}/api/schedule/templates`)).json();
  assert.equal(listed.templates.length, 1);
  assert.equal(listed.templates[0].name, "Утро");

  const removed = await fetch(`${base}/api/schedule/templates?id=${encodeURIComponent(created.id)}`, {
    method: "DELETE",
    headers: { cookie }
  });
  assert.equal(removed.status, 200);
  assert.deepEqual((await (await fetch(`${base}/api/schedule/templates`)).json()).templates, []);
});
