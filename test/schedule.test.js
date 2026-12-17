import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { ENDPOINTS } from "../src/constants.js";
import { config as baseConfig } from "../src/config.js";
import { createSchedule } from "../src/schedule.js";
import { createLocalServer } from "../src/server.js";
import { createStore } from "../src/storage.js";
import { tempDir } from "./helpers.js";

const LOCAL_HOST = new URL(ENDPOINTS.localApi).host;
const MONTH = "2026-12";

async function setup(t) {
  const dir = await tempDir(t);
  const store = await createStore({ file: path.join(dir, "state.json") });
  return { store, schedule: createSchedule({ store }) };
}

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

test("смена сохраняется, читается и очищается", async (t) => {
  const { schedule } = await setup(t);

  const saved = await schedule.setShift({
    month: MONTH,
    serviceCenterId: "sc-1",
    employeeId: "emp-1",
    day: 5,
    shift: { start: "09:00", end: "18:00" }
  });
  assert.equal(saved.shift.start, "09:00");

  await schedule.setShift({
    month: MONTH,
    serviceCenterId: "sc-1",
    employeeId: "emp-1",
    day: 6,
    shift: { code: "В" }
  });

  const month = await schedule.readMonth(MONTH);
  assert.deepEqual(
    month.shifts.sort((a, b) => a.day - b.day),
    [
      { serviceCenterId: "sc-1", employeeId: "emp-1", day: 5, start: "09:00", end: "18:00", code: "" },
      { serviceCenterId: "sc-1", employeeId: "emp-1", day: 6, start: "", end: "", code: "В" }
    ]
  );

  // Очистка убирает ячейку и пустые ветки, сервис и сотрудник остаются.
  await schedule.setShift({
    month: MONTH,
    serviceCenterId: "sc-1",
    employeeId: "emp-1",
    day: 5,
    shift: null
  });
  const afterClear = await schedule.readMonth(MONTH);
  assert.deepEqual(afterClear.shifts.map((shift) => shift.day), [6]);
});

test("месяц, день и время проверяются", async (t) => {
  const { schedule } = await setup(t);
  const base = { month: MONTH, serviceCenterId: "sc-1", employeeId: "emp-1", day: 5 };

  await assert.rejects(
    () => schedule.readMonth("2026-13"),
    (error) => error.status === 400
  );
  await assert.rejects(
    () => schedule.setShift({ ...base, day: 32, shift: null }),
    (error) => error.status === 400
  );
  await assert.rejects(
    () => schedule.setShift({ ...base, month: "декабрь", shift: null }),
    (error) => error.status === 400
  );
  await assert.rejects(
    () => schedule.setShift({ ...base, serviceCenterId: "", shift: null }),
    (error) => error.status === 400
  );
  await assert.rejects(
    () => schedule.setShift({ ...base, shift: { start: "18:00", end: "09:00" } }),
    (error) => error.status === 400
  );
  await assert.rejects(
    () => schedule.setShift({ ...base, shift: { start: "9:00", end: "18:00" } }),
    (error) => error.status === 400
  );
});

test("API графика: читают все, пишет только администратор", async (t) => {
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
    }
  });
  await server.start();
  t.after(() => server.stop());
  const base = `http://127.0.0.1:${server.server.address().port}`;
  const shift = { month: MONTH, serviceCenterId: "sc-1", employeeId: "emp-1", day: 5, start: "10:00", end: "19:00" };

  const anonymous = await fetch(`${base}/api/schedule`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...shift, shift: { start: shift.start, end: shift.end } })
  });
  assert.equal(anonymous.status, 401, "без сессии запись запрещена");

  const cookie = await adminCookie(server);
  const saved = await fetch(`${base}/api/schedule`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie: `cfmod_session=${cookie}` },
    body: JSON.stringify({ ...shift, shift: { start: shift.start, end: shift.end } })
  });
  assert.equal(saved.status, 200);

  const read = await fetch(`${base}/api/schedule?month=${MONTH}&serviceCenterId=sc-1`);
  const body = await read.json();
  assert.deepEqual(body.shifts, [
    {
      serviceCenterId: "sc-1",
      employeeId: "emp-1",
      day: 5,
      start: "10:00",
      end: "19:00",
      code: ""
    }
  ]);

  // Фильтр по другому сервису не отдаёт чужие смены.
  const other = await fetch(`${base}/api/schedule?month=${MONTH}&serviceCenterId=sc-2`);
  assert.deepEqual((await other.json()).shifts, []);

  const invalid = await fetch(`${base}/api/schedule`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie: `cfmod_session=${cookie}` },
    body: JSON.stringify({ ...shift, day: 32, shift: null })
  });
  assert.equal(invalid.status, 400);
});

test("справочник для графика включает аккаунты из «Людей»", async (t) => {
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
    }
  });
  await server.start();
  t.after(() => server.stop());
  const base = `http://127.0.0.1:${server.server.address().port}`;
  const cookie = await adminCookie(server);

  await server.courier.saveDirectory({
    serviceCenters: [{ id: "sc-1", name: "СЦ", code: "1" }],
    employees: [
      { id: "emp-1", name: "Голубев Алексей", serviceCenterId: "sc-1", position: "Управляющий" }
    ]
  });
  const created = await server.accounts.createUser({
    name: "Хромов Сергей",
    role: "manager",
    login: "hromov",
    password: "pass"
  });

  const response = await fetch(`${base}/api/courier/directory`, {
    headers: { cookie: `cfmod_session=${cookie}` }
  });
  const body = await response.json();
  const names = body.employees.map((person) => person.name);
  assert.ok(names.includes("Голубев Алексей"));
  assert.ok(names.includes("Хромов Сергей"));
  const khromov = body.employees.find((person) => person.name === "Хромов Сергей");
  assert.equal(khromov.id, created.user.id);
  // Единственный сервисный центр — аккаунт без привязки попадает в него.
  assert.equal(khromov.serviceCenterId, "sc-1");
});

test("короткое имя аккаунта заменяется полным ФИО из CRM без дубля", async (t) => {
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
    }
  });
  await server.start();
  t.after(() => server.stop());
  const base = `http://127.0.0.1:${server.server.address().port}`;
  const cookie = await adminCookie(server);

  await server.courier.saveDirectory({
    serviceCenters: [{ id: "sc-1", name: "Новосибирск", code: "2644" }],
    employees: [
      {
        id: "crm-emp-1",
        name: "Хромов Сергей Дмитриевич",
        serviceCenterId: "sc-1",
        position: "Инженер"
      }
    ]
  });
  const created = await server.accounts.createUser({
    name: "Хромов Сергей",
    role: "manager",
    login: "hromov",
    password: "pass"
  });
  await server.schedule.setShift({
    month: MONTH,
    serviceCenterId: "sc-1",
    employeeId: created.user.id,
    day: 5,
    shift: { start: "09:00", end: "18:00" }
  });

  const response = await fetch(`${base}/api/courier/directory`, {
    headers: { cookie: `cfmod_session=${cookie}` }
  });
  const body = await response.json();
  assert.equal(body.employees.length, 1, "аккаунт и сотрудник CRM не дублируются");
  assert.deepEqual(body.employees[0], {
    id: created.user.id,
    name: "Хромов Сергей Дмитриевич",
    serviceCenterId: "sc-1",
    position: "Инженер"
  });

  // Аккаунт сохраняет логин, пароль и роль; имя обновлено до полного ФИО.
  const users = await server.accounts.listUsers();
  const account = users.find((user) => user.id === created.user.id);
  assert.equal(account.name, "Хромов Сергей Дмитриевич");
  assert.equal(account.login, "hromov");
  assert.equal(account.role, "manager");
  assert.equal(account.hasPassword, true);
  const login = await server.accounts.loginWithPassword(
    { login: "hromov", password: "pass" },
    { headers: {} },
    { setHeader() {} }
  );
  assert.equal(login.user.name, "Хромов Сергей Дмитриевич");

  // Смены остались на id аккаунта и не потерялись после переименования.
  const schedule = await server.schedule.readMonth(MONTH, { serviceCenterId: "sc-1" });
  assert.equal(schedule.shifts.length, 1);
  assert.equal(schedule.shifts[0].employeeId, created.user.id);
  assert.equal(schedule.shifts[0].start, "09:00");
});
