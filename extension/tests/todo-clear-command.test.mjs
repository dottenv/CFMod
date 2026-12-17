// Скрытая команда массовой очистки планера: /clear в поле поиска + Enter ×2.
// Запуск: node --test tests/todo-clear-command.test.mjs
//
// Content-скрипт — классический IIFE с Shadow DOM, поднять целиком без DOM
// нельзя, поэтому проверяем контракт по исходнику (как в todo-delete-doubletap).

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const TODO_FILE = fileURLToPath(new URL("../content/todo.js", import.meta.url));
const source = readFileSync(TODO_FILE, "utf8");

function block(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, `не найден блок: ${startMarker}`);
  const end = source.indexOf(endMarker, start);
  assert.ok(end > start, `не найден конец блока: ${endMarker}`);
  return source.slice(start, end);
}

const CLEAR_BLOCK = block(
  "  // ---------- скрытая команда массовой очистки планера ----------",
  "  const board = $('[data-role=\"board\"]');"
);
const STATE_BLOCK = block(
  "  const state = {",
  "  function setStatus(text, isError = false) {"
);

test("скрытая команда определена и повешена на Enter поля поиска", () => {
  assert.match(CLEAR_BLOCK, /CLEAR_COMMANDS\s*=\s*\["\/clear",\s*"\/reset",\s*"\/wipe",\s*"\/purge"\]/);
  assert.match(CLEAR_BLOCK, /CLEAR_CONFIRM_MS\s*=\s*3000/);
  assert.match(CLEAR_BLOCK, /\$\('\[data-role="search"\]'\)\.addEventListener\("keydown",\s*handleSearchKeydown\)/);
  assert.match(CLEAR_BLOCK, /function handleSearchKeydown\(event\)/);
});

test("двойное подтверждение: первый Enter взводит, второй в окне 3 секунд выполняет", () => {
  assert.match(CLEAR_BLOCK, /if \(event\.key !== "Enter"\) return/);
  assert.match(CLEAR_BLOCK, /state\.clearArmedAt\s*=\s*now/);
  assert.match(
    CLEAR_BLOCK,
    /if \(state\.clearArmedAt && now - state\.clearArmedAt < CLEAR_CONFIRM_MS\) \{\s*executeClearAll\(\);/
  );
  assert.match(CLEAR_BLOCK, /Удалить ВСЕ задачи\? Нажмите Enter ещё раз\./);
  assert.match(STATE_BLOCK, /clearArmedAt:\s*0/);
});

test("выполнение вызывает TODO_RESET с confirm:true и не ломает состояние", () => {
  assert.match(CLEAR_BLOCK, /send\(\{ type: "TODO_RESET", confirm: true \}\)/);
  assert.match(CLEAR_BLOCK, /applyState\(res\)/);
  assert.match(CLEAR_BLOCK, /selectTask\(null\)/);
  assert.match(CLEAR_BLOCK, /setStatus\("Все задачи удалены"\)/);
  assert.match(CLEAR_BLOCK, /if \(!res \|\| !res\.ok\) \{[\s\S]*?setStatus\(\(res && res\.error\)/);
});

test("после очистки автосканеры не возвращают задачи, ввод другой команды сбрасывает взвод", () => {
  for (const flag of ["autoScanDone", "autoOverdueDone", "autoTodayDone", "staleOverdueCleanupDone"]) {
    assert.match(CLEAR_BLOCK, new RegExp(`state\\.${flag}\\s*=\\s*true`));
  }
  assert.match(CLEAR_BLOCK, /if \(CLEAR_COMMANDS\.indexOf\(value\) === -1\) disarmClear\(\)/);
  assert.match(CLEAR_BLOCK, /function disarmClear\(\) \{[\s\S]*?state\.clearArmedAt\s*=\s*0/);
});
