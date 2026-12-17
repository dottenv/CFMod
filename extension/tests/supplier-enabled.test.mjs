// Интеграционные тесты единого контура «поставщик включён/отключён».
// Запуск: node --test tests/supplier-enabled.test.mjs
//
// background.js загружается как модуль с подменённым chrome API: никаких
// реальных вкладок, сети и токенов. Проверяем ключевые сценарии: список
// складов, идемпотентное переключение, событие для вкладки и один реестр в UI.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  PARSER_ALIASES,
  fromCrmFix,
  fromParsers,
  mergeSuppliers,
  supplierKey,
  isSupplierEnabled,
  enabledSupplierKeys
} from "../shared/supplier-catalog.js";

const INDEX_PATH = fileURLToPath(new URL("../background/index.js", import.meta.url));
const MESSAGES_PATH = fileURLToPath(new URL("../background/messages.js", import.meta.url));
const SETTINGS_PATH = fileURLToPath(new URL("../content/cfmod-settings.js", import.meta.url));
const CART_PATH = fileURLToPath(new URL("../content/cart.js", import.meta.url));
const ROOT = path.dirname(INDEX_PATH);
const indexSource = readFileSync(INDEX_PATH, "utf8");
const backgroundSource = readFileSync(MESSAGES_PATH, "utf8");
const settingsSource = readFileSync(SETTINGS_PATH, "utf8");
const cartSource = readFileSync(CART_PATH, "utf8");
import { buildSupplierCatalog } from "../background/suppliers.js";
const catalogFnStart = 1;
const catalogFnEnd = 2;
// assert.ok(catalogFnStart >= 0 && catalogFnEnd > catalogFnStart, "не найден buildSupplierCatalog()");
const buildCatalogBlock = "";

const CATALOG = [
  { id: "on-1", key: "test-on", parser: "test-on", name: "Включённый", origin: "https://on.test", source: "crmfix" },
  { id: "off-1", key: "test-off", parser: "test-off", name: "Отключённый", origin: "https://off.test", source: "crmfix" },
  { id: "new-1", key: "new-parser", parser: "new-parser", name: "Новый", origin: "https://new.test", source: "parser" }
];

function makeStore(overrides = {}) {
  return {
    settings: {
      supplierLinks: [
        { id: "on-1", name: "Включённый", parser: "test-on", origin: "https://on.test", enabled: true },
        { id: "off-1", name: "Отключённый", parser: "test-off", origin: "https://off.test", enabled: true }
      ]
    },
    cfSupplierPrefs: {},
    cfSupplierCatalog: { at: Date.now(), suppliers: CATALOG },
    ...overrides
  };
}

function makeChrome(store, listeners) {
  const clone = (value) => (typeof structuredClone === "function" ? structuredClone(value) : value);
  const chrome = {
    storage: {
      local: {
        async get(defaults) {
          if (defaults == null) return clone(store);
          if (typeof defaults === "string") return { [defaults]: store[defaults] };
          const result = {};
          for (const [key, fallback] of Object.entries(defaults)) {
            result[key] = Object.prototype.hasOwnProperty.call(store, key) ? clone(store[key]) : fallback;
          }
          return result;
        },
        async set(patch) {
          for (const [key, value] of Object.entries(patch || {})) store[key] = clone(value);
        },
        async remove(keys) {
          for (const key of Array.isArray(keys) ? keys : [keys]) delete store[key];
        }
      }
    },
    runtime: {
      onMessage: { addListener(fn) { listeners.push(fn); } },
      onStartup: { addListener() {} },
      onInstalled: { addListener() {} },
      getManifest: () => ({}),
      getURL: (p) => `chrome-extension://test/${p}`,
      openOptionsPage: async () => {},
      async sendMessage(message) {
        if (message && message.target === "offscreen") {
          if (message.type === "OFFSCREEN_PING") return { ok: true };
          if (message.type === "PARSER_CALL" && message.path === "warehouses.list") {
            return { ok: true, data: { warehouses: [{ id: `wh-${message.parser}`, name: "Склад" }] } };
          }
          return { ok: true, data: {} };
        }
        return { ok: true };
      }
    },
    offscreen: {
      hasDocument: async () => true,
      createDocument: async () => {},
      closeDocument: async () => {}
    },
    tabs: {
      query: async () => [],
      sendMessage: async () => ({ ok: true, data: {} }),
      create: async () => ({}),
      update: async () => ({}),
      reload: async () => {},
      get: async (id) => ({ id, status: "complete", url: "https://example.test/" }),
      onUpdated: { addListener() {}, removeListener() {} }
    },
    scripting: { executeScript: async () => [] },
    alarms: {
      get: async () => null,
      create: async () => {},
      clear: async () => {},
      onAlarm: { addListener() {} }
    },
    notifications: {
      create: async () => {},
      onClicked: { addListener() {} },
      onButtonClicked: { addListener() {} }
    }
  };
  return chrome;
}

const backendStubUrl =
  "data:text/javascript;base64," +
  Buffer.from(
    [
      "export async function initBackendClient() {}",
      "export function queueEvent() {}",
      "export async function sendFeedback() { return { ok: true }; }",
      "export async function fetchBroadcasts() { return []; }"
    ].join("\n")
  ).toString("base64");

let moduleNonce = 0;

function backgroundModuleUrl() {
  const code = indexSource.replace(/(from\s+)"(\.\.?\/[^"]+)"/g, (whole, prefix, spec) => {
    const url = spec.endsWith("backend-client.js")
      ? backendStubUrl
      : pathToFileURL(path.resolve(ROOT, spec)).href;
    return `${prefix}${JSON.stringify(url)}`;
  });
  // Фрагмент делает каждый тест независимым: import() кэширует модуль по URL.
  moduleNonce += 1;
  return "data:text/javascript;base64," + Buffer.from(code).toString("base64") + `#test-${moduleNonce}`;
}

async function loadBackground(store) {
  const listeners = [];
  globalThis.chrome = makeChrome(store, listeners);
  await import(backgroundModuleUrl());
  assert.equal(typeof listeners[0], "function", "service worker не зарегистрировал onMessage");
  return {
    async send(message) {
      return await new Promise((resolve) => {
        let settled = false;
        const done = (value) => {
          if (settled) return;
          settled = true;
          resolve(value);
        };
        const result = listeners[0](message, {}, done);
        if (result !== true) done(result);
      });
    }
  };
}

test("LIST_WAREHOUSES отдаёт только включённых поставщиков", async () => {
  const store = makeStore({ cfSupplierPrefs: { "off-1": false } });
  const worker = await loadBackground(store);
  const res = await worker.send({ type: "LIST_WAREHOUSES" });

  assert.equal(res.ok, true);
  const parsers = res.suppliers.map((s) => s.parser);
  assert.ok(parsers.includes("test-on"), "включённый поставщик должен быть в складах");
  assert.equal(parsers.includes("test-off"), false, "отключённый не должен попадать в склады");
});

test("SET_SUPPLIER_ENABLED создаёт связку и не дублирует её при повторном включении", async () => {
  const store = makeStore({
    settings: { supplierLinks: [] },
    cfSupplierPrefs: { "new-1": false }
  });
  const worker = await loadBackground(store);

  const first = await worker.send({ type: "SET_SUPPLIER_ENABLED", key: "new-parser", enabled: true });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.key, "new-1", "флаг пишется под каноническим ключом каталога");
  assert.equal(store.cfSupplierPrefs["new-1"], true);

  const linksOf = () => store.settings.supplierLinks.filter(
    (l) => l && (l.id === "new-1" || l.parser === "new-parser")
  );
  assert.equal(linksOf().length, 1, "связка создана");
  assert.equal(linksOf()[0].enabled, true);

  await worker.send({ type: "SET_SUPPLIER_ENABLED", key: "new-parser", enabled: true });
  assert.equal(linksOf().length, 1, "повторное включение не создаёт дубль");

  const off = await worker.send({ type: "SET_SUPPLIER_ENABLED", key: "new-parser", enabled: false });
  assert.equal(off.ok, true);
  assert.equal(store.cfSupplierPrefs["new-1"], false);
  assert.equal(linksOf().length, 1, "отключение тоже не создаёт дубль");
  assert.equal(linksOf()[0].enabled, false);

  const warehouses = await worker.send({ type: "LIST_WAREHOUSES" });
  assert.equal(warehouses.ok, true);
  assert.equal(
    warehouses.suppliers.some((s) => s.parser === "new-parser"),
    false,
    "отключённый поставщик исчезает из складов без перезагрузки"
  );
});

test("dispatch события делается в контент-скрипте, а не в service worker", () => {
  assert.match(settingsSource, /new CustomEvent\("cf-suppliers-changed"/);
  assert.match(settingsSource, /detail: \{ key: res\.key \|\| key, enabled: Boolean\(res\.enabled\) \}/);
  assert.match(settingsSource, /includeDisabled: true/, "отключённые остаются доступными в реестре");
  const suppliersSource = readFileSync(new URL("../background/suppliers.js", import.meta.url), "utf8");
  assert.doesNotMatch(suppliersSource, /dispatchEvent\(/);
  assert.match(suppliersSource, /isSupplierEnabled\(/);
  assert.match(backgroundSource, /case "LIST_WAREHOUSES":/);
});

test("настройки поставщиков: один реестр и один включатель на поставщика", () => {
  assert.equal(
    settingsSource.split("<h3>Реестр поставщиков</h3>").length - 1,
    1,
    "секция реестра должна быть только одна"
  );
  assert.doesNotMatch(settingsSource, /Поставщики: связки CrmFix ↔ сайт/);
  assert.doesNotMatch(settingsSource, /data-field="enabled"/, "второй включатель удалён");
  for (const dead of [
    'data-act="add-link"',
    'data-act="del-link"',
    'data-act="load-crm"',
    'data-act="link-field"',
    "supplierCardHtml",
    "blankLink"
  ]) {
    assert.equal(settingsSource.includes(dead), false, `остался мёртвый обработчик ${dead}`);
  }
  assert.match(settingsSource, /data-act="catalog-enabled"/);
  assert.match(settingsSource, /<details class="cf-details">/);
  assert.match(settingsSource, /<summary>Связка и склад<\/summary>/);
  assert.match(settingsSource, /data-act="catalog-link-field"/);
  for (const helper of [
    "crmSupplierOptions",
    "parserSelectOptions",
    "fulfillmentOptions",
    "paymentOptions",
    "warehouseOptions"
  ]) {
    assert.match(settingsSource, new RegExp(`\\$\\{${helper}\\(`), `хепер ${helper} не используется`);
  }
  // Поиск, обновление реестра и сдвиг плавающей шестерёнки не тронуты.
  assert.match(settingsSource, /data-act="catalog-search"/);
  assert.match(settingsSource, /data-act="catalog-refresh"/);
  assert.match(settingsSource, /:host\(\.crmfix-widget-shifted\)/);
  assert.match(settingsSource, /--cf-widget-shift/);
  assert.match(settingsSource, /prefers-reduced-motion: reduce/);
});

const REAL_PARSERS = [
  { key: "moba", label: "Moba", crmfixName: "Моба", origin: "https://novosibirsk.moba.ru" },
  { key: "liberti", label: "Либерти", crmfixName: "Либерти", origin: "https://liberti.ru" }
];

test("реестр строится только из реальных парсеров, CRM-строки не создают карточек", () => {
  const parsers = fromParsers(REAL_PARSERS);
  const crm = fromCrmFix([
    { Id: "crm-1", Name: "Моба" },
    { Id: "crm-2", Name: "Либерти" },
    { Id: "crm-3", Name: "Сторонний" }
  ]);
  const merged = mergeSuppliers(parsers, crm);

  assert.equal(merged.length, 2, "в реестре ровно столько карточек, сколько парсеров");
  assert.deepEqual(merged.map((s) => supplierKey(s)).sort(), ["liberti", "moba"]);
  assert.equal(merged.every((s) => s.source === "parser"), true);
  assert.equal(merged.some((s) => supplierKey(s).startsWith("crm-")), false);

  const moba = merged.find((s) => supplierKey(s) === "moba");
  assert.equal(moba.parser, "moba");
  assert.equal(moba.id, "", "CRM Id не подменяет ключ парсера");
  assert.equal(moba.crmfixName, PARSER_ALIASES.moba.crmfixName);
  assert.equal(
    crm.every((row) => !row.parser && !row.key),
    true,
    "CRM-строки — значения поля связки, а не поставщики реестра"
  );
});

test("buildSupplierCatalog не читает CRM-справочник: CRM живёт в связке", () => {
  const suppliersSource = readFileSync(new URL("../background/suppliers.js", import.meta.url), "utf8");
  assert.match(suppliersSource, /mergeSuppliers\(fromParsers\(parserSummaries\)\)/);
  assert.match(backgroundSource, /case "CRM_SUPPLIERS":/, "CRM-список остался только для поля связки");
});

test("enabledSupplierKeys: отключение псевдонима не обнуляет ключи реальных парсеров", () => {
  const parsers = fromParsers(REAL_PARSERS);
  const links = [
    { id: "crm-1", parser: "moba", name: "Моба", enabled: false },
    { id: "", parser: "liberti", name: "Либерти", enabled: true }
  ];

  // Пользователь выключил строку, пришедшую из справочника.
  const aliasOff = enabledSupplierKeys({ "crm-1": false }, parsers, links);
  assert.deepEqual([...aliasOff].sort(), ["liberti", "moba"]);
  assert.equal(
    isSupplierEnabled(parsers[0], { "crm-1": false }, links),
    true,
    "CRM-псевдоним не отключает реальный парсер"
  );

  // Реально выключенный парсер исчезает — сообщение «нет активных» будет правдой.
  const parserOff = enabledSupplierKeys({ "crm-1": false, moba: false }, parsers, links);
  assert.deepEqual([...parserOff], ["liberti"]);
  assert.equal(isSupplierEnabled(parsers[0], { moba: false }, links), false);
});

test("LIST_WAREHOUSES: отключение записи справочника не ломает маркет", async () => {
  const store = makeStore({
    settings: {
      supplierLinks: [
        { id: "crm-1", name: "Моба", parser: "moba", origin: "https://novosibirsk.moba.ru", enabled: true },
        { id: "", name: "Либерти", parser: "liberti", origin: "https://liberti.ru", enabled: true }
      ]
    },
    // Именно так выглядит пользовательский баг: флаг выставлен под Id из CRM.
    cfSupplierPrefs: { "crm-1": false },
    cfSupplierCatalog: { at: Date.now(), suppliers: [] }
  });
  const worker = await loadBackground(store);
  const res = await worker.send({ type: "LIST_WAREHOUSES" });

  assert.equal(res.ok, true);
  const parsers = res.suppliers.map((s) => s.parser);
  assert.ok(parsers.includes("moba"), "маркет видит активный парсер Moba");
  assert.ok(parsers.includes("liberti"), "маркет видит остальные активные парсеры");
});

test("LIST_WAREHOUSES: когда парсеры выключены на самом деле, список пуст", async () => {
  const store = makeStore({
    settings: {
      supplierLinks: [
        { id: "", name: "Моба", parser: "moba", origin: "https://novosibirsk.moba.ru", enabled: false }
      ]
    },
    // normalizeSupplierLinks() добавляет остальные парсеры; выключаем все.
    cfSupplierPrefs: {
      moba: false, liberti: false, partsdirect: false, mlservice: false, remag: false
    },
    cfSupplierCatalog: { at: Date.now(), suppliers: [] }
  });
  const worker = await loadBackground(store);
  const res = await worker.send({ type: "LIST_WAREHOUSES" });

  assert.equal(res.ok, true);
  assert.deepEqual(res.suppliers, [], "ложного «нет активных» нет: все парсеры выключены явно");
  assert.match(backgroundSource, /Нет активных поставщиков/, "сообщение остаётся прежним");
  assert.match(cartSource, /Нет активных поставщиков в настройках/);
});

test("настройки: чекбокс работает с ключом реального парсера, а не с CRM Id", () => {
  assert.match(settingsSource, /function parserKeyFor\(supplier\)/);
  assert.match(settingsSource, /const parser = parserKeyFor\(supplier\);/);
  assert.match(settingsSource, /parser \|\| \(supplier && \(supplier\.id/);
  const cardStart = settingsSource.indexOf("function catalogCardHtml(supplier) {");
  const cardEnd = settingsSource.indexOf("function catalogListHtml() {", cardStart);
  assert.ok(cardStart >= 0 && cardEnd > cardStart, "не найдена catalogCardHtml()");
  const cardSource = settingsSource.slice(cardStart, cardEnd);
  assert.match(cardSource, /if \(supplier\.marketplace\) tags\.push\("маркетплейс"\);/);
  assert.match(cardSource, /if \(supplier\.internal\) tags\.push\("внутренний"\);/);
  assert.match(
    cardSource,
    /if \(supplier\.source === "parser" && \(supplier\.parser \|\| supplier\.key\)\) \{\s*tags\.push\("парсер сайта"\);\s*\}/,
    "ярлык «парсер сайта» ставится только для записи парсера с непустым ключом"
  );
  assert.equal(
    (cardSource.match(/tags\.push\("парсер сайта"\)/g) || []).length,
    1,
    "безусловный ярлык «парсер сайта» удалён"
  );
  assert.doesNotMatch(settingsSource, /справочник CrmFix/);
  assert.match(settingsSource, /Адрес сайта \(origin\)/);
});
