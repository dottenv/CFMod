// Тесты UI панели «Маркет» (content/cart.js): каталог запчастей, фильтры,
// корзина и оформление. Заказы сторонних витрин в интерфейсе не представлены.
// Запуск: node --test tests/marketplace-ui.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const FILE = fileURLToPath(new URL("../content/cart.js", import.meta.url));
const source = readFileSync(FILE, "utf8");

function slice(from, to) {
  const start = source.indexOf(from);
  assert.ok(start >= 0, `не найден блок: ${from}`);
  const end = source.indexOf(to, start);
  assert.ok(end > start, `не найден конец блока: ${to}`);
  return source.slice(start, end);
}

test("панель называется «Маркет», внутренний каталог «Запчасти» без таб-бара", () => {
  assert.match(source, /title="Маркет: поиск у всех поставщиков"/);
  assert.match(source, /aria-label="Маркет"/);
  assert.match(source, /<div class="head-title">Маркет<\/div>/);
  // «Запчасти» остаётся внутренним названием: id, aria-label и комментарий.
  assert.match(source, /class="parts-view" id="crmfix-parts-view" role="region" aria-label="Запчасти"/);
  assert.match(source, /aria-controls="crmfix-parts-view"/);
  assert.match(source, /[Вв]нутренний каталог «Запчасти»/);
  // Второй вкладки больше нет — визуальный таб-бар и его обработчик удалены.
  assert.doesNotMatch(source, /class="panel-tabs|data-act="tab"|data-tab="parts"|role="tablist"|act === "tab"/);
});

test("дубль селектора поставщика под строкой поиска удалён", () => {
  assert.doesNotMatch(source, /supplierFilter|supplier-filter|filter-row|renderSupplierFilter/);
  assert.match(source, /<div class="search-row">[\s\S]*?<\/div>\s*<div class="search-status"/);
  assert.match(source, /class="side-suppliers"/);
  assert.match(source, /act: "supplier"/);
  assert.match(source, /state\.parser = button\.dataset\.parser \|\| ""/);
  assert.match(source, /function resetFilters\(\) \{[\s\S]*?state\.parser = ""/);
});

test("статус поиска берёт подпись поставщика из __cfPartsFilters с fallback", () => {
  assert.match(source, /window\.__cfPartsFilters/);
  assert.match(source, /withPartsFilters\("supplierLabel"/);
  assert.match(source, /const supplierName = partsSupplierLabel\(state\.parser\)/);
  assert.doesNotMatch(source, /supplierFilter\.selectedOptions/);
  assert.match(source, /\(info && \(info\.label \|\| info\.name\)\) \|\| parser/);
});

test("сайдбар: три разворачиваемые секции, по умолчанию свёрнуты только категории", () => {
  for (const id of ["categories", "suppliers", "warehouses"]) {
    assert.match(source, new RegExp('<section class="side-section" data-section="' + id + '">'));
    assert.match(source, new RegExp('data-act="side-section" data-section="' + id + '"'));
    assert.match(source, new RegExp('aria-controls="crmfix-side-' + id + '"'));
  }
  assert.match(source, /class="side-arrow" aria-hidden="true">▾/);
  assert.match(source, /withPartsFilters\("sectionState"/);
  assert.match(source, /collapsed: typeof stored === "boolean" \? stored : id === "categories"/);
  assert.match(source, /act === "side-section"/);
  assert.match(source, /body\.hidden = collapsed/);
  // Секция «Фильтры» остаётся развёрнутой: у неё нет кнопки-переключателя.
  assert.match(source, /<div class="side-title">Фильтры<\/div>/);
  assert.doesNotMatch(source, /data-section="filters"/);
});

test("«Только в наличии» и «Сбросить фильтры» лежат в .filter-actions", () => {
  const actions = slice('              <div class="filter-actions">', "            </div>\n            <section class=\"side-section\"");
  assert.match(actions, /class="side-item cf-btn cf-btn--ghost available-filter"/);
  assert.match(actions, /data-act="available"/);
  assert.match(actions, /<span>Только в наличии<\/span><span class="cnt">нет<\/span>/);
  assert.match(actions, /data-act="reset-filters"/);
  assert.match(actions, /<span>Сбросить фильтры<\/span><span class="cnt"/);
  assert.match(source, /\.filter-actions \.side-item\.cf-btn \{[\s\S]*?min-height: var\(--cf-btn-height\)/);
  assert.match(source, /\.filter-actions \.side-item \.cnt \{[\s\S]*?flex: 0 0 28px/);
});

test("cf-suppliers-changed: перечитать LIST_WAREHOUSES и перерисовать фильтры", () => {
  const handler = slice('window.addEventListener("cf-suppliers-changed"', "  function ensureMounted() {");
  assert.match(handler, /loadWarehouses\(true\)/);
  assert.match(handler, /ensureValidParser\(\)/);
  assert.match(handler, /renderSidebar\(\)/);
  assert.match(handler, /renderCart\(\)/);
  assert.match(source, /function loadWarehouses\(force = false\)/);
  assert.match(source, /if \(active\.length && !active\.some\(\(info\) => info\.parser === s\.parser\)\) continue;/);
});

test("витрины заказов и переключатели источников в UI удалены", () => {
  assert.doesNotMatch(source, /data-tab="orders"|id="crmfix-orders-view"|class="orders-view|class="orders-toolbar/);
  assert.doesNotMatch(source, /class="mp-pill|class="orders-mp-list|tab-count|market-badge|btn-market|row-status\.market/);
  assert.doesNotMatch(source, /data-act="market-/);
  assert.doesNotMatch(source, /orders-mp-list|orders-hint|data-market-scan|data-mp-count/);
});

test("результаты поиска — только предложения с корзиной и счётчиком количества", () => {
  assert.match(source, /function makeOfferAction\(offer, index, available\)/);
  assert.match(source, /add\.dataset\.act = "add"/);
  assert.match(source, /function makeOfferQty\(offer, index, available\)/);
  assert.match(source, /return available \? makeOfferStepper\(offer, index\) : node\("div", "offer-qty"\);/);
  assert.match(source, /const status = makeOfferStatus\(available, badge\);/);
  assert.doesNotMatch(source, /marketOrder|marketArm|marketLoaded|marketLoading/);
});

test("в UI не осталось хелперов и сообщений заказного моста", () => {
  assert.doesNotMatch(source, /\bMP_[A-Z0-9_]+\b/);
  assert.doesNotMatch(source, /cfMarketOrders|normalizeIncomingUrl|normalizeOrders|normalizeOrder\(/);
  assert.doesNotMatch(source, /function orderCard\(|function renderOrders\(|function loadMarketOrders\(/);
  assert.doesNotMatch(source, /filterOrders\(|orderTrackUrl\(|badgeCount\(/);
  assert.match(source, /type: "CART_ALL"/);
  assert.match(source, /type: "ORDER_PLACE"/);
});

test("внешние URL и CDN не используются, оформление остаётся ручным", () => {
  assert.doesNotMatch(source, /https?:\/\//);
  assert.doesNotMatch(source, /cdnjs|jsdelivr|unpkg|googleapis|bootstrap/i);
  assert.match(source, /--cf-primary/);
  assert.match(source, /state\.armed !== key/);
  assert.match(source, /confirm: true/);
  assert.doesNotMatch(source, /window\s*\.\s*(?:confirm|prompt)\s*\(/);
});

test("лаунчеры без hover: синий фон, .active/.focus-visible на месте", () => {
  assert.match(source, /background: var\(--cf-launcher-bg\); color: var\(--cf-launcher-text\);/);
  assert.doesNotMatch(source, /\.trigger:hover/);
  assert.match(source, /\.trigger:active \{/);
  assert.match(source, /\.trigger:focus-visible \{/);
});

test("инфраструктура панели сохранена: polling, body, guard mount, observePriceModal", () => {
  assert.match(source, /function observePriceModal\(\)\s*\{/);
  assert.match(source, /new MutationObserver\(/);
  assert.match(source, /function startCartPolling\(\)/);
  assert.match(source, /chrome\.storage\.onChanged\.addListener/);
  assert.match(source, /if \(!window\.__cfLauncher\) return;/);
  assert.match(source, /window\.__cfLauncher\.mount\(host\)/);
  assert.match(source, /document\.body\.appendChild\(host\)/);
  assert.match(source, /if \(window\.__crmfixCartMounted\) return;/);
});
