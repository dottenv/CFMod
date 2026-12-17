// Единая анимация открытия правого drawer'а комментариев и перемещений
// (content/orders.js): тот же набор токенов движения, что у offcanvas планера
// Todo. Тест офлайн — CSS-блок и строка класса вынимаются из исходника.
//
// Запуск: node --test tests/panel-motion-drawer.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ORDERS_FILE = fileURLToPath(new URL("../content/orders.js", import.meta.url));
const TODO_FILE = fileURLToPath(new URL("../content/todo.js", import.meta.url));
const SHARED_COMPONENTS = fileURLToPath(new URL("../shared/ui/components.css", import.meta.url));
const source = readFileSync(ORDERS_FILE, "utf8");
const todoSource = readFileSync(TODO_FILE, "utf8");
const sharedCss = readFileSync(SHARED_COMPONENTS, "utf8");

function slice(text, startMarker, endMarker) {
  const start = text.indexOf(startMarker);
  assert.ok(start >= 0, `не найден блок: ${startMarker}`);
  const end = text.indexOf(endMarker, start);
  assert.ok(end > start, `не найден конец блока: ${endMarker}`);
  return text.slice(start, end);
}

// CSS-блок drawer'а (без `.crmfix-drawer * { box-sizing }`) и панель планера.
const DRAWER_CSS = slice(source, "      .crmfix-drawer.cf-panel {", "      .crmfix-drawer * { box-sizing");
const TODO_PANEL_CSS = slice(todoSource, "      .panel {", "      .panel * { box-sizing");

/** Токены движения (--cf-motion-* / --cf-ease-*), уникальные и отсортированные. */
function motionTokens(css) {
  return [...new Set(css.match(/var\(--cf-(?:motion|ease)[a-z-]*\)/g) || [])].sort();
}

// ---------- 1. токены движения ----------

test("drawer: переход на --cf-motion-slow + --cf-ease-out для transform и opacity", () => {
  assert.match(DRAWER_CSS, /transition:\s*transform var\(--cf-motion-slow\) var\(--cf-ease-out\)/);
  assert.match(DRAWER_CSS, /opacity var\(--cf-motion-slow\) var\(--cf-ease-out\)/);
  assert.doesNotMatch(DRAWER_CSS, /transition:\s*transform var\(--cf-motion-fast\) ease/);
});

test("drawer: закрытое состояние opacity<1, .is-open возвращает opacity:1 + translateX(0)", () => {
  assert.match(DRAWER_CSS, /opacity:\s*\.6;\s*transform:\s*translateX\(100%\)/);
  assert.match(DRAWER_CSS, /\.crmfix-drawer\.is-open\s*\{\s*opacity:\s*1;\s*transform:\s*translateX\(0\)/);
});

// ---------- 2. единый набор токенов с планером ----------

test("drawer и панель планера используют один и тот же набор токенов движения", () => {
  assert.deepEqual(motionTokens(DRAWER_CSS), motionTokens(TODO_PANEL_CSS));
  assert.deepEqual(motionTokens(DRAWER_CSS), ["var(--cf-ease-out)", "var(--cf-motion-slow)"]);
});

// ---------- 3. слой, класс и reduced-motion не изменились ----------

test("drawer: слой 2147483002 и класс cf-panel сохранены (reduced-motion наследуется)", () => {
  assert.match(DRAWER_CSS, /z-index:\s*2147483002/);
  assert.match(source, /drawerEl\.className = "crmfix-drawer cf-panel"/);
  const guard = sharedCss.slice(sharedCss.indexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(guard, /\.cf-panel\s*,/, "shared CSS должен глушить .cf-panel (в т.ч. drawer)");
  assert.match(guard, /transition:\s*none\s*!important/);
});

// ---------- 4. поведение открытия/закрытия сохранено ----------

test("drawer: openDrawer/closeDrawer по-прежнему переключают .is-open", () => {
  const openBlock = slice(source, '  function openDrawer(num, tab = "comments") {', "  function entriesTitle(entries) {");
  assert.match(openBlock, /el\.classList\.add\("is-open"\)/);
  const closeBlock = slice(source, "  function closeDrawer() {", "  function onDrawerClick");
  assert.match(closeBlock, /drawerEl\.classList\.remove\("is-open"\)/);
});
