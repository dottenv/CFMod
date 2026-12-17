// Кнопка «В магазине» для всех четырёх видов сетки запчастей (content/cart.js).
// Проверяются чистый хелпер безопасного URL в vm, единая фабрика кнопки и её
// подключение через общий makeOfferInfo() — без дублирования в list/compact/
// cards/gallery. Запуск: node --test tests/cart-store-link.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const source = readFileSync(
  fileURLToPath(new URL("../content/cart.js", import.meta.url)),
  "utf8"
);

function slice(from, to) {
  const start = source.indexOf(from);
  assert.ok(start >= 0, `не найден блок: ${from}`);
  const end = source.indexOf(to, start);
  assert.ok(end > start, `не найден конец блока: ${to}`);
  return source.slice(start, end);
}

function loadLinksApi() {
  const sandbox = {
    window: { __cfLauncher: {}, __crmfixCartMounted: true },
    URL
  };
  vm.runInNewContext(source, sandbox, { filename: "content/cart.js" });
  const api = sandbox.window.__cfCartLinks;
  assert.ok(api && typeof api.safeOfferUrl === "function",
    "чистый хелпер безопасного URL не опубликован");
  return api;
}

test("safeOfferUrl: разрешены только http/https, относительный адрес берёт origin товара", () => {
  const { safeOfferUrl } = loadLinksApi();
  const httpsUrl = "https://" + "supplier.example/card/1?utm=cfmod";
  const httpUrl = "http:" + "//supplier.example/card/2";

  assert.equal(safeOfferUrl(httpsUrl), httpsUrl);
  assert.equal(safeOfferUrl(httpUrl), httpUrl);
  assert.equal(safeOfferUrl("  " + httpsUrl + "  "), httpsUrl);
  assert.equal(safeOfferUrl("/card/7", "https://supplier.example"),
    "https://supplier.example/card/7");
  assert.equal(safeOfferUrl("../card/8", "https://supplier.example/catalog/item/"),
    "https://supplier.example/catalog/card/8");
  // Без надёжного origin protocol-relative адрес не превращается в ссылку.
  assert.equal(safeOfferUrl("//supplier.example/card/9"), "");
});

test("safeOfferUrl: мусор, чужие схемы и нестроки не ломают рендер", () => {
  const { safeOfferUrl } = loadLinksApi();
  const bad = [
    "", "   ", null, undefined, 0, 1, {}, [],
    "javascript:" + "alert(1)", "data:text/html;base64,AAAA",
    "about:blank", "ftp:" + "//supplier.example/file",
    "mailto:user@example.com", "not a url",
    "javascript:" + "//supplier.example/card"
  ];
  for (const value of bad) {
    assert.equal(safeOfferUrl(value, "https://supplier.example"), "",
      `ожидался отказ для ${String(value)}`);
  }
  assert.equal(safeOfferUrl("/card/10", "javascript:" + "alert(1)"), "");
});

test("кнопка карточки: одна фабрика, нативная ссылка и только безопасный href", () => {
  const helper = slice("  function makeOfferStoreLink(offer) {", "  function makeOfferInfo(offer, withSupplier) {");
  assert.match(helper, /safeOfferUrl\(offer && offer\.href, offer && offer\.origin\)/);
  assert.match(helper, /if \(!url\) return null;/);
  assert.match(helper, /node\("a", "btn-store cf-btn cf-btn--ghost"\)/);
  assert.match(helper, /link\.href = url;/);
  assert.match(helper, /link\.target = "_blank"/);
  assert.match(helper, /link\.rel = "noopener noreferrer"/);
  assert.match(helper, /setAttribute\("aria-label",/);
  assert.match(helper, /<svg viewBox="0 0 24 24"/);
  assert.match(helper, /<span class="store-label">В магазине<\/span>/);
  assert.doesNotMatch(helper, /link\.href\s*=\s*offer\.href/);
  assert.doesNotMatch(helper, /window\.open/);
  assert.doesNotMatch(source, /https?:\/\//);
});

test("кнопка есть во всех четырёх режимах через общий makeOfferInfo", () => {
  const info = slice("  function makeOfferInfo(offer, withSupplier) {", "  function makeOfferStatus");
  assert.equal((info.match(/const store = makeOfferStoreLink\(offer\);/g) || []).length, 1);
  assert.match(info, /if \(store\) meta\.appendChild\(store\);/);

  const view = slice("  function buildOfferView(offer, index, mode) {", "  function renderSearch() {");
  assert.equal((view.match(/makeOfferInfo\(offer,/g) || []).length, 3,
    "ожидались три точки вставки: cards, gallery и общая для list/compact");
  assert.match(view, /if \(mode === "cards"\)[\s\S]*?makeOfferInfo\(offer, false\)/);
  assert.match(view, /if \(mode === "gallery"\)[\s\S]*?makeOfferInfo\(offer, true\)/);
  assert.match(view, /const row = node\("div", "part-row cf-card"\);[\s\S]*?makeOfferInfo\(offer, true\)/);
  assert.equal((view.match(/makeOfferStoreLink\(/g) || []).length, 0,
    "ветки режимов не должны вызывать фабрику напрямую");
});

test("стили кнопки построены на cf-токенах и не меняют сетку", () => {
  const css = slice("      .btn-store.cf-btn {", "      .item-remove {");
  assert.doesNotMatch(css, /z-index/);
  assert.doesNotMatch(css, /#(?:[0-9a-f]{3}|[0-9a-f]{6})\b/i);
  assert.doesNotMatch(css, /!important/);
  assert.match(css, /var\(--cf-/);
  assert.match(css, /text-decoration:\s*none/);
  assert.match(css, /\.btn-store\.cf-btn:hover/);
  assert.match(css, /\.btn-store:focus-visible/);
});
