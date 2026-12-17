// Тесты четырёх видов сетки запчастей в «Запчастях» CFMod.
// Чистые хелперы вынимаются из классического скрипта через vm без DOM:
// guard монтирования (__crmfixCartMounted) возвращает до первого обращения к
// document. Всё остальное — проверки контракта исходника (source assertions).
// Запуск: node --test tests/cart-view-modes.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const CART_FILE = fileURLToPath(new URL("../content/cart.js", import.meta.url));
const source = readFileSync(CART_FILE, "utf8");

function loadViewModeApi() {
  const sandbox = { window: { __cfLauncher: {}, __crmfixCartMounted: true } };
  vm.runInNewContext(source, sandbox, { filename: "content/cart.js" });
  const api = sandbox.window.__cfCartViewModes;
  assert.ok(api, "чистые хелперы не опубликованы на window.__cfCartViewModes");
  return api;
}

/** Новый CSS-блок режимов: от комментария до prefers-reduced-motion. */
function viewModesCss() {
  const start = source.indexOf("/* --- Виды сетки запчастей");
  const end = source.indexOf("@media (prefers-reduced-motion", start);
  assert.ok(start > -1 && end > start, "CSS-блок видов сетки не найден");
  return source.slice(start, end);
}

/** Отдельный слушатель переключателя (после основного data-act-делегата). */
function viewModeListenerCode() {
  const marker = "// Переключатель вида — отдельный слушатель";
  const start = source.indexOf(marker);
  const first = source.indexOf("root.addEventListener", start);
  const end = source.indexOf("root.addEventListener", first + 1);
  assert.ok(start > -1 && end > first, "слушатель переключателя не найден");
  return source.slice(first, end);
}

// --- Чистые хелперы ---------------------------------------------------------

test("normalizeViewMode: четыре режима и fallback на list", () => {
  const { VIEW_MODES, DEFAULT_VIEW_MODE, normalizeViewMode } = loadViewModeApi();
  assert.deepEqual([...VIEW_MODES], ["list", "compact", "cards", "gallery"]);
  assert.equal(DEFAULT_VIEW_MODE, "list");
  for (const mode of VIEW_MODES) assert.equal(normalizeViewMode(mode), mode);
  for (const bad of ["", "LIST", "grid", " list", null, undefined, 0, 1, {}, [], NaN]) {
    assert.equal(normalizeViewMode(bad), "list", `ожидался fallback для ${String(bad)}`);
  }
});

test("viewModeClass: детерминированный маппинг режима в класс", () => {
  const { viewModeClass } = loadViewModeApi();
  assert.equal(viewModeClass("list"), "view-list");
  assert.equal(viewModeClass("compact"), "view-compact");
  assert.equal(viewModeClass("cards"), "view-cards");
  assert.equal(viewModeClass("gallery"), "view-gallery");
  assert.equal(viewModeClass("мусор"), "view-list");
  assert.equal(viewModeClass(), "view-list");
});

// --- Разметка и CSS ---------------------------------------------------------

test("состояние и data-view: четыре declarative-варианта на контейнере результатов", () => {
  assert.match(source, /viewMode:\s*"list"/);
  assert.match(source, /<div class="search-view" data-view="list"><\/div>/);
  assert.match(source, /searchView\.dataset\.view\s*=\s*mode/);
  assert.match(source, /parts-list " \+ viewModeClass\(state\.viewMode\)/);
  for (const mode of ["compact", "cards", "gallery"]) {
    assert.match(source, new RegExp('\\[data-view="' + mode + '"\\]'));
  }
  assert.match(source, /node\("div", "part-row cf-card"\)/);
  // list не получает собственных правил — его вёрстка остаётся прежней.
  const css = viewModesCss();
  assert.doesNotMatch(css, /\[data-view="list"\]/);
});

test("сегментированный переключатель: 4 кнопки, SVG, русские подписи, is-active/aria-pressed", () => {
  assert.match(source, /class="view-switch cf-tabs" role="group" aria-label="Вид отображения запчастей"/);
  assert.match(source, /class="cf-tab is-active"/);
  const labels = { list: "Список", compact: "Компакт", cards: "Карточки", gallery: "Галерея" };
  for (const [mode, label] of Object.entries(labels)) {
    const re = new RegExp(
      'data-act="view-mode" data-view-mode="' + mode + '"[\\s\\S]*?title="' + label +
      '" aria-label="' + label + '"'
    );
    assert.match(source, re, `кнопка ${mode} без иконки/подписи ${label}`);
  }
  assert.equal((source.match(/<svg viewBox="0 0 16 16"/g) || []).length, 4);
  assert.match(source, /aria-pressed="true"/);
  assert.equal((source.match(/aria-pressed="false"/g) || []).length, 3);
  assert.match(source, /button\.classList\.toggle\("is-active", active\)/);
  assert.match(source, /button\.setAttribute\("aria-pressed", String\(active\)\)/);
});

test("разметка режимов: card/gallery/buildOfferView и общие фабрики узлов", () => {
  assert.match(source, /function buildOfferView\(offer, index, mode\)/);
  assert.match(source, /if \(mode === "cards"\)/);
  assert.match(source, /if \(mode === "gallery"\)/);
  assert.match(source, /node\("div", "part-card cf-card"\)/);
  assert.match(source, /node\("div", "part-gallery cf-card"\)/);
  assert.match(source, /node\("div", "part-row cf-card"\)/);
  // Все четыре ветки собирают фото/количество/кнопку через одни и те же фабрики.
  assert.match(source, /const photo = photoButton\(offer\.image, offer\.name\)/);
  assert.match(source, /function makeOfferQty\(offer, index, available\)/);
  assert.match(source, /function makeOfferAction\(offer, index, available\)/);
  assert.match(source, /footer\.appendChild\(qty\);\s*footer\.appendChild\(action\);/);
});

test("CSS: только cf-токены и компоненты, без новых слоёв и палитры", () => {
  const css = viewModesCss();
  assert.doesNotMatch(css, /z-index/);
  assert.doesNotMatch(css, /#(?:[0-9a-f]{3}|[0-9a-f]{6})\b/i);
  assert.doesNotMatch(css, /!important/);
  assert.match(css, /\.view-switch\.cf-tabs/);
  assert.match(css, /\.view-switch \.cf-tab/);
  // сетки cards/gallery — auto-fill/minmax, компакт — 28px миниатюра.
  assert.equal((css.match(/grid-template-columns:\s*repeat\(auto-fill,\s*minmax\(/g) || []).length, 2);
  assert.match(css, /\[data-view="compact"\] \.photo-thumb \{ width: 28px; height: 28px/);
});

test("адаптив: cards/gallery в одну колонку ≤600px, компакт без горизонтального переполнения", () => {
  const css = viewModesCss();
  assert.match(css, /@media \(max-width: 600px\)/);
  assert.match(
    css,
    /\[data-view="cards"\] \.parts-list,[\s\S]*?\[data-view="gallery"\] \.parts-list \{ grid-template-columns: 1fr; \}/
  );
  assert.match(css, /\[data-view="compact"\] \.part-row\.cf-card > \* \{ min-width: 0; \}/);
  assert.match(css, /grid-template-columns: 28px minmax\(0, 1fr\)/);
  assert.match(css, /\.row-price \{ overflow: hidden; text-overflow: ellipsis; \}/);
});

// --- Сохранение существующих обработчиков и контрактов ----------------------

test("data-act обработчики на месте: добавление, qty, фото, корзина, оформление", () => {
  const acts = [
    "toggle", "close", "cart-toggle", "cart-close", "photo", "photo-close",
    "search", "refresh", "side-section", "category", "supplier", "available", "price-max",
    "price-clear", "reset-filters", "open-settings", "offer-qty-dec",
    "offer-qty-inc", "qty-dec", "qty-inc", "qty-input", "add", "remove", "checkout"
  ];
  for (const act of acts) {
    assert.match(source, new RegExp('act === "' + act + '"'), `утрачен обработчик ${act}`);
  }
  assert.match(source, /button\.dataset\.act = "photo"/);
  assert.match(source, /add\.dataset\.act = "add"/);
  assert.match(source, /input\.dataset\.act = "offer-qty-input"/);
  assert.match(source, /function photoButton\(src, title\)/);
  assert.match(source, /openLightbox\(button\.dataset\.src, button\.dataset\.title\)/);
  assert.match(source, /matches\("input\[data-act='offer-qty-input'\]"\)/);
});

test("переключатель не шлёт сообщений и не трогает остальные data-act", () => {
  const code = viewModeListenerCode();
  assert.doesNotMatch(code, /\bsend\s*\(/);
  assert.doesNotMatch(code, /chrome\./);
  assert.doesNotMatch(code, /type:\s*"/);
  assert.match(code, /state\.viewMode = mode/);
  assert.match(code, /syncViewMode\(\)/);
  assert.match(code, /renderSearch\(\)/);

  const calls = [];
  let handler = null;
  const sandbox = {
    root: {
      addEventListener: (name, fn) => { if (name === "click") handler = fn; },
      contains: () => true
    },
    state: { viewMode: "list" },
    normalizeViewMode: (v) => ["list", "compact", "cards", "gallery"].includes(v) ? v : "list",
    syncViewMode: () => calls.push("sync"),
    renderSearch: () => calls.push("render")
  };
  vm.runInNewContext(code, sandbox, { filename: "view-mode-listener.js" });
  assert.equal(typeof handler, "function");

  const event = (act, mode) => ({
    target: {
      closest: (sel) => sel === "[data-act='view-mode']" && act === "view-mode"
        ? { dataset: { viewMode: mode } }
        : null
    }
  });

  handler(event("add", "cards"));
  assert.deepEqual(calls, [], "чужой data-act не должен перерисовывать список");
  handler(event("view-mode", "cards"));
  assert.equal(sandbox.state.viewMode, "cards");
  assert.deepEqual(calls, ["sync", "render"]);
  handler(event("view-mode", "cards"));
  assert.deepEqual(calls, ["sync", "render"], "повторный клик по активному режиму — no-op");
  handler(event("view-mode", "мусор"));
  assert.equal(sandbox.state.viewMode, "list");
  assert.deepEqual(calls, ["sync", "render", "sync", "render"]);
});

test("критические блоки сохранены: observePriceModal, ORDER_PLACE, polling, launcher", () => {
  assert.match(source, /function observePriceModal\(\)\s*\{/);
  assert.match(source, /new MutationObserver\(/);
  assert.match(source, /state\.armed !== key/);
  assert.match(source, /type: "ORDER_PLACE"/);
  assert.match(source, /confirm: true/);
  assert.match(source, /function startCartPolling\(\)/);
  assert.match(source, /chrome\.storage\.onChanged\.addListener/);
  assert.match(source, /window\.__cfLauncher\.mount\(host\)/);
  assert.doesNotMatch(source, /chrome\.storage\.local\.(?:get|set)\(/);
  // Режимы живут только в памяти виджета.
  assert.match(source, /if \(window\.__crmfixCartMounted\) return;/);
});
