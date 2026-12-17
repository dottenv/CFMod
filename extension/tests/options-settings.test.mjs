// Статические проверки полной страницы настроек CFMod.
// Все дубли (поставщики, сессии, проверка, номенклатура) живут в модалке CRM,
// поэтому здесь остаются только глобальное оформление заказов и диагностика.
// Запуск: node --test tests/options-settings.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../options.html", import.meta.url), "utf8");
const js = readFileSync(new URL("../options.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../options.css", import.meta.url), "utf8");
const pkg = readFileSync(new URL("../package.json", import.meta.url), "utf8");

// Идентификаторы удалённых вкладок, карточек и их полей.
const удалённыеId = [
  "daysBack", "windowBeforeDays", "windowAfterDays",
  "useSumMatch", "sumTolerancePercent", "autoCheck", "autoCheckMinutes",
  "suppliersList", "supplierKeepAlive", "supplierKeepAliveMinutes",
  "openSupplierTabsBtn", "keepAliveOutput", "supplierOrderOptions",
  "mappingsTable", "newMappingKey", "newMappingFolder", "newMappingType", "addMappingBtn"
];

// Функции, хелперы и импорты, которые использовались только удалёнными блоками.
const удалённыйКод = [
  "renderGeneral", "renderSuppliers", "renderKeepAlive",
  "renderFolderSelects", "renderMappingsTable", "loadPartOptions",
  "escapeHtml", "debounce", "normName", "fulfillmentLabel", "paymentLabel",
  "SUPPLIERS", "parserInfo", "normalizeLinkOrderOptions", "effectiveOrderOptions",
  "FULFILLMENT", "PAYMENT", "DEFAULT_ORDER_DEFAULTS"
];

test("в options.html нет вкладок и панелей «Поставщики» и «Общие»", () => {
  for (const имя of ["suppliers", "general"]) {
    assert.ok(!html.includes(`data-tab="${имя}"`), `осталась вкладка ${имя}`);
    assert.ok(!html.includes(`data-panel="${имя}"`), `осталась панель ${имя}`);
  }
  for (const заголовок of [
    "Период сверки", "Сверка по сумме", "Автоматическая проверка",
    "Связки CRM ↔ Сайт поставщика", "Сессии поставщиков",
    "Переопределения на уровне поставщика",
    "Номенклатура: правила для неизвестных позиций"
  ]) {
    assert.ok(!html.includes(заголовок), `остался дублирующий заголовок: ${заголовок}`);
  }
});

test("в options.html удалены все поля дублирующих карточек", () => {
  for (const id of удалённыеId) {
    assert.ok(!html.includes(`id="${id}"`), `в разметке остался id="${id}"`);
  }
  assert.ok(!html.includes("id=\"supplierOrderOptions\""), "остался контейнер supplierOrderOptions");
});

test("в options.js удалены функции, импорты и обработчики дублей", () => {
  for (const имя of удалённыйКод) {
    assert.ok(!new RegExp(`\\b${имя}\\b`).test(js), `в options.js осталось ${имя}`);
  }
  for (const id of удалённыеId) {
    assert.ok(!new RegExp(`#${id}\\b`).test(js), `в options.js остался обработчик #${id}`);
  }
  for (const строка of ["supplierLinks", "SAVE_PART_MAPPINGS", "PART_OPTIONS", "SUPPLIER_TABS_KEEPALIVE"]) {
    assert.ok(!js.includes(строка), `в options.js осталось обращение ${строка}`);
  }
});

test("уникальные элементы и переключение вкладок сохранены", () => {
  for (const id of [
    "orderDefaultFulfillment", "orderDefaultPayment",
    "checkAuthBtn", "openCrmfixBtn", "diagOutput", "toast"
  ]) {
    assert.ok(html.includes(`id="${id}"`), `в разметке отсутствует id="${id}"`);
  }
  for (const селектор of [
    "#orderDefaultFulfillment", "#orderDefaultPayment",
    "#checkAuthBtn", "#openCrmfixBtn", "#diagOutput"
  ]) {
    assert.ok(js.includes(селектор), `в options.js отсутствует ${селектор}`);
  }
  assert.equal((html.match(/data-tab="/g) || []).length, 3, "вкладки: заказы + КП + дополнительно");
  assert.equal((html.match(/data-panel="/g) || []).length, 3, "панели: заказы + КП + дополнительно");
  assert.ok(html.includes('class="tab cf-tab active" data-tab="orders"'), "активная вкладка — «Оформление заказов»");
  assert.ok(js.includes('$$(".tab")'), "не осталась обработка вкладок");
  assert.ok(js.includes('data-panel="${tab.dataset.tab}"'), "не осталось переключение панелей");
  assert.ok(js.includes('?.classList.add("active")'), "нет защиты от отсутствующей панели");
  assert.ok(html.includes("плавающую шестерёнку"), "нет указания на настройки в CRM");
});

test("идентификаторы разметки и обработчики options.js совпадают", () => {
  const htmlId = [...html.matchAll(/\bid="([^"]+)"/g)].map((совпадение) => совпадение[1]);
  const jsId = [...js.matchAll(/#([A-Za-z][\w-]*)/g)].map((совпадение) => совпадение[1]);

  // Контейнер уведомлений сохранён по требованию: он стилизуется через .toast,
  // но отдельного обработчика в options.js не имеет.
  const безОбработчика = new Set(["toast"]);

  for (const id of htmlId) {
    if (безОбработчика.has(id)) continue;
    assert.ok(jsId.includes(id), `у id="${id}" нет обработчика в options.js`);
  }
  for (const id of jsId) {
    assert.ok(htmlId.includes(id), `в options.js есть висячий обработчик #${id}`);
  }
});

test("мёртвые стили удалены, токены и адаптив сохранены", () => {
  for (const стиль of [".supplier-head", ".parser", ".link-name", ".input-wrap", ".toggle", "[data-del]", "table {"]) {
    assert.ok(!css.includes(стиль), `в options.css остался мёртвый стиль ${стиль}`);
  }
  for (const стиль of ["--cf-primary", ".panel.active", "overflow-x: auto", ".diag", ".toast", "prefers-color-scheme: dark"]) {
    assert.ok(css.includes(стиль), `в options.css отсутствует ${стиль}`);
  }
  assert.ok(!html.includes("cdn"), "нельзя подключать внешние зависимости");
  assert.ok(!/linear-gradient|radial-gradient/.test(css), "нельзя использовать градиенты");
});

test("версия расширения и запрещённые слова не затронуты", () => {
  assert.ok(pkg.includes('"version": "2.1.0"'), "версия расширения изменилась");
  for (const [имя, исходник] of [["options.html", html], ["options.js", js], ["options.css", css]]) {
    assert.ok(!/ozon|sueet/i.test(исходник), `в ${имя} есть запрещённое слово`);
  }
});
