import assert from "node:assert/strict";
import test from "node:test";
import { LIMITS } from "../src/constants.js";
import { backoffFor, createOutbox } from "../src/outbox.js";
import { HttpError } from "../src/util.js";
import { mockFetch, tempStore } from "./helpers.js";

test("backoff 10 с → 5 мин", () => {
  assert.equal(backoffFor(0), LIMITS.pushBackoffMinMs);
  assert.equal(backoffFor(1), 2 * LIMITS.pushBackoffMinMs);
  assert.equal(backoffFor(2), 4 * LIMITS.pushBackoffMinMs);
  assert.equal(backoffFor(20), LIMITS.pushBackoffMaxMs);
});

test("очередь повторяет ack с задержкой и шлёт только commandId", async (t) => {
  const store = await tempStore(t);
  let current = 1_700_000_000_000;
  const calls = [];
  let failures = 2;
  const fetchImpl = mockFetch(async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    if (failures > 0) {
      failures -= 1;
      return { ok: false, status: 503 };
    }
    return { ok: true, status: 200 };
  });
  const outbox = createOutbox({
    store,
    fetchImpl,
    baseUrl: "https://example.invalid",
    now: () => current
  });

  await outbox.enqueue("ack", { commandId: "command-1" });
  assert.equal((await outbox.status()).size, 1);

  await outbox.drain();
  let item = (await store.read()).outbox[0];
  assert.equal(item.nextAttemptAt - current, LIMITS.pushBackoffMinMs);
  assert.equal(item.attempts, 1);

  current = item.nextAttemptAt;
  await outbox.drain();
  item = (await store.read()).outbox[0];
  assert.equal(item.nextAttemptAt - current, 2 * LIMITS.pushBackoffMinMs);
  assert.equal(item.attempts, 2);

  current = item.nextAttemptAt;
  await outbox.drain();
  assert.equal((await outbox.status()).size, 0);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].url, "https://example.invalid/api/commands/ack");
  assert.deepEqual(calls[0].body, { commandId: "command-1" });
});

test("телеметрия проходит строгую схему и не содержит запрещённых ключей", async (t) => {
  const store = await tempStore(t);
  const calls = [];
  const outbox = createOutbox({
    store,
    fetchImpl: mockFetch(async (_url, init) => {
      calls.push(JSON.parse(init.body));
      return { ok: true, status: 200 };
    }),
    baseUrl: "https://example.invalid"
  });
  const envelope = {
    schema_version: 1,
    kind: "stats",
    occurred_at: "2026-01-01T00:00:00.000Z",
    event_type: "check",
    extension_version: "1.0.0",
    parser: "",
    counts: { offers: 1 },
    flags: { manual: false }
  };
  await outbox.enqueue("stats", envelope);
  await outbox.drain();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], [envelope]);

  const forbiddenKey = ["install", "_id"].join("");
  await assert.rejects(
    () => outbox.enqueue("error", { ...envelope, [forbiddenKey]: "x" }),
    (error) => error instanceof HttpError && error.status === 400
  );
});
