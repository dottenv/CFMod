import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkUrl,
  describeProbe,
  healthUrl,
  probeLocal,
  safeLogUrl,
  webHealthUrl
} from "../installer/lib/health.js";
import { servicesDownError } from "../installer/lib/install.js";

function fetchFrom(handler) {
  return async (url, options) => handler(url, options);
}

test("healthUrl/webHealthUrl: адреса готовности без дублирования слешей", () => {
  assert.equal(healthUrl("http://127.0.0.1:8100/"), "http://127.0.0.1:8100/api/health");
  assert.equal(webHealthUrl("http://127.0.0.1:8080/"), "http://127.0.0.1:8080/manifest.webmanifest");
});

test("checkUrl: готовность только при HTTP 2xx", async () => {
  assert.equal(await checkUrl(fetchFrom(async () => ({ ok: true, status: 200 })), "https://x"), true);
  assert.equal(await checkUrl(fetchFrom(async () => ({ ok: false, status: 503 })), "https://x"), false);
  assert.equal(await checkUrl(fetchFrom(async () => { throw new Error("нет сети"); }), "https://x"), false);
});

test("probeLocal: проверяет оба локальных адреса параллельно", async () => {
  const urls = [];
  const probe = await probeLocal({
    fetchImpl: fetchFrom(async (url) => {
      urls.push(String(url));
      return { ok: true, status: 200 };
    })
  });
  assert.equal(probe.apiOk, true);
  assert.equal(probe.webOk, true);
  assert.ok(urls.some((url) => url.endsWith("/api/health")));
  assert.ok(urls.some((url) => url.endsWith("/manifest.webmanifest")));
});

test("safeLogUrl: учётные данные, параметры и фрагмент не выводятся", () => {
  assert.equal(
    safeLogUrl("https://user:secret@example.test/path?token=1#x"),
    "https://example.test/path"
  );
  assert.equal(safeLogUrl("не url"), "[адрес скрыт]");
});

test("servicesDownError: понятная ошибка, если сервер не поднялся", async () => {
  const probe = await probeLocal({
    fetchImpl: fetchFrom(async () => ({ ok: false, status: 503 }))
  });
  const message = servicesDownError(probe);
  assert.match(message, /не отвечают после перезапуска/);
  assert.match(message, /cfmod\.log/);
  assert.match(message, /--skip-health/);
  assert.match(describeProbe(probe).join("\n"), /не отвечает/);
});
