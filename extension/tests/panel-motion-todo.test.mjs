// Единая анимация открытия планера CFMod: сдвиг offcanvas-панели на токенах
// и переигрываемые cf-anim-* у оверлея выбора заказа. Тесты офлайн: нужные
// куски content/todo.js выгружаются по маркерам и исполняются в vm с
// минимальными заглушками DOM. chrome/сеть/реальный Shadow DOM не нужны.
//
// Запуск: node --test tests/panel-motion-todo.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const TODO_FILE = fileURLToPath(new URL("../content/todo.js", import.meta.url));
const SHARED_COMPONENTS = fileURLToPath(new URL("../shared/ui/components.css", import.meta.url));
const DOM_FILE = fileURLToPath(new URL("../shared/ui/dom.js", import.meta.url));
const source = readFileSync(TODO_FILE, "utf8");
const sharedCss = readFileSync(SHARED_COMPONENTS, "utf8");
// Единый хелпер анимации — shared/ui/dom.js; в планере только делегация.
const DOM_SOURCE = readFileSync(DOM_FILE, "utf8");
const REPLAY_HELPER = DOM_SOURCE
  .slice(DOM_SOURCE.indexOf("export function replayOpenAnim"))
  .replace(/^export /, "");

function slice(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, `не найден блок: ${startMarker}`);
  const end = source.indexOf(endMarker, start);
  assert.ok(end > start, `не найден конец блока: ${endMarker}`);
  return source.slice(start, end);
}

// CSS-блок панели + состояние .is-open (без .panel * { box-sizing }).
const PANEL_CSS = slice("      .panel {", "      .panel * { box-sizing");
// Хелпер перезапуска анимации + openPicker/closePicker.
const PICKER_BLOCK = slice(
  "  const replayOpenAnim = window.__cfUiDom.replayOpenAnim;",
  "  async function confirmOrder(num) {"
);
// Открытие/закрытие offcanvas-панели целиком.
const OPEN_CLOSE_TODO = slice(
  "  async function openTodo(detail = {}) {",
  "  // ---------- обработчики событий ----------"
);
// Общий суточный гейт трёх автосканеров — не должен быть затронут.
const SCANNER_GATE = slice(
  "  // ---------- общий суточный гейт трёх автосканеров ----------",
  "  function maybeAutoScan() {"
);

function makeClassList() {
  const set = new Set();
  return {
    add: (...names) => names.forEach((name) => set.add(name)),
    remove: (...names) => names.forEach((name) => set.delete(name)),
    contains: (name) => set.has(name),
    toString: () => [...set].join(" ")
  };
}

function makeEl() {
  return {
    classList: makeClassList(),
    value: "",
    focused: false,
    focus() { this.focused = true; }
  };
}

function loadPicker(opts = {}) {
  const picker = makeEl();
  const box = makeEl();
  const input = makeEl();
  const frames = [];
  const sandbox = {
    window: {},
    state: { selectedId: "sel-1", pickerTaskId: null, pickerOpen: false },
    renderPickerOptions: () => {},
    ensureOrderSources: () => Promise.resolve(),
    $: (selector) => {
      if (selector === '[data-role="picker"]') return picker;
      if (selector === ".picker-box") return box;
      if (selector === '[data-role="picker-search"]') return input;
      return null;
    }
  };
  if (!opts.noRaf) {
    sandbox.requestAnimationFrame = (cb) => { frames.push(cb); return frames.length; };
  }
  // Хелпер из общего модуля исполняется в той же песочнице, чтобы
  // requestAnimationFrame-фолбэк проверялся как в браузере.
  const prelude = `(() => { ${REPLAY_HELPER} window.__cfUiDom = { replayOpenAnim }; })();`;
  vm.runInNewContext(
    prelude + "\n" + PICKER_BLOCK + "\n;globalThis.__api = { openPicker, closePicker, replayOpenAnim };",
    sandbox,
    { filename: TODO_FILE }
  );
  return { api: sandbox.__api, state: sandbox.state, picker, box, input, frames };
}

function flush(frames) {
  for (const cb of frames.splice(0)) cb();
}

// ---------- 1. панель: токены движения ----------

test("panel: transition перешёл на --cf-motion-slow + --cf-ease-out для transform и opacity", () => {
  assert.match(PANEL_CSS, /transition:\s*transform var\(--cf-motion-slow\) var\(--cf-ease-out\)/);
  assert.match(PANEL_CSS, /opacity var\(--cf-motion-slow\) var\(--cf-ease-out\)/);
  assert.doesNotMatch(PANEL_CSS, /transform 180ms ease/);
});

// ---------- 2. панель: лёгкое проявление в закрытом/открытом состоянии ----------

test("panel: закрытое состояние с opacity<1, .is-open возвращает opacity:1 и translateX(0)", () => {
  assert.match(PANEL_CSS, /opacity:\s*\.6;\s*transform:\s*translateX\(100%\)/);
  assert.match(PANEL_CSS, /\.panel\.is-open\s*\{\s*opacity:\s*1;\s*transform:\s*translateX\(0\)/);
});

// ---------- 3. открытие picker: обе анимации ----------

test("picker open: снимает .hidden и вешает cf-anim-fade + cf-anim-pop", () => {
  const h = loadPicker();
  h.api.openPicker("t-1");
  assert.equal(h.picker.classList.contains("hidden"), false, "оверлей показан");
  // Классы добавляются в requestAnimationFrame — до кадра их ещё нет.
  assert.equal(h.picker.classList.contains("cf-anim-fade"), false);
  assert.equal(h.box.classList.contains("cf-anim-pop"), false);
  flush(h.frames);
  assert.equal(h.picker.classList.contains("cf-anim-fade"), true);
  assert.equal(h.box.classList.contains("cf-anim-pop"), true);
  assert.equal(h.state.pickerOpen, true);
  assert.equal(h.state.pickerTaskId, "t-1");
  assert.equal(h.input.focused, true);
});

// ---------- 4. повторное открытие переигрывает анимацию ----------

test("picker reopen: класс снимается синхронно и возвращается в новом кадре", () => {
  const h = loadPicker();
  h.api.openPicker("t-1");
  flush(h.frames);
  assert.equal(h.picker.classList.contains("cf-anim-fade"), true);

  h.api.openPicker("t-1");
  assert.equal(h.picker.classList.contains("cf-anim-fade"), false, "remove до rAF");
  assert.equal(h.box.classList.contains("cf-anim-pop"), false);
  assert.equal(h.frames.length, 2, "оба класса запланированы заново");
  flush(h.frames);
  assert.equal(h.picker.classList.contains("cf-anim-fade"), true);
  assert.equal(h.box.classList.contains("cf-anim-pop"), true);
});

// ---------- 5. закрытие picker: мгновенно и чисто ----------

test("picker close: возвращает .hidden и убирает обе анимационные класса", () => {
  const h = loadPicker();
  h.api.openPicker("t-1");
  flush(h.frames);
  h.api.closePicker();
  assert.equal(h.picker.classList.contains("hidden"), true);
  assert.equal(h.picker.classList.contains("cf-anim-fade"), false);
  assert.equal(h.box.classList.contains("cf-anim-pop"), false);
  assert.equal(h.state.pickerOpen, false);
  assert.equal(h.state.pickerTaskId, null);
});

// ---------- 6. хелпер: идемпотентность и деградация без rAF ----------

test("replayOpenAnim: терпит пустые аргументы и без rAF добавляет класс сразу", () => {
  const h = loadPicker({ noRaf: true });
  assert.doesNotThrow(() => h.api.replayOpenAnim(null, "cf-anim-fade"));
  assert.doesNotThrow(() => h.api.replayOpenAnim(h.box, ""));
  h.api.replayOpenAnim(h.box, "cf-anim-pop");
  assert.equal(h.box.classList.contains("cf-anim-pop"), true, "sync-фолбэк");
  assert.equal(h.frames.length, 0);
});

// ---------- 7. reduced-motion-гарант наследуется из shared CSS ----------

test("reduced-motion: shared components.css глушит все cf-anim-* классы", () => {
  const guardIndex = sharedCss.indexOf("@media (prefers-reduced-motion: reduce)");
  assert.ok(guardIndex >= 0, "в components.css нет reduced-motion-блока");
  const guard = sharedCss.slice(guardIndex);
  assert.match(guard, /\.cf-anim-fade,\s*\.cf-anim-pop,\s*\.cf-anim-slide\s*\{[^}]*animation:\s*none\s*!important/);
});

test("reduced-motion: cf-anim-* объявлены на токенах движения и внедряются через injectUiStyles", () => {
  assert.match(sharedCss, /\.cf-anim-fade\s*\{\s*animation:\s*cf-overlay-in var\(--cf-motion-base\) var\(--cf-ease-out\)/);
  assert.match(sharedCss, /\.cf-anim-pop\s*\{\s*animation:\s*cf-panel-in var\(--cf-motion-base\) var\(--cf-ease-out\)/);
  assert.match(sharedCss, /\.cf-anim-slide\s*\{\s*animation:\s*cf-panel-slide-in var\(--cf-motion-slow\) var\(--cf-ease-out\)/);
  assert.match(source, /window\.__cfUi\.injectUiStyles\(root\)/);
});

// ---------- 8. сканеры не тронуты ----------

test("scanners: в затронутых блоках нет autoScanAllowed/AUTO_SCAN_STAMP_KEY", () => {
  for (const block of [PANEL_CSS, PICKER_BLOCK, OPEN_CLOSE_TODO]) {
    assert.doesNotMatch(block, /autoScanAllowed|AUTO_SCAN_STAMP_KEY/);
  }
  assert.match(SCANNER_GATE, /function autoScanAllowed/);
  assert.match(OPEN_CLOSE_TODO, /maybeAutoScan\(\)/);
});

// ---------- 9. открытие/закрытие панели: поведение сохранено ----------

test("todo open/close: data-open, .is-open и возврат фокуса не изменились", () => {
  assert.match(OPEN_CLOSE_TODO, /host\.setAttribute\("data-open", "true"\)/);
  assert.match(OPEN_CLOSE_TODO, /\$\("\.panel"\)\.classList\.add\("is-open"\)/);
  assert.match(OPEN_CLOSE_TODO, /host\.removeAttribute\("data-open"\)/);
  assert.match(OPEN_CLOSE_TODO, /\$\("\.panel"\)\.classList\.remove\("is-open"\)/);
  assert.match(OPEN_CLOSE_TODO, /state\.focusReturn/);
  assert.match(OPEN_CLOSE_TODO, /if \(state\.pickerOpen\) closePicker\(\)/);
});

// ---------- 10. нет новых z-index ----------

test("stacking: набор z-index в todo.js не расширился", () => {
  const found = [...source.matchAll(/z-index:\s*([^;]+);/g)].map((m) => m[1].trim());
  // Удаление floating-режима планера убрало один z-index из набора.
  assert.deepEqual(found, ["2147483003", "2147483003", "5"]);
});

// ---------- 11. нет блокирующих диалогов ----------

test("no blocking dialogs: нет window.confirm/window.alert/alert()", () => {
  assert.doesNotMatch(source, /window\.(confirm|alert)\s*\(/);
  assert.doesNotMatch(source, /\balert\s*\(/);
});
