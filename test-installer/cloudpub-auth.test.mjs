import assert from "node:assert/strict";
import { test } from "node:test";
import { authorizeCloudPub } from "../installer/lib/install.js";
import { cloudpubConfigPath } from "../installer/lib/cloudpub.js";
import { fakeUi } from "./helpers.mjs";

function fakeClo({ verifyResults = [] } = {}) {
  const sets = [];
  return {
    sets,
    async setToken(token) {
      sets.push(token);
      return { code: 0 };
    },
    async verifyToken() {
      return verifyResults.length ? verifyResults.shift() : { ok: true };
    }
  };
}

const runStep = async (_name, fn) => ({ value: await fn() });

test("authorizeCloudPub: рабочий ключ не трогается", async () => {
  const clo = fakeClo();
  const result = await authorizeCloudPub({ authorized: true, clo, ui: fakeUi(), runStep });
  assert.equal(result, true);
  assert.deepEqual(clo.sets, []);
});

test("authorizeCloudPub: ключ из окружения записывается и проверяется", async () => {
  const clo = fakeClo();
  const secrets = [];
  const result = await authorizeCloudPub({
    clo,
    ui: fakeUi(),
    env: { CFMOD_CLOUDPUB_TOKEN: "env-token" },
    secrets,
    runStep
  });
  assert.equal(result, true);
  assert.deepEqual(clo.sets, ["env-token"]);
  // Секрет маскируется в логах runner-а.
  assert.deepEqual(secrets, ["env-token"]);
});

test("authorizeCloudPub: неверный ключ из окружения даёт ошибку", async () => {
  const clo = fakeClo({ verifyResults: [{ ok: false, error: "CloudPub отклонил ключ API." }] });
  await assert.rejects(
    () => authorizeCloudPub({
      clo,
      ui: fakeUi(),
      env: { CFMOD_CLOUDPUB_TOKEN: "bad" },
      runStep
    }),
    /отклонил ключ API/
  );
});

test("authorizeCloudPub: без ключа установщик показывает путь к конфигу", async () => {
  const configPath = cloudpubConfigPath({
    platform: "win32",
    env: { APPDATA: "C:\\Users\\u\\AppData\\Roaming" },
    home: "C:\\Users\\u"
  });
  await assert.rejects(
    () => authorizeCloudPub({ clo: fakeClo(), ui: fakeUi(), env: {}, runStep, configPath }),
    (error) => {
      assert.match(error.message, /CloudPub не авторизован/);
      assert.ok(error.message.includes(configPath), "нет пути к client.toml");
      assert.match(error.message, /token = "<ключ из кабинета CloudPub>"/);
      assert.match(error.message, /CFMOD_CLOUDPUB_TOKEN/);
      return true;
    }
  );
});

test("cloudpubConfigPath: путь для каждой ОС", () => {
  assert.equal(
    cloudpubConfigPath({ platform: "win32", env: { APPDATA: "D:\\Data" }, home: "C:\\Users\\u" }),
    "D:\\Data\\cloudpub\\client.toml"
  );
  assert.equal(
    cloudpubConfigPath({ platform: "linux", env: { XDG_CONFIG_HOME: "/cfg" }, home: "/home/u" }),
    "/cfg/cloudpub/client.toml"
  );
  assert.equal(
    cloudpubConfigPath({ platform: "linux", env: {}, home: "/home/u" }),
    "/home/u/.config/cloudpub/client.toml"
  );
});
