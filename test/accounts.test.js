import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import test from "node:test";
import { ENDPOINTS, LIMITS } from "../src/constants.js";
import { createAccounts } from "../src/accounts.js";
import { hashValue } from "../src/util.js";
import { tempStore } from "./helpers.js";

const localHost = new URL(ENDPOINTS.localApi).host;
const localReq = () => ({ headers: { host: localHost } });
const publicReq = () => ({ headers: { host: "public.example.test" } });

function fakeResponse() {
  const headers = {};
  return {
    headers,
    setHeader(name, value) {
      headers[name] = value;
    }
  };
}

function makeIds(list) {
  let index = 0;
  // Фиксированные id нужны только для проверок в начале сценария; дальше
  // подставляются порядковые, чтобы тест не зависел от числа генераций.
  return () => list[index++] ?? `extra-${index}`;
}

test("первое подтверждение создаёт администратора и выдаёт cookie только после привязки", async (t) => {
  const store = await tempStore(t);
  const accounts = createAccounts({
    store,
    makeId: makeIds(["session-one", "claim-one", "cookie-one"]),
    now: () => 1_700_000_000_000
  });

  const setup = await accounts.setup();
  assert.equal(setup.requiresBootstrap, true);

  const started = await accounts.start();
  assert.equal(started.sessionId, "session-one");
  assert.equal(started.claimToken, "claim-one");
  assert.equal(started.qrPayload, "cfmod://auth?session=session-one");
  assert.equal(started.requiresBootstrap, true);

  // Без claim-токена статус недоступен и cookie не выдаётся.
  const wrong = fakeResponse();
  assert.deepEqual(await accounts.status(started.sessionId, "чужой", wrong), {
    ok: false,
    status: "unavailable"
  });
  assert.equal(wrong.headers["Set-Cookie"], undefined);

  assert.equal(await accounts.canConfirm(localReq()), true);
  assert.equal(await accounts.canConfirm(publicReq()), false);
  await assert.rejects(
    () => accounts.confirm(started.sessionId, { req: publicReq() }),
    (error) => error.status === 403
  );

  const confirmed = await accounts.confirm(started.sessionId, { req: localReq() });
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.linkRequired, false, "первый пользователь входит сразу");
  assert.equal(confirmed.user.role, "admin");
  assert.equal(confirmed.user.name, "Администратор");

  const res = fakeResponse();
  const approved = await accounts.status(started.sessionId, started.claimToken, res);
  assert.equal(approved.status, "approved");
  assert.equal(approved.user.role, "admin");
  const cookie = res.headers["Set-Cookie"];
  assert.match(cookie, /^cfmod_session=[^;]+;/);
  const sessionToken = cookie.slice("cfmod_session=".length, cookie.indexOf(";"));
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Max-Age=28800/);
  assert.equal(cookie.includes("Secure"), false);

  // Повторный опрос — used, без второй cookie.
  const second = fakeResponse();
  assert.deepEqual((await accounts.status(started.sessionId, started.claimToken, second)).status, "used");
  assert.equal(second.headers["Set-Cookie"], undefined);

  const user = await accounts.currentUser({ headers: { cookie: `cfmod_session=${sessionToken}` } });
  assert.equal(user.role, "admin");

  // В файле нет ни sessionId, ни claimToken, ни самого cookie-токена.
  const raw = await fs.readFile(store.file, "utf8");
  for (const secret of ["session-one", "claim-one", sessionToken]) {
    assert.equal(raw.includes(secret), false, secret);
  }
  const state = await store.read();
  assert.equal(
    state.authSessions[hashValue("auth-token", sessionToken)].expiresAt - 1_700_000_000_000,
    LIMITS.authSessionTtlMs
  );
});

test("новое устройство не входит под администратором: нужен код приглашения", async (t) => {
  const store = await tempStore(t);
  const now = () => 1_700_000_000_000;
  const accounts = createAccounts({ store, now });

  const adminSession = await accounts.start();
  await accounts.confirm(adminSession.sessionId, { req: localReq(), deviceId: "device-admin" });
  const adminRes = fakeResponse();
  const adminStatus = await accounts.status(
    adminSession.sessionId,
    adminSession.claimToken,
    adminRes,
    localReq()
  );
  assert.equal(adminStatus.status, "approved");
  assert.equal(adminStatus.user.role, "admin");

  // Второе устройство подтверждено расширением, но не привязано: статус
  // не должен впускать его под первым пользователем (администратором).
  const second = await accounts.start({ deviceId: "device-second" });
  const confirmed = await accounts.confirm(second.sessionId, {
    req: localReq(),
    deviceId: "device-second"
  });
  assert.equal(confirmed.linkRequired, true);
  assert.equal(confirmed.user, null);

  const res = fakeResponse();
  const waiting = await accounts.status(second.sessionId, second.claimToken, res, localReq());
  assert.equal(waiting.status, "link_required");
  assert.equal(waiting.linkRequired, true);
  assert.equal(res.headers["Set-Cookie"], undefined);

  // Код приглашения привязывает сессию и устройство к нужному сотруднику.
  const created = await accounts.createUser({ name: "Хромов Сергей", role: "manager" });
  const linked = await accounts.linkWithInvite(second.sessionId, second.claimToken, created.invite.code);
  assert.equal(linked.status, "approved");
  assert.equal(linked.user.id, created.user.id);

  const approved = fakeResponse();
  const done = await accounts.status(second.sessionId, second.claimToken, approved, localReq());
  assert.equal(done.status, "approved");
  assert.equal(done.user.id, created.user.id);
  assert.equal(done.user.name, "Хромов Сергей");
  assert.match(approved.headers["Set-Cookie"], /^cfmod_session=/);
});

test("вход по логину и паролю: имя и роль берутся из аккаунта", async (t) => {
  const store = await tempStore(t);
  const accounts = createAccounts({ store, now: () => 1_700_000_000_000 });
  const session = await accounts.start();
  await accounts.confirm(session.sessionId, { req: localReq() });
  const boot = fakeResponse();
  await accounts.status(session.sessionId, session.claimToken, boot, localReq());
  const adminId = (await accounts.listUsers())[0].id;

  const saved = await accounts.patchUser(adminId, {
    name: "Голубев Алексей",
    login: "admin",
    password: "secret1"
  });
  assert.equal(saved.user.login, "admin");
  assert.equal(saved.user.hasPassword, true);
  assert.equal(saved.user.passwordHash, undefined);

  const second = await accounts.createUser({
    name: "Хромов Сергей",
    role: "manager",
    login: "hromov",
    password: "pass2"
  });
  assert.equal(second.user.login, "hromov");
  assert.equal(second.user.role, "manager");

  await assert.rejects(
    () => accounts.loginWithPassword({ login: "hromov", password: "wrong" }, localReq(), fakeResponse()),
    (error) => error.status === 401
  );
  await assert.rejects(
    () => accounts.patchUser(adminId, { login: "hromov" }),
    (error) => error.status === 409
  );

  const res = fakeResponse();
  const logged = await accounts.loginWithPassword({ login: "HROMOV", password: "pass2" }, localReq(), res);
  assert.equal(logged.user.id, second.user.id);
  assert.equal(logged.user.role, "manager");
  const cookie = res.headers["Set-Cookie"];
  assert.match(cookie, /^cfmod_session=/);
  const token = cookie.slice("cfmod_session=".length, cookie.indexOf(";"));
  const current = await accounts.currentUser({ headers: { cookie: `cfmod_session=${token}` } });
  assert.equal(current.name, "Хромов Сергей");

  // Пароль не хранится открытым текстом.
  const raw = await fs.readFile(store.file, "utf8");
  assert.equal(raw.includes("pass2"), false);
  assert.equal(raw.includes("secret1"), false);
});

test("новый start аннулирует предыдущие сессии", async (t) => {
  const store = await tempStore(t);
  const accounts = createAccounts({
    store,
    makeId: makeIds([
      "qr-first", "claim-first",
      "qr-second", "claim-second",
      "qr-third", "claim-third"
    ]),
    now: () => 1_700_000_000_000
  });

  const first = await accounts.start();
  const second = await accounts.start();
  assert.deepEqual((await accounts.status(first.sessionId, first.claimToken)).status, "expired");
  const state = await store.read();
  assert.equal(state.qrSessions[hashValue("qr-session", first.sessionId)].status, "cancelled");
  assert.deepEqual(await accounts.confirm(first.sessionId, { req: localReq() }), {
    ok: false,
    status: "unavailable"
  });
  assert.equal((await accounts.status(second.sessionId, second.claimToken)).status, "pending");

  await accounts.confirm(second.sessionId, { req: localReq() });
  await accounts.start();
  assert.deepEqual((await accounts.status(second.sessionId, second.claimToken)).status, "expired");
});

test("Secure cookie при HTTPS", async (t) => {
  const store = await tempStore(t);
  const accounts = createAccounts({
    store,
    makeId: makeIds(["qr-secure", "claim-secure", "cookie-secure"]),
    now: () => 1_700_000_000_000
  });
  const started = await accounts.start();
  await accounts.confirm(started.sessionId, { req: localReq() });
  const res = fakeResponse();
  await accounts.status(started.sessionId, started.claimToken, res, {
    headers: { "x-forwarded-proto": "https" }
  });
  assert.match(res.headers["Set-Cookie"], /Secure/);
});

test("истёкшая сессия возвращает expired, подтверждение отклоняется", async (t) => {
  const store = await tempStore(t);
  let current = 1_700_000_000_000;
  const accounts = createAccounts({ store, now: () => current, makeId: () => "session-expired" });
  const started = await accounts.start();
  current += LIMITS.qrTtlMs + 1;
  assert.deepEqual(await accounts.status(started.sessionId, started.claimToken), {
    ok: true,
    status: "expired",
    expiresAt: started.expiresAt
  });
  assert.deepEqual(await accounts.confirm(started.sessionId, { req: localReq() }), {
    ok: false,
    status: "unavailable"
  });
});

test("администратора нельзя заблокировать последним; выход аннулирует сессию", async (t) => {
  const store = await tempStore(t);
  const accounts = createAccounts({
    store,
    makeId: makeIds([
      "session-root", "claim-root", "cookie-root",
      "user-second", "invite-second"
    ]),
    now: () => 1_700_000_000_000
  });
  const session = await accounts.start();
  await accounts.confirm(session.sessionId, { req: localReq() });
  const res = fakeResponse();
  await accounts.status(session.sessionId, session.claimToken, res);
  const cookie = { headers: { cookie: "cfmod_session=cookie-root" } };

  const users = await accounts.listUsers();
  assert.equal(users.length, 1);
  const admin = users[0];

  await assert.rejects(
    () => accounts.patchUser(admin.id, { disabled: true }),
    (error) => error.status === 409
  );

  const second = await accounts.createUser({ name: "Второй", role: "manager" });
  await accounts.patchUser(second.user.id, { role: "admin" });
  const after = await accounts.listUsers();
  assert.equal(after.filter((user) => user.role === "admin").length, 2);
  await accounts.patchUser(admin.id, { disabled: true });
  assert.equal((await accounts.currentUser(cookie)), null, "заблокированный не авторизован");

  const fresh = await accounts.createUser({ name: "Третий" });
  assert.equal(fresh.user.role, "manager");

  await accounts.logout(cookie, fakeResponse());
  assert.equal(await accounts.isAuthorized(cookie), false);
});
