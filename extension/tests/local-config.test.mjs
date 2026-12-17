// Единая точка адресов инсталлятора: shared/local-web-url.json.
// Запуск: node --test tests/local-config.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  LOCAL_CONFIG_PATH,
  normalizeExtensionApiToken,
  normalizeLocalConfig,
  normalizePublicHttpsUrl,
  readLocalConfig
} from "../shared/local-config.js";

const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

const jsonResponse = (payload) => ({
  ok: true,
  json: async () => payload
});

test("путь конфига совпадает с тем, куда пишет инсталлятор cfmod", () => {
  assert.equal(LOCAL_CONFIG_PATH, "shared/local-web-url.json");
  const constants = read("../../installer/lib/constants.js");
  const installer = read("../../installer/lib/extension.js");
  assert.match(constants, /LOCAL_WEB_URL_FILE = "local-web-url\.json"/);
  assert.match(constants, /LOCAL_WEB_URL_RELATIVE_PATH = "shared\/local-web-url\.json"/);
  assert.match(installer, /apiPublicUrl/);
  assert.match(installer, /webClientPublicUrl/);
});

test("dev-сборка с пустым конфигом остаётся локальной", () => {
  const config = JSON.parse(read("../shared/local-web-url.json"));
  assert.deepEqual(config, { webClientPublicUrl: "", apiPublicUrl: "", extensionApiToken: "" });
  assert.deepEqual(normalizeLocalConfig(config), {
    apiPublicUrl: "",
    webClientPublicUrl: "",
    extensionApiToken: ""
  });
});

test("extensionApiToken: строка без пробелов, до 200 символов, пустая допустима", () => {
  assert.equal(normalizeExtensionApiToken("  token-123_ABC  "), "token-123_ABC");
  assert.equal(normalizeExtensionApiToken(""), "");
  assert.equal(normalizeExtensionApiToken("   "), "");
  assert.equal(normalizeExtensionApiToken(null), "");
  assert.equal(normalizeExtensionApiToken(42), "");
  for (const bad of ["a b", "a\tb", "a\nb", "a\rb", "a\u0000b", "a\u007fb", "a\u00a0b", "x".repeat(201)]) {
    assert.equal(normalizeExtensionApiToken(bad), "", `должно отклоняться: ${JSON.stringify(bad)}`);
  }
  assert.equal(normalizeExtensionApiToken("x".repeat(200)).length, 200);
  assert.equal(normalizeLocalConfig({ extensionApiToken: "  abc  " }).extensionApiToken, "abc");
});

test("нормализация публичного адреса: только https без учётных данных и параметров", () => {
  assert.equal(normalizePublicHttpsUrl("  https://sync.example.test/api/  "), "https://sync.example.test/api");
  assert.equal(normalizePublicHttpsUrl("https://sync.example.test///"), "https://sync.example.test");
  for (const bad of ["", "  ", null, undefined, 42, "http://sync.example.test", "javascript:alert(1)",
    "https://user:pass@sync.example.test", "https://sync.example.test/?a=1", "https://sync.example.test/#x"]) {
    assert.equal(normalizePublicHttpsUrl(bad), "", `должно отклоняться: ${String(bad)}`);
  }
});

test("readLocalConfig — конфиг читается один раз и не ломается на мусоре", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return jsonResponse({
      apiPublicUrl: "https://api.example.test/",
      webClientPublicUrl: "https://web.example.test",
      extensionApiToken: "  local-secret  "
    });
  };
  assert.deepEqual(await readLocalConfig({ fetchImpl, configUrl: "chrome-extension://cfmod/shared/local-web-url.json" }), {
    apiPublicUrl: "https://api.example.test",
    webClientPublicUrl: "https://web.example.test",
    extensionApiToken: "local-secret"
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].init, { cache: "no-store" });

  assert.deepEqual(await readLocalConfig({ fetchImpl: async () => jsonResponse({ apiPublicUrl: "http://bad" }), configUrl: "x" }), {
    apiPublicUrl: "",
    webClientPublicUrl: "",
    extensionApiToken: ""
  });
  assert.deepEqual(await readLocalConfig({ fetchImpl: async () => ({ ok: false }), configUrl: "x" }), {
    apiPublicUrl: "",
    webClientPublicUrl: "",
    extensionApiToken: ""
  });
  assert.deepEqual(await readLocalConfig({ fetchImpl: async () => { throw new Error("offline"); }, configUrl: "x" }), {
    apiPublicUrl: "",
    webClientPublicUrl: "",
    extensionApiToken: ""
  });
  assert.deepEqual(await readLocalConfig({ configUrl: "x" }), {
    apiPublicUrl: "",
    webClientPublicUrl: "",
    extensionApiToken: ""
  });
});

test("адрес remote-синхронизации больше не дублируется в исходниках", () => {
  for (const path of [
    "../shared/todo/remote-client.js",
    "../shared/endpoints.js",
    "../content/todo.js"
  ]) {
    assert.doesNotMatch(read(path), /REMOTE_DEFAULT_BASE_URL/, path);
  }
  // 8100 остаётся только как адрес локального API для QR/обновлений,
  // но не как адрес remote-канала.
  assert.doesNotMatch(read("../shared/todo/remote-client.js"), /127\.0\.0\.1:8100/);
  assert.doesNotMatch(read("../content/todo.js"), /127\.0\.0\.1:8100/);
  const background = read("../background/remote.js");
  assert.match(background, /readLocalConfig\(/);
  assert.match(background, /config\.apiPublicUrl/);
});
