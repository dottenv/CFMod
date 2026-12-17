// Сетевые ошибки в интерфейсе — понятным текстом, без «signal is aborted».
// Запуск: node --test tests/network-errors.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { networkErrorText } from "../shared/errors.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const messages = read("background/messages.js");
const remote = read("background/remote.js");
const schedule = read("background/schedule.js");

test("таймаут AbortController объясняется пользователю", () => {
  const abort = Object.assign(new Error("signal is aborted without reason"), { name: "AbortError" });
  const text = networkErrorText(abort, { timeoutMs: 4000 });
  assert.match(text, /не ответил за 4 с/);
  assert.match(text, /локальный сервер запущен/);
  assert.doesNotMatch(text, /aborted/i);
});

test("сеть недоступна — понятный текст, свои ошибки не переписываются", () => {
  const failed = new TypeError("Failed to fetch");
  assert.match(networkErrorText(failed), /недоступен/);
  assert.equal(networkErrorText(new Error("HTTP 500")), "HTTP 500");
  assert.equal(networkErrorText(new Error("Некорректный месяц графика")), "Некорректный месяц графика");
  assert.equal(networkErrorText(null, { subject: "Сервер CFMod" }), "Сервер CFMod: ошибка соединения");
});

test("все запросы к серверу идут через единый remoteApiRequest", () => {
  assert.match(remote, /export async function remoteApiRequest/);
  assert.match(remote, /const text = networkErrorText\(err, \{ timeoutMs: REMOTE_TIMEOUT_MS \}\);/);
  assert.match(remote, /throw new Error\(text\);/);
  assert.match(schedule, /remoteApiRequest\(`\/api\/schedule/);
  assert.match(schedule, /remoteApiRequest\("\/api\/courier\/directory"/);
  assert.match(messages, /remoteApiRequest\("\/api\/kp-pricing", \{ method: "GET" \}\)/);
  assert.match(messages, /remoteApiRequest\("\/api\/kp-pricing", \{/);
  // Старый fallback на порт 8000 у настроек КП больше не используется.
  assert.doesNotMatch(messages, /127\.0\.0\.1:8000/);
  assert.doesNotMatch(messages, /kp-pricing (save )?' \+ res\.status/);
});
