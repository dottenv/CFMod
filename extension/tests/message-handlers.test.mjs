// Реестр доменных обработчиков: типы уникальны, домен отдаёт объект функций,
// а messages.js стал тонким диспетчером без TODO-кейсов в общем switch.
// Запуск: node --test tests/message-handlers.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TODO_HANDLERS } from "../background/handlers/todo.js";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const messages = read("background/messages.js");

const EXPECTED = [
  "TODO_LIST",
  "TODO_ASSIGNEES",
  "TODO_SYNC",
  "TODO_UPSERT",
  "TODO_DELETE",
  "TODO_SET_STATUS",
  "TODO_LINK_ORDER",
  "TODO_REMOTE_ENABLE",
  "TODO_REMOTE_DISABLE",
  "TODO_REMOTE_STATUS",
  "TODO_REMOTE_SYNC",
  "TODO_RESET"
];

test("TODO-домен отдаёт объект «тип → функция» без дублей", () => {
  assert.deepEqual(Object.keys(TODO_HANDLERS).sort(), EXPECTED.slice().sort());
  for (const [type, handler] of Object.entries(TODO_HANDLERS)) {
    assert.equal(typeof handler, "function", `${type}: не функция`);
  }
});

test("все обработчики домена асинхронные и не требуют второго аргумента", () => {
  for (const handler of Object.values(TODO_HANDLERS)) {
    assert.equal(handler.constructor.name, "AsyncFunction");
    assert.ok(handler.length <= 1);
  }
});

test("роутер проверяет домены до switch и не держит TODO-кейсов", () => {
  assert.match(messages, /const DOMAIN_HANDLERS = new Map\(\[/);
  assert.match(messages, /const domainHandler = DOMAIN_HANDLERS\.get\(msg\.type\);/);
  assert.match(messages, /if \(domainHandler\) return await domainHandler\(msg\);/);
  assert.doesNotMatch(messages, /case "TODO_[A-Z_]+"/);
  assert.match(messages, /case "CHANNEL_STATUS_GET"/);
  assert.match(messages, /Неизвестная команда: \$\{msg\.type\}/);
});

test("домен не регистрирует подписки chrome.* и не дублирует роутер", () => {
  const source = read("background/handlers/todo.js");
  assert.doesNotMatch(source, /chrome\.[A-Za-z0-9_.]+\.addListener/);
  assert.doesNotMatch(source, /export function createMessageRouter/);
  assert.match(source, /TODO_ASSIGNEES/);
  assert.match(source, /"\/api\/courier\/directory"/);
});
