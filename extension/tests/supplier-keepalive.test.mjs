// Статические проверки удержания сессий поставщиков вкладками.
// Запуск: node --test tests/supplier-keepalive.test.mjs
//
// Автологин убран: вместо программного входа background держит вкладки
// поставщиков открытыми, закрывает дубли, группирует их свёрнутой группой и
// периодически перезагружает неактивные (shared/supplier-tabs.js +
// keepSupplierTabsAlive в background/suppliers.js).
// Тест читает исходники как текст, поэтому не требует chrome API.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const background = [
  readFileSync(new URL("../background/index.js", import.meta.url), "utf8"),
  readFileSync(new URL("../background/messages.js", import.meta.url), "utf8")
].join("\n");
const supplierTabs = readFileSync(new URL("../shared/supplier-tabs.js", import.meta.url), "utf8");

test("background держит сессии вкладками: будильник, планировщик, ручной запуск", () => {
  for (const needle of [
    "KEEPALIVE_ALARM",
    "keepSupplierTabsAlive",
    "syncKeepAliveAlarm",
    'case "SUPPLIER_TABS_KEEPALIVE":',
    "purgeLegacyCredentials"
  ]) {
    assert.ok(background.includes(needle), `background.js не содержит ${needle}`);
  }
});

test("вкладки поставщиков открываются в фоне, дедуплицируются и группируются", () => {
  const suppliers = readFileSync(new URL("../background/suppliers.js", import.meta.url), "utf8");
  const runnerFile = readFileSync(new URL("../shared/supplier-keepalive.js", import.meta.url), "utf8");
  assert.ok(
    /tabs\.create\(/.test(runnerFile) && runnerFile.includes("active: false"),
    "нет открытия вкладки в фоне"
  );
  assert.ok(runnerFile.includes("tabs.remove"), "дубли вкладок не закрываются");
  assert.ok(runnerFile.includes("tabs.update(id, { pinned: false })"), "вкладка не снимается с закрепления");
  assert.ok(runnerFile.includes("tabs.group("), "вкладки не группируются");
  assert.ok(runnerFile.includes("collapsed: true"), "группа вкладок не сворачивается");
  assert.ok(runnerFile.includes("tabs.reload"), "нет перезагрузки вкладки");
  // Background передаёт chrome API исполнителю, а не трогает вкладки сам.
  assert.ok(suppliers.includes("createKeepAliveRunner"), "background не создаёт исполнителя цикла");
});

test("группа переиспользуется, а цикл не запускается дважды", () => {
  const suppliers = readFileSync(new URL("../background/suppliers.js", import.meta.url), "utf8");
  const runnerFile = readFileSync(new URL("../shared/supplier-keepalive.js", import.meta.url), "utf8");
  // `tabs.group` без groupId всегда создаёт НОВУЮ группу — источник
  // дублирующихся групп. Группа большинства берётся из groupPlan.
  assert.ok(runnerFile.includes("groupPlan(entries)"), "исполнитель не использует groupPlan");
  assert.ok(
    /tabs\.group\(\{\s*tabIds,\s*groupId: reuse\s*\}\)/.test(runnerFile),
    "не переиспользуется существующая группа"
  );
  // Новые вкладки открываются в окне существующей группы, а дубли групп
  // склеиваются — иначе появляется вторая группа с одной вкладкой.
  assert.ok(runnerFile.includes("mergeSupplierGroups"), "дубли групп не склеиваются");
  assert.ok(runnerFile.includes("preferredWindowId"), "вкладка открывается не в окне группы");
  assert.ok(
    /createProperties: \{ windowId \}/.test(runnerFile),
    "создание группы осталось только для случая, когда её ещё нет"
  );
  // Один проход за раз: будильник, настройки и старт воркера могут совпасть.
  assert.ok(/let running = null;/.test(runnerFile), "нет защиты от параллельных проходов");
  assert.ok(runnerFile.includes("if (!running)"), "второй вызов запускает второй проход");
  assert.ok(suppliers.includes("runKeepSupplierTabsAlive"), "нет единственного исполнителя прохода");
  // Предохранитель от бесконечного открытия и уборка осиротевших вкладок.
  assert.ok(runnerFile.includes("guarded"), "нет предохранителя от повторного открытия");
  assert.ok(runnerFile.includes("orphanTabIds"), "нет уборки осиротевших вкладок");
});

test("чистая логика планирования живёт в shared/supplier-tabs.js", () => {
  for (const needle of [
    "normalizeKeepAlive",
    "supplierTargets",
    "planTabActions",
    "groupPlan",
    "tabsForOrigin",
    "originOf",
    "siteKey"
  ]) {
    assert.ok(supplierTabs.includes(needle), `supplier-tabs.js не содержит ${needle}`);
  }
});

test("машинерия автологина полностью удалена", () => {
  for (const needle of [
    "reloginSupplier",
    "loginAttempts",
    "credentialSignature",
    "performRelogin"
  ]) {
    assert.equal(background.includes(needle), false, `background.js всё ещё содержит ${needle}`);
    assert.equal(supplierTabs.includes(needle), false, `supplier-tabs.js всё ещё содержит ${needle}`);
  }
});

test("background не открывает окна расширения, а шлёт сообщения во вкладки CrmFix", () => {
  const suppliers = readFileSync(new URL("../background/suppliers.js", import.meta.url), "utf8");
  const settings = readFileSync(new URL("../background/settings.js", import.meta.url), "utf8");
  // popup/** удалён: отдельных окон больше нет, весь UI живёт внутри CRM.
  for (const needle of [
    "popup/",
    "openUnknownPopup",
    "unknownPopupWindowId",
    "chrome.windows.create"
  ]) {
    assert.equal(suppliers.includes(needle), false, `suppliers.js содержит ${needle}`);
    assert.equal(settings.includes(needle), false, `settings.js содержит ${needle}`);
  }
  assert.ok(settings.includes("async function notifyCrmfix("), "нет хелпера notifyCrmfix в settings.js");
  // Сигналы и кейсы могли остаться в background.js или уйти в другие модули —
  // проверяем их наличие в монолите или модулях.
  const check = (needle, msg) => assert.ok(background.includes(needle) || suppliers.includes(needle) || settings.includes(needle), msg);
  check('type: "CFMOD_OPEN_UNKNOWN"', "нет сигнала CFMOD_OPEN_UNKNOWN");
  check('type: "CFMOD_RECONCILE_READY"', "нет сигнала CFMOD_RECONCILE_READY");
  check('case "OPEN_UNKNOWN_POPUP":', "нет кейса OPEN_UNKNOWN_POPUP");
});
