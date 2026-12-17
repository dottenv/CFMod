import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import test from "node:test";
import { config as baseConfig } from "../src/config.js";
import { EMPTY_PUBLIC_URLS, readPublicUrls } from "../src/public-urls.js";
import { createLocalServer } from "../src/server.js";
import { tempDir } from "./helpers.js";

async function configFile(t, cloudpub, steps) {
  const dir = await tempDir(t);
  const file = path.join(dir, "installer.local.json");
  await fs.writeFile(file, JSON.stringify({ version: 1, cloudpub, steps }));
  return { dir, file };
}

test("публичные URL читаются из installer.local.json только как https", async (t) => {
  const { file } = await configFile(t, {
    apiPublicUrl: "https://api.example.test/base",
    webClientPublicUrl: "https://web.example.test"
  });
  assert.deepEqual(readPublicUrls(file), {
    apiPublicUrl: "https://api.example.test/base",
    webClientPublicUrl: "https://web.example.test"
  });
});

test("отсутствующий или битый конфиг даёт пустые публичные URL", async (t) => {
  const dir = await tempDir(t);
  assert.deepEqual(readPublicUrls(path.join(dir, "missing.json")), EMPTY_PUBLIC_URLS);

  const broken = path.join(dir, "broken.json");
  await fs.writeFile(broken, "{ не JSON");
  assert.deepEqual(readPublicUrls(broken), EMPTY_PUBLIC_URLS);

  const wrongShape = await configFile(t, null);
  assert.deepEqual(readPublicUrls(wrongShape.file), EMPTY_PUBLIC_URLS);
});

test("некорректные URL и URL с учётными данными отклоняются", async (t) => {
  const { file } = await configFile(t, {
    apiPublicUrl: "http://api.example.test",
    webClientPublicUrl: "https://user:pass@web.example.test"
  });
  assert.deepEqual(readPublicUrls(file), EMPTY_PUBLIC_URLS);
});

test("пустые top-level поля: оба URL берутся из шагов", async (t) => {
  const expected = {
    apiPublicUrl: "https://api.from-steps.example.test/v1",
    webClientPublicUrl: "https://web.from-steps.example.test"
  };
  const steps = {
    "cloudpub-publish-api": { value: { url: expected.apiPublicUrl } },
    "cloudpub-publish-web": { value: { stdout: `Открыто: ${expected.webClientPublicUrl}/\n` } }
  };

  const emptyFields = await configFile(
    t,
    { apiPublicUrl: "", webClientPublicUrl: "" },
    steps
  );
  assert.deepEqual(readPublicUrls(emptyFields.file), expected);

  const absentCloudpub = await configFile(t, undefined, steps);
  assert.deepEqual(readPublicUrls(absentCloudpub.file), expected);
});

test("top-level поля имеют приоритет над шагами", async (t) => {
  const expected = {
    apiPublicUrl: "https://api.top.example.test/base",
    webClientPublicUrl: "https://web.top.example.test"
  };
  const { file } = await configFile(t, expected, {
    "cloudpub-register": { value: { url: "https://api.from-register.example.test" } },
    "cloudpub-register-web": { value: { url: "https://web.from-register.example.test" } }
  });
  assert.deepEqual(readPublicUrls(file), expected);
});

test("URL берутся из register-шагов раньше publish-шагов", async (t) => {
  const { file } = await configFile(t, {}, {
    "cloudpub-register": { value: { url: "https://api.from-register.example.test" } },
    "cloudpub-publish-api": { value: { url: "https://api.from-publish.example.test" } },
    "cloudpub-register-web": { value: { stdout: "https://web.from-register.example.test/app" } },
    "cloudpub-publish-web": { value: { url: "https://web.from-publish.example.test" } }
  });
  assert.deepEqual(readPublicUrls(file), {
    apiPublicUrl: "https://api.from-register.example.test",
    webClientPublicUrl: "https://web.from-register.example.test/app"
  });
});

test("если в installer.local.json адресов нет, берём конфиг расширения", async (t) => {
  const { dir, file } = await configFile(t, { apiPublicUrl: "", webClientPublicUrl: "" });
  const extensionDir = path.join(dir, "extension");
  await fs.mkdir(path.join(extensionDir, "shared"), { recursive: true });
  const expected = {
    apiPublicUrl: "https://api.extension.example.test",
    webClientPublicUrl: "https://web.extension.example.test"
  };
  await fs.writeFile(
    path.join(extensionDir, "shared", "local-web-url.json"),
    JSON.stringify({ ...expected, extensionApiToken: "не-публичный-токен" })
  );

  assert.deepEqual(readPublicUrls(file, { extensionDir }), expected);

  // Путь может быть записан в самом installer.local.json после установки.
  await fs.writeFile(file, JSON.stringify({
    version: 1,
    extensionDir,
    cloudpub: { apiPublicUrl: "", webClientPublicUrl: "" }
  }));
  assert.deepEqual(readPublicUrls(file), expected);
});

test("невалидные URL из шагов игнорируются", async (t) => {
  const invalid = await configFile(t, {}, {
    "cloudpub-register": {
      value: { url: "http://api.example.test", stdout: "https://user:pass@bad.example.test" }
    },
    "cloudpub-publish-api": { value: { stdout: "https://" } },
    "cloudpub-register-web": { value: { stderr: "https://web.example.test?token=secret" } },
    "cloudpub-publish-web": { value: { url: "https://bad.example.test:port" } }
  });
  assert.deepEqual(readPublicUrls(invalid.file), EMPTY_PUBLIC_URLS);

  const fallback = await configFile(t, {}, {
    "cloudpub-register": { value: { url: "http://api.example.test" } },
    "cloudpub-publish-api": { value: { url: "https://fallback-api.example.test" } },
    "cloudpub-register-web": { value: { url: "https://user:pass@web.example.test" } },
    "cloudpub-publish-web": { value: { url: "https://fallback-web.example.test" } }
  });
  assert.deepEqual(readPublicUrls(fallback.file), {
    apiPublicUrl: "https://fallback-api.example.test",
    webClientPublicUrl: "https://fallback-web.example.test"
  });
});

test("/api/status отдаёт publicUrls из временного installer.local.json", async (t) => {
  const { dir, file } = await configFile(t, {
    apiPublicUrl: "https://api.example.test",
    webClientPublicUrl: "https://web.example.test"
  });
  const publicUrls = readPublicUrls(file);
  const server = await createLocalServer({
    config: {
      ...baseConfig,
      host: "127.0.0.1",
      port: 0,
      dataFile: path.join(dir, "state.json"),
      publicUrlsFile: file,
      publicUrls,
      mainPollEnabled: false,
      outboxEnabled: false
    }
  });
  await server.start();
  t.after(() => server.stop());
  const base = `http://127.0.0.1:${server.server.address().port}`;

  const response = await fetch(`${base}/api/status`);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(body.publicUrls, publicUrls);

  // Публичный маршрут для расширения: без токена и cookie, только адреса.
  const publicResponse = await fetch(`${base}/api/public-urls`);
  assert.equal(publicResponse.status, 200);
  assert.deepEqual(await publicResponse.json(), { ok: true, ...publicUrls });

  // Установщик обновил файл уже после старта сервера: адреса не устаревают.
  const updated = {
    apiPublicUrl: "https://api.updated.example.test",
    webClientPublicUrl: "https://web.updated.example.test"
  };
  await fs.writeFile(file, JSON.stringify({ version: 1, cloudpub: updated, steps: {} }));
  const freshResponse = await fetch(`${base}/api/public-urls`);
  assert.equal(freshResponse.status, 200);
  assert.deepEqual(await freshResponse.json(), { ok: true, ...updated });
  const freshStatus = await (await fetch(`${base}/api/status`)).json();
  assert.deepEqual(freshStatus.publicUrls, updated);
});
