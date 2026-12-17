// Тесты режима «Коммерческое предложение» (КП) в content/cart.js.
// P0: двухпанельный layout, sticky-итог, починенный .kp-line, итог не скрыт при 0,
//     не стираем ввод модели, сохраняем scroll/фокус, счётчики/фильтры.
// P2.1: автосохранение черновика + безопасный сброс (двойное подтверждение, без window.confirm).
// P3: без лимитов/«показать все», запчасти к услугам без гейта наличия,
//     Android-услуги прайса, флаги пересчитывают существующие строки.
// Запуск: node --test tests/kp-ui.test.mjs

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

test("двухпанельный layout: источники отделены от состава КП, sticky-итог", () => {
  assert.match(source, /\.kp-view \{[^}]*display: grid[^}]*grid-template-columns: minmax\(0, 1fr\) 360px/);
  assert.match(source, /\.kp-pane-summary \{[^}]*position: sticky|\.kp-pane-summary/);
  const sources = source.indexOf('node("div", "kp-pane kp-pane-sources")');
  const summary = source.indexOf('node("div", "kp-pane kp-pane-summary")');
  assert.ok(sources >= 0 && summary > sources, "источники идут перед итогом");
  assert.match(source, /node\("div", "kp-source-list"\)/);
  assert.match(source, /node\("div", "kp-lines kp-lines-list kp-lines-compact"\)/);
  // итог не после всех источников внутри одного скролла: отдельная панель
  assert.doesNotMatch(source, /kpView\.appendChild\(node\("div", "kp-list"\)\)/);
});

test("починен .kp-line: 4 колонки, кнопка удаления не уезжает на вторую строку", () => {
  assert.match(source, /\.kp-line \{[^}]*grid-template-columns: minmax\(0, 1fr\) auto auto auto/);
  // строка КП = name + cap + sum + acts (4 ребёнка)
  const lines = slice("function kpRenderLines", "function kpRenderSummary");
  assert.match(lines, /node\("span", "name"/);
  assert.match(lines, /node\("span", "cap"/);
  assert.match(lines, /node\("span", "sum"/);
  assert.match(lines, /node\("span", "kp-acts"/);
  // ручная форма удалена целиком, а не переиспользует .kp-line
  assert.doesNotMatch(source, /kp-manual-grid/);
  assert.doesNotMatch(source, /function kpBuildManual/);
});

test("итог не скрывается при 0 позиций + есть пустое состояние", () => {
  const summary = slice("function kpRenderSummary", "function kpNextDiscountTier");
  assert.doesNotMatch(summary, /if \(!quote \|\| !quote\.items\) return;/);
  assert.match(summary, /Итого: 0 ₽/);
  assert.match(summary, /Позиций: 0/);
  assert.match(source, /kp-empty/);
  // состав КП тоже имеет пустое состояние
  assert.match(source, /Пока пусто/);
});

test("ввод модели не стирается при перерисовке/ошибке", () => {
  assert.match(source, /k\.query = query;/);
  assert.doesNotMatch(source, /input\.value = k\.model \? "" :/);
  assert.doesNotMatch(source, /input\.value = k\.model \? ""/);
  // запрос остаётся в поле при ошибке
  const search = slice("async function kpSearchModel", "function kpClearModel");
  assert.match(search, /k\.error = "Введите модель/);
  assert.match(search, /k\.error = \(res && res\.error\)/);
});

test("сохраняются scroll и фокус", () => {
  assert.match(source, /function kpCaptureFocus/);
  assert.match(source, /function kpRestoreFocus/);
  assert.match(source, /kpRestoreFocus\(snap\)/);
  assert.match(source, /scrollTop/);
  assert.match(source, /data-focus-key/);
});

test("платформа честная: android только когда модель найдена; ручной формы больше нет", () => {
  assert.doesNotMatch(source, /res\.platform === "apple" \? "apple" : "android"\);\s*\n\s*k\.services/);
  assert.match(source, /k\.platform = k\.model \? \(res\.platform === "apple" \? "apple" : "android"\) : "";/);
  // мёртвый ручной Android-калькулятор удалён
  assert.doesNotMatch(source, /const canAndroid = Boolean\(k\.model && k\.platform === "android"\);/);
  assert.doesNotMatch(source, /function kpManualPrice/);
  assert.doesNotMatch(source, /function kpAddLine/);
});

test("счётчики и фильтры без обрезки списков", () => {
  assert.doesNotMatch(source, /KP_SOURCE_LIMIT/);
  assert.doesNotMatch(source, /function kpLimit/);
  assert.doesNotMatch(source, /kp-showall/);
  assert.doesNotMatch(source, /Показать все/);
  assert.match(source, /function kpMatch/);
  assert.match(source, /function kpSortList/);
  assert.match(source, /kp-source-count/);
  assert.match(source, /kp-lines-count/);
  assert.match(source, /data-role="kp-badge"/);
  assert.match(source, /\.kp-filter/);
  assert.match(source, /\.kp-sort/);
  // не режем список запчастей жёстко на 40
  assert.doesNotMatch(source, /k\.parts = .*\.slice\(0, 40\)/);
  // полные массивы, а не kpLimit(...).shown
  const renderSources = slice("function kpRenderSources", "function kpRenderServiceParts");
  assert.doesNotMatch(renderSources, /kpLimit\(/);
  assert.doesNotMatch(renderSources, /limited\./);
});

test("P2.1: автосохранение черновика в localStorage", () => {
  assert.match(source, /KP_STORAGE_KEY = "cfmod-kp-draft-v1"/);
  assert.match(source, /function kpPersist/);
  assert.match(source, /function kpRestore/);
  assert.match(source, /store\.setItem\(KP_STORAGE_KEY/);
  assert.match(source, /store\.getItem\(KP_STORAGE_KEY/);
  assert.match(source, /kpPersist\(\)/);
  // selected (Set) сериализуется массивом, флаги — объектом
  assert.match(source, /selected: Array\.from\(k\.selected\)/);
  assert.match(source, /flags: k\.flags/);
});

test("P2.1: безопасный сброс — двойное подтверждение, без нативных диалогов", () => {
  const reset = slice("function kpSafeReset", "function kpDoReset");
  assert.match(reset, /kpResetArmed/);
  assert.doesNotMatch(source, /window\s*\.\s*(?:confirm|prompt)\s*\(/);
  const doReset = slice("function kpDoReset", "// --- фильтрация");
  assert.match(doReset, /kpClearStorage\(\)/);
  assert.match(doReset, /kpDomBuilt = false/);
});

test("движок цен не изменён: используем window.__cfPriceCalculator", () => {
  assert.match(source, /window\.__cfPriceCalculator/);
  assert.match(source, /api\.packageQuote\(kpItems\(\), kpPricingArgs\(\)\)/);
  assert.match(source, /api\.applePriceCap/);
  assert.match(source, /api\.androidModulePrice/);
  assert.match(source, /api\.androidOutsourcePrice/);
});

test("галочки «Сложность / Риски / Оригинальная ЗЧ» в правой колонке", () => {
  assert.match(source, /function kpFlagsPanel/);
  assert.match(source, /kp-flags-panel/);
  // не внутри ручной формы слева, а в .kp-pane-summary
  const ensure = slice("function kpEnsureDom", "function kpFlagsPanel");
  assert.match(ensure, /kpFlagsPanel\(\)/);
  assert.match(source, /function kpFlagsSync/);
  assert.doesNotMatch(source, /function kpManualSync/);
  const flags = slice("function kpFlagsPanel", "// --- перерисовка частей");
  assert.match(flags, /kp-flag-complexity/);
  assert.match(flags, /kp-flag-risks/);
  assert.match(flags, /kp-flag-original/);
  assert.match(flags, /Сложность/);
  assert.match(flags, /Риски/);
  assert.match(flags, /Оригинальная ЗЧ/);
  // панель не прячется для Apple / любого состояния
  assert.doesNotMatch(source, /flagsPanel\.hidden = !canAndroid/);
});

test("флаги пересчитывают уже существующие строки КП", () => {
  const sync = slice("function kpApplyFlags", "function kpSearchModel");
  assert.match(sync, /line\.flags = Object\.assign\(\{\}, next\)/);
  assert.match(sync, /kpRecomputeLinePrice\(line\)/);
  const panelSync = slice("function kpFlagsSync", "function kpFlagsPanel");
  assert.match(panelSync, /kpApplyFlags\(flags\)/);
  assert.match(panelSync, /kpRecompute\(\)/);
});

test("kpRepriceLines не пропускает строки, ставшие service после подцепки запчасти", () => {
  const reprice = slice("function kpLinePriceLocked", "function kpRecompute()");
  assert.doesNotMatch(reprice, /line\.kind === "service"\) continue/);
  assert.match(reprice, /kpLinePriceLocked\(line\)\) continue/);
  assert.match(reprice, /kpRecomputeLinePrice\(line\)/);
  // блокируются только фиксированные строки прайса
  assert.match(source, /line\.source === "price-list"/);
  assert.match(source, /line\.priceSource === "price-list"/);
  // после изменения правил цены вызывается пересчёт строк
  const recompute = slice("function kpRecompute()", "function kpChanged");
  assert.match(recompute, /kpRepriceLines\(\)/);
});

test("запчасти к услугам без гейта наличия; исключён только основной склад", () => {
  assert.match(source, /function kpRenderServiceParts/);
  assert.match(source, /function kpOfferMatchesService/);
  assert.match(source, /function kpServiceKeyword/);
  assert.match(source, /function kpServicePartType/);
  assert.match(source, /function kpMatchPartsForService/);
  assert.match(source, /kpRenderServiceParts\(k, list\)/);
  assert.match(source, /Запчасти к услугам/);
  const sec = slice("function kpRenderServiceParts", "function kpIsMainWarehouse");
  assert.match(sec, /kpAddPartToService/);
  assert.match(sec, /\.filter\(\(offer\) => !kpIsMainWarehouse\(offer\)\)/);
  assert.doesNotMatch(sec, /offerAvailable/);
  assert.doesNotMatch(sec, /available/);
  // ранний выход для своего склада
  const addPart = slice("function kpAddPartToService", "function kpLineParts");
  assert.match(addPart, /if \(!offer \|\| kpIsMainWarehouse\(offer\)\) return;/);
  assert.doesNotMatch(addPart, /offerAvailable/);
  // услуги из КП: Apple-выбор + строки КП
  assert.match(source, /line.kind === 'service' \|\| line\.kind === 'module' \|\| line\.kind === 'outsource'/);
  // морфология подбора
  assert.match(source, /диспле/);
  assert.match(source, /акб/);
  assert.match(source, /проклейк/);
});

test("kpPartRecord и детали услуги не хранят/не показывают наличие", () => {
  const partRecord = slice("function kpPartRecord", "function kpAddPartToService");
  assert.doesNotMatch(partRecord, /offerAvailable/);
  assert.doesNotMatch(partRecord, /available:/);
  assert.doesNotMatch(partRecord, /stock:/);
  // в подробностях остаются поставщик, цена и склад
  const details = slice("function kpRenderDetails", "function kpRenderLines");
  assert.doesNotMatch(details, /rec\.available/);
  assert.doesNotMatch(details, /в корзину из КП/);
  assert.match(details, /supplierLabel/);
  assert.match(details, /warehouseName/);
  assert.match(details, /kp-part-price/);
});

test("Android-услуги прайса рендерятся и доступны для подцепки запчастей", () => {
  // нет гейта k.platform === "apple" у списка услуг
  assert.doesNotMatch(source, /k\.platform === "apple" && k\.services\.length/);
  const renderSources = slice("function kpRenderSources", "function kpRenderServiceParts");
  assert.match(renderSources, /if \(k\.model && k\.services\.length\) \{/);
  // стабильный префикс svc: для не-Apple услуг
  const options = slice("function kpServiceOptions", "function kpRenderServiceParts");
  assert.match(options, /ref: 'svc:' \+ svc\.id/);
  // клик по чекбоксу раскрывает details услуги
  assert.match(renderSources, /kk\.openServices\[ref\] = true/);
  assert.match(renderSources, /svc:\$\{service\.id\}/);
  // для Android-услуги без строки КП создаётся строка услуги, а не отдельная запчасть
  const addPart = slice("function kpAddPartToService", "function kpLineParts");
  assert.match(addPart, /ref\.startsWith\('svc:'\)/);
  assert.match(addPart, /serviceId: id/);
  assert.match(addPart, /k\.lines\.push\(line\)/);
  assert.match(addPart, /line\.cost = \(Number\(line\.cost\) \|\| 0\) \+ partCost/);
  assert.match(addPart, /kpRecomputeLinePrice\(line\)/);
});

test("Android-модель всегда получает список запчастей; скрыт только не применимый ряд", () => {
  const model = slice("function kpRenderModel", "function kpServicePrice");
  assert.doesNotMatch(model, /modelRow\.hidden = k\.platform === "apple"/);
  const searchModel = slice("async function kpSearchModel", "function kpClearModel");
  assert.match(searchModel, /if \(k\.model\) void kpSearchParts\(\)/);
  // блок «Запчасти по модели» не гейтится платформой
  const renderSources = slice("function kpRenderSources", "function kpRenderServiceParts");
  assert.match(renderSources, /if \(k\.model\) \{\s*const findBtn = node\("button", "cf-btn", k\.partsLoading \? "Ищу запчасти…" : "Найти запчасти по модели"\)/);
});

test("мертвый ручной ввод удалён: нет kpBuildManual/kpAddLine/превью/состояния manual", () => {
  assert.doesNotMatch(source, /function kpBuildManual/);
  assert.doesNotMatch(source, /function kpAddLine/);
  assert.doesNotMatch(source, /function kpManualPrice/);
  assert.doesNotMatch(source, /function kpUpdateManualPreview/);
  assert.doesNotMatch(source, /kpManualPriceInfo/);
  assert.doesNotMatch(source, /kp-manual/);
  assert.doesNotMatch(source, /kp-preview/);
  assert.doesNotMatch(source, /k\.manual/);
  assert.doesNotMatch(source, /manualError/);
  // неиспользуемые хелперы тоже убраны
  assert.doesNotMatch(source, /function kpServicesInKp/);
  assert.doesNotMatch(source, /function kpSetError/);
});

test("адаптивный список услуг/позиций КП", () => {
  assert.match(source, /\.kp-item \{[^}]*flex-wrap: wrap/);
  assert.match(source, /@media \(max-width: 480px\) \{\s*\.kp-line \{ grid-template-columns: minmax\(0, 1fr\)/);
  assert.match(source, /\.kp-line \.name \{[^}]*overflow-wrap: anywhere/);
});

test("мощный гибкий движок цены позиции kpLinePrice + прозрачность", () => {
  assert.match(source, /api\.kpLinePrice/);
  assert.match(source, /api\.kpLinePriceInfo/);
  assert.match(source, /function kpPricingMode/);
  assert.match(source, /function kpLineRules/);
  assert.match(source, /kpPricing\.pricingMode === "legacy"/);
  // legacy-режим сохраняет androidModulePrice/androidOutsourcePrice
  assert.match(source, /api\.androidModulePrice/);
  assert.match(source, /api\.androidOutsourcePrice/);
  // прозрачная разбивка на строке
  assert.match(source, /priceInfo/);
  // Apple: цена через движок с cap, listPrice и cost
  const apple = slice("function kpAppleServiceInfo", "function kpItems");
  assert.match(apple, /apple: true/);
  assert.match(apple, /appleCap/);
  assert.match(apple, /listPrice/);
  assert.match(apple, /cost/);
});

test("правило поиска: «Восстановление влагозащиты» → Скотч дисплея / Скотч задней крышки", () => {
  assert.match(source, /function kpWaterproofKeyword/);
  assert.match(source, /влагозащит|водонепроницаем/);
  // точный подбор по контексту: дисплей vs задняя крышка (iPhone)
  assert.match(source, /скотч дисплея/);
  assert.match(source, /скотч задней крышки/);
  // скотч — отдельный материал, НЕ тип «Дисплей» (не применять наценку дисплея к скотчу)
  assert.match(source, /скотч/);
});
