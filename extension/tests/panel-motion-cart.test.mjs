// Единая анимация открытия оверлеев «Запчастей» (content/cart.js): полноэкранное
// окно, выпадающая корзина и лайтбокс фото используют общие cf-anim-* из
// shared/ui. Чистый хелпер replayOpenAnim исполняется в vm, остальное —
// проверки контракта исходника.
//
// Запуск: node --test tests/panel-motion-cart.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const CART_FILE = fileURLToPath(new URL("../content/cart.js", import.meta.url));
const DOM_FILE = fileURLToPath(new URL("../shared/ui/dom.js", import.meta.url));
const source = readFileSync(CART_FILE, "utf8");
const domSource = readFileSync(DOM_FILE, "utf8");

function slice(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, `не найден блок: ${startMarker}`);
  const end = source.indexOf(endMarker, start);
  assert.ok(end > start, `не найден конец блока: ${endMarker}`);
  return source.slice(start, end);
}

// Хелпер перезапуска анимации живёт в shared/ui/dom.js (единый для панелей).
// В cart.js осталась только делегация — её контракт и проверяем.
const HELPER = domSource
  .slice(domSource.indexOf("export function replayOpenAnim"))
  .replace(/^export /, "");

const CART_DELEGATES = /const replayOpenAnim = window\.__cfUiDom\.replayOpenAnim;/;

function makeEl() {
  const set = new Set();
  return {
    classList: {
      add: (...names) => names.forEach((name) => set.add(name)),
      remove: (...names) => names.forEach((name) => set.delete(name)),
      contains: (name) => set.has(name)
    }
  };
}

function loadHelper({ withRaf = true } = {}) {
  const frames = [];
  const sandbox = {};
  if (withRaf) sandbox.requestAnimationFrame = (cb) => { frames.push(cb); return frames.length; };
  vm.runInNewContext(
    HELPER + "\n;globalThis.__replay = replayOpenAnim;",
    sandbox,
    { filename: "cart-replay.js" }
  );
  return { replay: sandbox.__replay, frames };
}

// ---------- 1. чистый хелпер ----------

test("replayOpenAnim: снимает класс синхронно и возвращает его в следующем кадре", () => {
  const { replay, frames } = loadHelper();
  const el = makeEl();
  el.classList.add("cf-anim-fade");
  replay(el, "cf-anim-fade");
  assert.equal(el.classList.contains("cf-anim-fade"), false, "remove до кадра");
  assert.equal(frames.length, 1);
  frames[0]();
  assert.equal(el.classList.contains("cf-anim-fade"), true, "add после кадра");
});

test("replayOpenAnim: без rAF добавляет класс сразу; пустые аргументы безопасны", () => {
  const { replay, frames } = loadHelper({ withRaf: false });
  const el = makeEl();
  assert.doesNotThrow(() => replay(null, "cf-anim-fade"));
  assert.doesNotThrow(() => replay(el, ""));
  replay(el, "cf-anim-pop");
  assert.equal(el.classList.contains("cf-anim-pop"), true, "sync-фолбэк");
  assert.equal(frames.length, 0);
});

// ---------- 2. подключение к оверлеям ----------

test("«Запчасти»: хелпер анимации берётся из общего shared/ui/dom.js", () => {
  assert.match(source, CART_DELEGATES);
});

test("«Запчасти»: полноэкранное окно проявляется cf-anim-fade", () => {
  const setOpen = slice("  function setOpen(open) {", "  // --- Выпадающая корзина");
  assert.match(setOpen, /if \(open\) replayOpenAnim\(pop, "cf-anim-fade"\)/);
  assert.match(setOpen, /else pop\.classList\.remove\("cf-anim-fade"\)/);
});

test("выпадающая корзина всплывает cf-anim-pop", () => {
  const setCartOpen = slice("  function setCartOpen(open) {", "  function markCartUpdated");
  assert.match(setCartOpen, /if \(open\) replayOpenAnim\(cartDropdown, "cf-anim-pop"\)/);
  assert.match(setCartOpen, /else cartDropdown\.classList\.remove\("cf-anim-pop"\)/);
});

test("лайтбокс фото: fade на оверлее и pop на карточке, снятие при закрытии", () => {
  const open = slice("  function openLightbox(src, title) {", "  function closeLightbox() {");
  assert.match(open, /replayOpenAnim\(photoOverlay, "cf-anim-fade"\)/);
  assert.match(open, /replayOpenAnim\(\$\("\.photo-dialog"\), "cf-anim-pop"\)/);
  const close = slice("  function closeLightbox() {", "  // --- Плоский список результатов");
  assert.match(close, /photoOverlay\.classList\.remove\("cf-anim-fade"\)/);
  assert.match(close, /dialog\.classList\.remove\("cf-anim-pop"\)/);
});

// ---------- 3. никаких локальных keyframes и внешних зависимостей ----------

test("cart: анимация берётся из shared/ui, локальных @keyframes входа нет", () => {
  assert.doesNotMatch(source, /@keyframes\s+cf-(?:overlay|panel)-in/);
  assert.match(source, /window\.__cfUi\.injectUiStyles\(root\)/);
});

test("стрелка секций сайдбара использует только cf-токен движения", () => {
  assert.match(source, /\.side-section-head \.side-arrow \{[\s\S]*?transition: transform var\(--cf-motion-fast\)/);
  assert.match(source, /\.side-section\.collapsed \.side-arrow \{ transform: rotate\(-90deg\); \}/);
  assert.doesNotMatch(source, /@keyframes\s+(?:side|section|arrow)/);
});
