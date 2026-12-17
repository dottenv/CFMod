import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import test from "node:test";
import { ENDPOINTS } from "../src/constants.js";
import { config as baseConfig } from "../src/config.js";
import { createLocalServer } from "../src/server.js";
import { sha256Hex } from "../src/util.js";
import { createTestZip } from "../src/zip.js";
import { httpRequest, jsonResponse, makeChange, mockFetch, tempDir } from "./helpers.js";

async function setup(t) {
  const dir = await tempDir(t);
  const extensionDir = path.join(dir, "extension");
  await fs.mkdir(extensionDir);
  await fs.writeFile(path.join(extensionDir, "old.txt"), "prev");

  const zip = createTestZip({ "manifest.json": '{"version":"2.0.0.0"}' });
  const release = {
    version: "2.0.0.0",
    version_name: "Проверка",
    sha256: sha256Hex(zip),
    size: zip.length,
    files: ["manifest.json"],
    notes: "",
    minUpgradeFrom: null,
    publishedAt: "2026-01-01T00:00:00.000Z",
    active: true
  };
  const advert = {
    id: 7,
    title: "Заголовок",
    message: "Текст",
    url: "",
    notification_type: "advert",
    qr: false,
    intervalDays: 1
  };

  const calls = [];
  let server;
  const fetchImpl = mockFetch(async (url, init) => {
    calls.push({
      url,
      method: init?.method,
      headers: init?.headers ?? {},
      body: init?.body ? JSON.parse(init.body) : null
    });
    if (url.endsWith("/api/manifest")) {
      const state = await server.store.read();
      return jsonResponse({
        ok: true,
        latestVersion: release.version,
        releases: [release],
        announcements: [advert],
        commands: [
          {
            command_id: "command-1",
            target_device_id: state.deviceId,
            type: "RELOAD",
            payload: {},
            created_at: "2026-01-01T00:00:00.000Z",
            expires_at: "2030-01-01T00:00:00.000Z",
            ack_at: null
          }
        ]
      });
    }
    if (url.includes("/download")) {
      return { ok: true, status: 200, body: new Blob([zip]).stream() };
    }
    return jsonResponse({ ok: true });
  });

  server = await createLocalServer({
    config: {
      ...baseConfig,
      host: "127.0.0.1",
      port: 0,
      dataFile: path.join(dir, "state.json"),
      extensionDir,
      installedVersion: "1.0.0.0",
      extensionApiToken: "",
      mainPollEnabled: false,
      outboxEnabled: false
    },
    fetchImpl
  });
  await server.start();
  t.after(() => server.stop());
  const port = server.server.address().port;
  return { server, base: `http://127.0.0.1:${port}`, calls, release, extensionDir, dir };
}

async function api(base, route, init) {
  const response = await fetch(`${base}${route}`, init);
  const body = await response.json();
  return { status: response.status, body, headers: response.headers };
}

function post(body) {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  };
}

async function readChunk(reader, timeoutMs = 2000) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
  });
  try {
    return await Promise.race([reader.read(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

test("health/status, sync с идемпотентностью и CRUD без tombstones", async (t) => {
  const { base } = await setup(t);

  const health = await api(base, "/api/health");
  assert.equal(health.status, 200);
  assert.deepEqual(
    { ok: health.body.ok, service: health.body.service, version: health.body.version },
    { ok: true, service: "cfmod-local", version: baseConfig.version }
  );

  const status = await api(base, "/api/status");
  assert.equal(status.body.revision, 0);
  assert.match(status.body.deviceId, /^[0-9a-f-]{36}$/);

  const change = makeChange();
  const first = await api(base, "/api/sync", post({ changes: [change], since: 0 }));
  assert.equal(first.body.revision, 1);
  assert.equal(first.body.applied, 1);
  assert.equal(first.body.tasks.length, 1);
  assert.equal(first.body.tasks[0].deleted, false);

  const duplicate = await api(base, "/api/sync", post({ changes: [change], since: 0 }));
  assert.equal(duplicate.body.revision, 1);
  assert.equal(duplicate.body.applied, 0);

  const pull = await api(base, "/api/sync?since=0&limit=10");
  assert.equal(pull.body.tasks.length, 1);
  assert.equal(pull.body.limit, 10);

  const created = await api(base, "/api/tasks", post({ title: "Новая" }));
  assert.equal(created.status, 201);
  assert.match(created.body.task.id, /^task-/);
  const id = created.body.task.id;

  const patched = await api(base, `/api/tasks/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Изменённая", callRef: "игнорируется" })
  });
  assert.equal(patched.body.task.title, "Изменённая");
  assert.equal(patched.body.task.callRef, undefined);

  const moved = await api(base, `/api/tasks/${id}/status`, post({ status: "done" }));
  assert.equal(moved.body.task.status, "done");

  const removed = await api(base, `/api/tasks/${id}`, { method: "DELETE" });
  assert.equal(removed.body.task.deleted, true);

  const active = await api(base, "/api/tasks?status=done");
  assert.equal(active.body.tasks.length, 0);
  const withTombstone = await api(base, "/api/sync?since=1");
  assert.equal(withTombstone.body.tasks.length, 1);
  assert.equal(withTombstone.body.tasks[0].deleted, true);
});

test("SSE и long-poll fallback", async (t) => {
  const { base } = await setup(t);
  const created = await api(base, "/api/tasks", post({ title: "Для события" }));
  const revision = created.body.revision;

  const immediate = await api(base, `/api/events?since=0&timeout=1`);
  assert.equal(immediate.body.changed, true);
  assert.equal(immediate.body.revision, revision);

  const waiting = await api(base, `/api/events?since=${revision}&timeout=1`);
  assert.equal(waiting.body.changed, false);
  assert.equal(waiting.body.revision, revision);

  const controller = new AbortController();
  const stream = await fetch(`${base}/api/stream`, { signal: controller.signal });
  assert.match(stream.headers.get("content-type"), /text\/event-stream/);
  const reader = stream.body.getReader();
  try {
    const first = await readChunk(reader);
    assert.match(Buffer.from(first.value).toString("utf8"), /event: revision/);
    assert.match(Buffer.from(first.value).toString("utf8"), new RegExp(`"revision":${revision}`));
  } finally {
    controller.abort();
  }
});

test("QR-вход через HTTP и cookie", async (t) => {
  const { base } = await setup(t);
  const started = await api(base, "/api/auth/qr/start", post({}));
  assert.equal(started.body.qrPayload, `cfmod://auth?session=${started.body.sessionId}`);

  const statusUrl = `/api/auth/qr/status?sessionId=${started.body.sessionId}&claimToken=${started.body.claimToken}`;
  const webStatusUrl = `/api/auth/qr/status?session=${started.body.sessionId}&claimToken=${started.body.claimToken}`;
  const pending = await api(base, statusUrl);
  assert.equal(pending.body.status, "pending");
  assert.equal(pending.body.expiresAt, started.body.expiresAt);
  // Новый веб шлёт `session`: ответ должен быть таким же, как для `sessionId`.
  assert.deepEqual((await api(base, webStatusUrl)).body, pending.body);

  // Чужой claimToken не даёт ни статуса, ни cookie.
  const wrong = await api(base, `/api/auth/qr/status?sessionId=${started.body.sessionId}&claimToken=чужой`);
  assert.deepEqual(wrong.body, { ok: false, status: "unavailable" });
  assert.equal(wrong.headers.get("set-cookie"), null);

  const confirmed = await api(base, "/api/auth/qr/confirm", post({ sessionId: started.body.sessionId }));
  assert.equal(confirmed.body.ok, true);

  const approved = await fetch(`${base}${webStatusUrl}`);
  const approvedBody = await approved.json();
  assert.equal(approvedBody.status, "approved");
  assert.equal(approvedBody.expiresAt, started.body.expiresAt);
  assert.match(approved.headers.get("set-cookie"), /HttpOnly/);
  assert.equal(approved.headers.get("set-cookie").includes("Secure"), false);

  // Второй опрос не выставляет cookie и сообщает, что код уже использован.
  const used = await fetch(`${base}${statusUrl}`);
  const usedBody = await used.json();
  assert.equal(usedBody.status, "used");
  assert.equal(usedBody.expiresAt, started.body.expiresAt);
  assert.equal(used.headers.get("set-cookie"), null);

  const denied = await api(base, "/api/auth/qr/confirm", post({ sessionId: "другая" }));
  assert.equal(denied.status, 403);
});

test("QR: статус принимает и session, и sessionId", async (t) => {
  const { base } = await setup(t);
  for (const name of ["session", "sessionId"]) {
    const started = await api(base, "/api/auth/qr/start", post({}));
    // Одно устройство: первый код создаёт администратора, второй входит под ним.
    await api(base, "/api/auth/qr/confirm", post({ sessionId: started.body.sessionId, deviceId: "device-1" }));
    const response = await fetch(
      `${base}/api/auth/qr/status?${name}=${started.body.sessionId}&claimToken=${started.body.claimToken}`
    );
    const body = await response.json();
    assert.equal(body.status, "approved", name);
    assert.match(response.headers.get("set-cookie"), /HttpOnly/, name);
  }
});

test("QR: подтверждение только с локального Host", async (t) => {
  const { base } = await setup(t);

  for (const host of [new URL(ENDPOINTS.localApi).host, "localhost:9999"]) {
    const started = await api(base, "/api/auth/qr/start", post({}));
    const confirmed = await httpRequest(base, "/api/auth/qr/confirm", {
      method: "POST",
      host,
      body: { sessionId: started.body.sessionId }
    });
    assert.equal(confirmed.status, 200, host);
    assert.equal(confirmed.body.ok, true, host);
  }

  const started = await api(base, "/api/auth/qr/start", post({}));
  const denied = await httpRequest(base, "/api/auth/qr/confirm", {
    method: "POST",
    host: "public.example.test",
    body: { sessionId: started.body.sessionId }
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.ok, false);
  const pending = await api(
    base,
    `/api/auth/qr/status?sessionId=${started.body.sessionId}&claimToken=${started.body.claimToken}`
  );
  assert.equal(pending.body.status, "pending");
});

test("QR: Secure cookie при x-forwarded-proto=https", async (t) => {
  const { base } = await setup(t);
  const started = await api(base, "/api/auth/qr/start", post({}));
  const confirmed = await api(base, "/api/auth/qr/confirm", post({ sessionId: started.body.sessionId }));
  assert.equal(confirmed.status, 200);

  const approved = await fetch(
    `${base}/api/auth/qr/status?sessionId=${started.body.sessionId}&claimToken=${started.body.claimToken}`,
    { headers: { "x-forwarded-proto": "https" } }
  );
  const cookie = approved.headers.get("set-cookie");
  assert.match(cookie, /Secure/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
});

test("вход по паролю и привязка нового устройства по коду приглашения", async (t) => {
  const { base } = await setup(t);
  const boot = await api(base, "/api/auth/qr/start", post({}));
  await api(base, "/api/auth/qr/confirm", post({ sessionId: boot.body.sessionId, deviceId: "admin-pc" }));
  const bootStatus = await fetch(
    `${base}/api/auth/qr/status?session=${boot.body.sessionId}&claimToken=${boot.body.claimToken}`
  );
  assert.equal((await bootStatus.json()).status, "approved");
  const adminCookie = bootStatus.headers.get("set-cookie").split(";")[0];

  const users = await api(base, "/api/users", { headers: { cookie: adminCookie } });
  const admin = users.body.users[0];
  const patched = await api(base, `/api/users/${admin.id}`, {
    method: "PATCH",
    headers: { cookie: adminCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ login: "admin", password: "admin-pass" })
  });
  assert.equal(patched.status, 200);

  const created = await api(base, "/api/users", {
    method: "POST",
    headers: { cookie: adminCookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Хромов Сергей",
      role: "manager",
      login: "hromov",
      password: "hromov-pass"
    })
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.user.login, "hromov");

  // Вход по логину и паролю работает без прежней cookie и с публичного хоста.
  const logged = await httpRequest(base, "/api/auth/login", {
    method: "POST",
    host: "public.example.test",
    body: { login: "hromov", password: "hromov-pass" }
  });
  assert.equal(logged.status, 200);
  assert.equal(logged.body.user.name, "Хромов Сергей");
  const userCookie = String(logged.headers["set-cookie"]).split(";")[0];
  const session = await httpRequest(base, "/api/auth/session", {
    host: "public.example.test",
    headers: { cookie: userCookie }
  });
  assert.equal(session.body.user.role, "manager");
  const wrong = await httpRequest(base, "/api/auth/login", {
    method: "POST",
    host: "public.example.test",
    body: { login: "hromov", password: "bad" }
  });
  assert.equal(wrong.status, 401);

  // Новый QR не входит администратором: сначала link_required, затем код.
  const qr = await api(base, "/api/auth/qr/start", post({ deviceId: "second-pc" }));
  await api(base, "/api/auth/qr/confirm", post({ sessionId: qr.body.sessionId, deviceId: "second-pc" }));
  const statusUrl = `${base}/api/auth/qr/status?session=${qr.body.sessionId}&claimToken=${qr.body.claimToken}`;
  const waiting = await fetch(statusUrl);
  assert.equal((await waiting.json()).status, "link_required");
  assert.equal(waiting.headers.get("set-cookie"), null);

  const linked = await api(base, "/api/auth/qr/link", post({
    sessionId: qr.body.sessionId,
    claimToken: qr.body.claimToken,
    code: created.body.invite.code
  }));
  assert.equal(linked.status, 200);
  const approved = await fetch(statusUrl);
  const approvedBody = await approved.json();
  assert.equal(approvedBody.status, "approved");
  assert.equal(approvedBody.user.name, "Хромов Сергей");
  assert.match(approved.headers.get("set-cookie"), /^cfmod_session=/);
});

test("опрос main, кеш broadcast/release и ack команд", async (t) => {
  const { server, base, calls } = await setup(t);
  await server.mainClient.poll();

  const manifestCall = calls.find((call) => call.url.endsWith("/api/manifest"));
  const deviceId = (await server.store.read()).deviceId;
  assert.equal(manifestCall.headers["X-Device-Id"], deviceId);
  assert.equal(manifestCall.headers["X-Extension-Version"], "1.0.0.0");

  const broadcasts = await api(base, "/api/broadcasts");
  assert.equal(broadcasts.body.items.length, 1);
  assert.equal(broadcasts.body.items[0].notification_type, "advert");

  const check = await api(base, "/api/releases/check");
  assert.equal(check.body.release.version, "2.0.0.0");

  assert.equal((await server.outbox.status()).size, 1);
  await server.outbox.drain();
  assert.equal((await server.outbox.status()).size, 0);
  const ack = calls.find((call) => call.url.endsWith("/api/commands/ack"));
  assert.deepEqual(ack.body, { commandId: "command-1" });
  assert.deepEqual(Object.keys(ack.body), ["commandId"]);
  assert.equal(ack.headers["X-Device-Id"], deviceId);
  assert.equal(ack.headers["X-Extension-Version"], "1.0.0.0");
});

test("авторизация: публичные маршруты, cookie, Bearer и 401/403", async (t) => {
  const { server, base } = await setup(t);
  await server.store.update((draft) => {
    draft.extToken = "extension-secret";
  });
  const remote = (route, init = {}) =>
    httpRequest(base, route, { host: "public.example.test", ...init });

  assert.equal((await remote("/api/health")).status, 200);
  assert.equal((await remote("/api/auth/qr/start", { method: "POST", body: {} })).status, 403);
  assert.equal((await remote("/api/status")).status, 401);
  assert.equal((await remote("/api/tasks")).status, 401);
  assert.equal((await remote("/api/orders")).status, 401);
  assert.equal((await remote("/api/orders/index", { method: "POST", body: { orders: [] } })).status, 401);
  assert.equal((await remote("/api/updates/apply", { method: "POST", body: { confirmed: true } })).status, 401);

  const bearer = { authorization: "Bearer extension-secret" };
  assert.equal((await remote("/api/sync", { headers: bearer })).status, 200);
  assert.equal((await remote("/api/orders", { headers: bearer })).status, 200);
  assert.equal(
    (await remote("/api/orders/index", { method: "POST", headers: bearer, body: { orders: [] } })).status,
    200
  );
  // Настройки цены КП и табель: расширение ходит по Bearer, без cookie.
  assert.equal((await remote("/api/kp-pricing", { headers: bearer })).status, 200);
  assert.equal(
    (await remote("/api/kp-pricing", {
      method: "PUT",
      headers: bearer,
      body: { kpPricing: { minMargin: 0.3 } }
    })).status,
    200
  );
  assert.equal((await remote("/api/kp-pricing")).status, 401);
  assert.equal(
    (await remote("/api/schedule?month=2026-12", { headers: bearer })).status,
    200
  );
  assert.equal((await remote("/api/courier/directory", { headers: bearer })).status, 200);
  const forbidden = await remote("/api/tasks", { headers: bearer });
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.body.error, "Недостаточно прав для этого маршрута");
  assert.equal((await remote("/api/sync", { headers: { authorization: "Bearer wrong" } })).status, 401);
  assert.equal((await remote("/api/sync", { headers: { authorization: "Basic extension-secret" } })).status, 401);

  // Cookie из QR открывает и cookie-маршруты, и Bearer-маршруты.
  const started = await api(base, "/api/auth/qr/start", post({}));
  await api(base, "/api/auth/qr/confirm", post({ sessionId: started.body.sessionId }));
  const approved = await api(
    base,
    `/api/auth/qr/status?sessionId=${started.body.sessionId}&claimToken=${started.body.claimToken}`
  );
  const cookie = approved.headers.get("set-cookie").split(";")[0];
  for (const route of ["/api/status", "/api/tasks", "/api/orders", "/api/sync", "/api/broadcasts"]) {
    assert.equal((await remote(route, { headers: { cookie } })).status, 200, route);
  }

  const options = await httpRequest(base, "/api/status", { method: "OPTIONS", host: "public.example.test" });
  assert.equal(options.status, 204);
  assert.match(options.headers["access-control-allow-headers"], /Authorization/);
  assert.equal(options.headers["access-control-allow-origin"], "*");
});

test("авторизация: Bearer работает с токеном из конфига инсталлятора", async (t) => {
  const dir = await tempDir(t);
  const server = await createLocalServer({
    config: {
      ...baseConfig,
      host: "127.0.0.1",
      port: 0,
      dataFile: path.join(dir, "state.json"),
      extensionApiToken: "installer-secret",
      mainPollEnabled: false,
      outboxEnabled: false
    },
    fetchImpl: mockFetch(async () => jsonResponse({ ok: true }))
  });
  await server.start();
  t.after(() => server.stop());
  const base = `http://127.0.0.1:${server.server.address().port}`;

  const response = await httpRequest(base, "/api/sync", {
    host: "public.example.test",
    headers: { authorization: "Bearer installer-secret" }
  });
  assert.equal(response.status, 200);
  const wrong = await httpRequest(base, "/api/sync", {
    host: "public.example.test",
    headers: { authorization: "Bearer state-only-secret" }
  });
  assert.equal(wrong.status, 401);
});

test("авторизация: токен из CFMOD_EXT_TOKEN имеет приоритет над state.extToken", async (t) => {
  const { base } = await setup(t);
  const previous = process.env.CFMOD_EXT_TOKEN;
  process.env.CFMOD_EXT_TOKEN = "env-secret";
  t.after(() => {
    if (previous === undefined) delete process.env.CFMOD_EXT_TOKEN;
    else process.env.CFMOD_EXT_TOKEN = previous;
  });

  const remote = (route, token) => httpRequest(base, route, {
    host: "public.example.test",
    headers: { authorization: `Bearer ${token}` }
  });
  assert.equal((await remote("/api/sync", "env-secret")).status, 200);
  assert.equal((await remote("/api/sync", "state-secret")).status, 401);
});

test("обновление через HTTP: подтверждение и замена каталога", async (t) => {
  const { server, base, extensionDir, dir } = await setup(t);
  await server.mainClient.poll();

  const unconfirmed = await api(base, "/api/updates/apply", post({ confirmed: false }));
  assert.equal(unconfirmed.status, 409);
  assert.equal(unconfirmed.body.ok, false);

  const applied = await api(base, "/api/updates/apply", post({ confirmed: true }));
  assert.equal(applied.status, 200);
  assert.equal(applied.body.status, "applied");
  assert.equal(
    await fs.readFile(path.join(extensionDir, "manifest.json"), "utf8"),
    '{"version":"2.0.0.0"}'
  );
  const backups = (await fs.readdir(dir)).filter((name) => name.startsWith("extension.bak-"));
  assert.equal(backups.length, 1);
});
