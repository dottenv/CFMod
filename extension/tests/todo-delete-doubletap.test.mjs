// Тесты подтверждения удаления задачи в Todo-планере («даблтап» вместо
// браузерного confirm()). Запуск: node --test crmfix-extension/tests/*.test.mjs
//
// Content-скрипт — классический IIFE с Shadow DOM, поднимать его целиком без
// DOM нельзя. Поэтому конечный автомат вооружения кнопки выгружается из
// content/todo.js и исполняется в vm с минимальными заглушками ($/таймеры/
// deleteTask), а весь остальной контракт проверяется по исходнику.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const TODO_FILE = fileURLToPath(new URL("../content/todo.js", import.meta.url));
const source = readFileSync(TODO_FILE, "utf8");

// Комментарии вроде «без браузерного confirm()» не должны ловить проверку.
function codeOnly(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\/\/[^\r\n]*/g, " ");
}

function loadDeleteMachine() {
  const start = source.indexOf("  const DELETE_ARM_MS =");
  const end = source.indexOf("  async function deleteTask()", start);
  assert.ok(start >= 0 && end > start, "блок даблтапа должен существовать в content/todo.js");

  const state = {
    selectedId: "task-1",
    deleteArmed: false,
    deleteArmTaskId: null,
    deleteArmTimer: null,
    deleting: false
  };
  const classes = new Set();
  const button = {
    textContent: "Удалить",
    disabled: false,
    classList: {
      toggle(name, on) { if (on) classes.add(name); else classes.delete(name); },
      contains(name) { return classes.has(name); }
    }
  };
  const timers = [];
  let timerId = 0;
  let deletions = 0;

  const sandbox = {
    state,
    // Кнопка удаления — единственный узел, который запрашивает хелпер.
    $: (selector) => (selector === '[data-act="delete"]' ? button : null),
    setTimeout(fn, ms) {
      timerId += 1;
      timers.push({ id: timerId, fn, ms, cleared: false });
      return timerId;
    },
    clearTimeout(id) {
      const timer = timers.find((entry) => entry.id === id);
      if (timer) timer.cleared = true;
    },
    deleteTask() { deletions += 1; }
  };
  vm.runInNewContext(
    source.slice(start, end) +
      "\n;globalThis.__api = { DELETE_ARM_MS, isDeleteArmed, armDelete, disarmDelete, handleDeleteClick };",
    sandbox,
    { filename: TODO_FILE }
  );
  return {
    api: sandbox.__api,
    state,
    button,
    classes,
    timers,
    deletions: () => deletions
  };
}

test("удаление в планере не использует браузерные диалоги", () => {
  const code = codeOnly(source);
  assert.doesNotMatch(code, /\bwindow\s*\.\s*(confirm|alert|prompt)\s*\(/);
  assert.doesNotMatch(code, /(^|[^\w.])(confirm|alert|prompt)\s*\(/);
  assert.doesNotMatch(code, /\bshowModal\s*\(/);
});

test("первый клик вооружает кнопку, второй — удаляет, третий — не удаляет повторно", () => {
  const m = loadDeleteMachine();
  assert.equal(m.api.DELETE_ARM_MS, 4000);
  assert.ok(m.api.DELETE_ARM_MS >= 3000 && m.api.DELETE_ARM_MS <= 5000);

  m.api.handleDeleteClick();
  assert.equal(m.state.deleteArmed, true);
  assert.equal(m.button.textContent, "Точно удалить?");
  assert.equal(m.classes.has("is-confirm"), true);
  assert.equal(m.deletions(), 0);
  assert.equal(m.timers.length, 1);
  assert.equal(m.timers[0].ms, m.api.DELETE_ARM_MS);

  m.api.handleDeleteClick();
  assert.equal(m.deletions(), 1);
  assert.equal(m.state.deleteArmed, false);
  assert.equal(m.button.textContent, "Удалить");
  assert.equal(m.classes.has("is-confirm"), false);

  // Быстрый третий клик (реальный дабл/трипл-клик) не должен удалить дважды.
  m.api.handleDeleteClick();
  assert.equal(m.deletions(), 1);
  assert.equal(m.state.deleteArmed, true);
});

test("таймер снимает вооружение без удаления", () => {
  const m = loadDeleteMachine();
  m.api.handleDeleteClick();
  const timer = m.timers[0];
  assert.equal(timer.cleared, false);
  timer.fn(); // истёк таймер подтверждения

  assert.equal(m.state.deleteArmed, false);
  assert.equal(m.state.deleteArmTimer, null);
  assert.equal(m.button.textContent, "Удалить");
  assert.equal(m.classes.has("is-confirm"), false);
  assert.equal(m.deletions(), 0);
});

test("новое вооружение отменяет предыдущий таймер", () => {
  const m = loadDeleteMachine();
  m.api.handleDeleteClick();
  const first = m.timers[0];
  m.api.disarmDelete();
  m.api.handleDeleteClick();
  const second = m.timers[m.timers.length - 1];

  assert.equal(first.cleared, true);
  assert.ok(second.id > first.id);
  assert.equal(second.cleared, false);
  assert.equal(m.state.deleteArmed, true);
});

test("вооружение привязано к карточке и сбрасывается вручную", () => {
  const m = loadDeleteMachine();
  m.api.handleDeleteClick();
  m.state.selectedId = "task-2"; // открыли другую задачу
  assert.equal(m.api.isDeleteArmed(), false);

  m.api.disarmDelete();
  assert.equal(m.state.deleteArmed, false);
  assert.equal(m.state.deleteArmTaskId, null);
  assert.equal(m.button.textContent, "Удалить");
  assert.equal(m.deletions(), 0);

  m.state.selectedId = null;
  m.api.armDelete(); // нет выбранной задачи — вооружать нечего
  assert.equal(m.state.deleteArmed, false);
});

test("проводка в планере: сброс на смену черновика/карточки/клика вне кнопки", () => {
  // Клик по «Удалить» идёт через handleDeleteClick, а не напрямую в deleteTask.
  assert.match(source, /case "delete":\s*handleDeleteClick\(\)/);
  // Условие гонки: повторное удаление блокируется, пока идёт первое.
  assert.match(source, /async function deleteTask\(\)\s*\{\s*if \(state\.deleting\) return;/);

  // Все пути сброса подтверждения.
  assert.match(source, /function selectTask\(id, options = \{\}\) \{\s*disarmDelete\(\);/);
  assert.match(source, /detail\.addEventListener\("input", \(event\) => \{\s*disarmDelete\(\);/);
  assert.match(source, /detail\.addEventListener\("change", \(event\) => \{\s*disarmDelete\(\);/);
  assert.match(source, /function closeTodo\(\) \{[\s\S]*?disarmDelete\(\);/);
  assert.match(source, /document\.addEventListener\("click", \(event\) => \{[\s\S]*?composedPath\(\)[\s\S]*?disarmDelete\(\);/);

  // Первоначальный вид кнопки и визуальное состояние подтверждения.
  assert.match(source, /data-act="delete">Удалить<\/button>/);
  assert.match(source, /\.detail-actions \.cf-btn\.is-confirm\s*\{/);
  assert.match(source, /btn\.classList\.toggle\("is-confirm", armed\)/);
});

test("семантика удаления не изменилась: тот же TODO_DELETE и те же шаги", () => {
  assert.match(source, /send\(\{ type: "TODO_DELETE", id \}\)/);
  // Второй TODO_DELETE в scanPlan — разовая чистка старой aggregate-задачи,
  // а не изменение семантики удаления из карточки.
  const deleteFn = source.match(/async function deleteTask\(\) \{[\s\S]*?\n  \}/);
  assert.ok(deleteFn, "deleteTask должен существовать");
  assert.equal((deleteFn[0].match(/type: "TODO_DELETE"/g) || []).length, 1);
  assert.match(source, /applyState\(res\);\s*selectTask\(null\);\s*setStatus\("Задача удалена"\)/);
  assert.doesNotMatch(source, /TODO_DELETE[\s\S]{0,200}confirm/);
});
