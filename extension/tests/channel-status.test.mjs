// Состояние каналов, TTL-кэш CrmFix и необязательные разрешения поставщиков.
// Чистые модули проверяются напрямую; связывание с кодом — статически.
// Запуск: node --test tests/channel-status.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { normalizeChannelStatus, CHANNEL_LABELS } from "../background/channel-status.js";
import { createTtlCache } from "../shared/ttl-cache.js";
import { originPatternFor, missingAccessText } from "../shared/host-access.js";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

test("нормализация статуса: известные каналы, ok/at/error без мусора", () => {
  const status = normalizeChannelStatus({
    remote: { ok: false, at: 1700000000000, error: "Сервер CFMod не ответил за 4 с" },
    courier: { ok: "yes", at: "bad", error: 42 },
    unknown: { ok: true, at: 1, error: "" },
    broken: null
  });
  assert.deepEqual(Object.keys(status).sort(), ["courier", "remote"]);
  assert.deepEqual(status.remote, {
    ok: false,
    at: 1700000000000,
    error: "Сервер CFMod не ответил за 4 с"
  });
  assert.deepEqual(status.courier, { ok: false, at: 0, error: "" });
  assert.equal(Object.keys(CHANNEL_LABELS).length, 4);
});

test("TTL-кэш: попадание, истечение и сброс", () => {
  let now = 1000;
  const cache = createTtlCache({ ttlMs: 500, now: () => now });
  cache.set("a", [1, 2]);
  assert.deepEqual(cache.get("a"), [1, 2]);
  now += 400;
  assert.deepEqual(cache.get("a"), [1, 2]);
  now += 200;
  assert.equal(cache.get("a"), undefined);
  cache.set("b", 1);
  cache.clear();
  assert.equal(cache.get("b"), undefined);
});

test("CrmFix-запросы идут через TTL-кэш, а не напрямую в /odata/orders", () => {
  const orders = read("background/orders.js");
  assert.match(orders, /createTtlCache\(\{ ttlMs: ORDERS_FETCH_TTL_MS \}\)/);
  assert.match(orders, /const cached = ordersFetchCache\.get\(cacheKey\)/);
  assert.match(orders, /ordersFetchCache\.set\(cacheKey, result\)/);
});

test("паттерн разрешения выводится из адреса парсера", () => {
  assert.equal(originPatternFor("https://novosibirsk.moba.ru"), "https://*.moba.ru/*");
  assert.equal(originPatternFor("https://www.partsdirect.ru"), "https://www.partsdirect.ru/*");
  assert.equal(originPatternFor("https://remag-opt.ru"), "https://remag-opt.ru/*");
  assert.equal(originPatternFor("https://example.com"), "");
  assert.match(missingAccessText("https://mlservice.pro"), /Нет доступа к сайту mlservice\.pro/);
  assert.match(missingAccessText("https://mlservice.pro"), /настройки CFMod/);
});

test("каналы пишутся из remote/courier/crmfix/schedule, а не только в catch (_)", () => {
  assert.match(read("background/remote.js"), /recordChannelStatus\("remote"/);
  assert.match(read("background/courier.js"), /recordChannelStatus\("courier"/);
  assert.match(read("background/crmfix-api.js"), /recordChannelStatus\("crmfix"/);
  assert.match(read("background/messages.js"), /recordChannelStatus\("schedule"/);
  assert.match(read("background/messages.js"), /case "CHANNEL_STATUS_GET"/);
});

test("manifest: сайты поставщиков — необязательные разрешения", () => {
  const manifest = JSON.parse(read("manifest.json"));
  const hosts = manifest.host_permissions.join(" ");
  assert.doesNotMatch(hosts, /moba\.ru|liberti|mlservice|partsdirect|remag/);
  assert.ok(Array.isArray(manifest.optional_host_permissions));
  for (const host of ["moba", "liberti", "mlservice", "partsdirect", "remag"]) {
    assert.ok(
      manifest.optional_host_permissions.some((item) => item.includes(host)),
      `нет необязательного разрешения для ${host}`
    );
  }
  assert.match(read("background/parser-call.js"), /ensureParserAccess/);
});
