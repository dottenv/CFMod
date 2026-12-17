import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import test from "node:test";
import { cleanExtensionToken, readExtensionApiToken } from "../src/extension-token.js";
import { tempDir } from "./helpers.js";

async function writeConfig(dir, value) {
  const file = path.join(dir, "local-web-url.json");
  await fs.writeFile(file, JSON.stringify(value));
  return file;
}

test("токен расширения читается из конфига, записанного инсталлятором", async (t) => {
  const dir = await tempDir(t);
  const configFile = await writeConfig(dir, {
    webClientPublicUrl: "https://web.example.test",
    apiPublicUrl: "https://api.example.test",
    extensionApiToken: "stable-secret-token"
  });
  assert.equal(readExtensionApiToken({ configFile }), "stable-secret-token");
});

test("каталог расширения берётся из installer.local.json, либо из аргумента", async (t) => {
  const root = await tempDir(t);
  const extensionDir = path.join(root, "extension");
  await fs.mkdir(path.join(extensionDir, "shared"), { recursive: true });
  await writeConfig(path.join(extensionDir, "shared"), { extensionApiToken: "from-installer-dir" });

  const installerFile = path.join(root, "installer.local.json");
  await fs.writeFile(installerFile, JSON.stringify({ extensionDir }));
  assert.equal(readExtensionApiToken({ installerFile }), "from-installer-dir");

  assert.equal(
    readExtensionApiToken({ installerFile: path.join(root, "missing.json"), extensionDir }),
    "from-installer-dir"
  );
});

test("отсутствующий, пустой и повреждённый конфиг не ломает сервер", async (t) => {
  const dir = await tempDir(t);
  assert.equal(readExtensionApiToken({ configFile: path.join(dir, "missing.json") }), "");
  assert.equal(readExtensionApiToken({ configFile: "" }), "");
  const broken = path.join(dir, "broken.json");
  await fs.writeFile(broken, "{ не JSON");
  assert.equal(readExtensionApiToken({ configFile: broken }), "");
  assert.equal(readExtensionApiToken({ configFile: await writeConfig(dir, {}) }), "");
});

test("токен проверяется по длине и управляющим символам", () => {
  assert.equal(cleanExtensionToken("  token  "), "token");
  assert.equal(cleanExtensionToken(""), "");
  assert.equal(cleanExtensionToken(null), "");
  assert.equal(cleanExtensionToken(123), "");
  assert.equal(cleanExtensionToken("a\nb"), "");
  assert.equal(cleanExtensionToken("x".repeat(201)), "");
});
