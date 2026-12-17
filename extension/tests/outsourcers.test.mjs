// Регрессионные тесты источника списка аутсорсеров.
// 1) content/crmfix.js должен брать текущий СЦ из собственного запроса CRM,
//    а не из первого попавшегося ключа localStorage.
// 2) background.js должен повторять запрос страницы /outsourcers и не отдавать
//    список без OrganizationId.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import {
  getOrganizationId,
  getActiveEmployeeId,
  getServiceCenterPhone
} from "../background/orders.js";

const ROOT = new URL("../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, ROOT), "utf8");

const SC_REQUEST = "aaaaaaaa-1111-2222-3333-444444444444";
const SC_STORAGE = "bbbbbbbb-1111-2222-3333-444444444444";

function loadContext({ resources, storageKeys }) {
  const source = read("content/crmfix.js");
  let listener = null;
  const store = {};
  for (const k of storageKeys) store[k] = "1";
  store.access_token = "test-token";
  Object.defineProperty(store, "getItem", {
    enumerable: false,
    value: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null)
  });

  const sandbox = {
    window: {},
    document: {
      head: { appendChild() {} },
      createElement() { return {}; }
    },
    localStorage: store,
    performance: { getEntriesByType() { return resources.map((name) => ({ name })); } },
    location: { href: "https://crmfix.ru/orders", host: "crmfix.ru" },
    chrome: {
      runtime: {
        getURL() { return "chrome-extension://test/content/panel.js"; },
        onMessage: { addListener(fn) { listener = fn; } }
      },
      storage: { local: { set() {} } }
    },
    setInterval() {},
    Date,
    Object,
    RegExp,
    String,
    Boolean
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  assert.equal(typeof listener, "function", "CRMFIX_GET_CONTEXT listener not registered");
  let ctx = null;
  listener({ type: "CRMFIX_GET_CONTEXT" }, {}, (r) => { ctx = r; });
  return ctx;
}

test("текущий СЦ берётся из запроса CRM, а не из localStorage", () => {
  const ctx = loadContext({
    resources: [
      `https://api.base.pedant.ru/odata/servicecenters/${SC_REQUEST}?$expand=City`,
      "https://api.base.pedant.ru/odata/orders?$top=1"
    ],
    storageKeys: [
      `ORDERS_CONTROL_LAST_OPENING_DAY_${SC_STORAGE}`,
      `PHOTOMONITORING_${SC_STORAGE}`
    ]
  });
  assert.equal(ctx.ok, true);
  assert.equal(ctx.serviceCenterId, SC_REQUEST);
});

test("полный запрос текущего СЦ имеет приоритет над селекторными", () => {
  const ctx = loadContext({
    resources: [
      `https://api.base.pedant.ru/odata/servicecenters/${SC_REQUEST}?$expand=City($select=Id),Organization($expand=TrustedUsers),ServiceCenterKey`,
      // запрос другого СЦ из селектора пришёл позже, но без Organization
      `https://api.base.pedant.ru/odata/servicecenters/${SC_STORAGE}?$select=Id,Name`
    ],
    storageKeys: []
  });
  assert.equal(ctx.serviceCenterId, SC_REQUEST);
});

test("без полного запроса берётся последний одиночный", () => {
  const ctx = loadContext({
    resources: [
      `https://api.base.pedant.ru/odata/servicecenters/${SC_STORAGE}?$select=Id`,
      `https://api.base.pedant.ru/odata/servicecenters/${SC_REQUEST}?$select=Id`
    ],
    storageKeys: []
  });
  assert.equal(ctx.serviceCenterId, SC_REQUEST);
});

test("без запроса CRM используется ключ localStorage", () => {
  const ctx = loadContext({
    resources: ["https://api.base.pedant.ru/odata/orders?$top=1"],
    storageKeys: [`ORDERS_CONTROL_LAST_OPENING_DAY_${SC_STORAGE}`]
  });
  assert.equal(ctx.serviceCenterId, SC_STORAGE);
});

test("не-GUID ключи игнорируются", () => {
  const ctx = loadContext({
    resources: [],
    storageKeys: ["ORDERS_CONTROL_LAST_OPENING_DAY_42", "PHOTOMONITORING_TEMP_NEWS_VIEWED"]
  });
  assert.equal(ctx.serviceCenterId, null);
});

const bg = read("background/messages.js");
const handler = (() => {
  const start = bg.indexOf('case "CRM_OUTSOURCERS"');
  const end = bg.indexOf('case "TRANSFER_SC_OPTION"', start);
  assert.ok(start > 0 && end > start, "CRM_OUTSOURCERS handler not found");
  return bg.slice(start, end);
})();

test("запрос аутсорсеров повторяет страницу /outsourcers", () => {
  assert.match(handler, /odata\/outsourcers/);
  assert.match(handler, /Deleted eq false and OrganizationId eq \$\{organizationId\}/);
  assert.match(handler, /source: "\/outsourcers"/);
  assert.doesNotMatch(handler, /filterParts/);
});

test("без OrganizationId список не возвращается", () => {
  assert.match(handler, /if \(!organizationId\)/);
  assert.match(handler, /ok: false/);
});

test("результат фильтруется по организации и дедуплицируется", () => {
  assert.match(handler, /s\.Deleted === true/);
  assert.match(handler, /s\.OrganizationId/);
  assert.match(handler, /seen\.has\(s\.Id\)/);
  assert.match(handler, /localeCompare/);
});

test("модалка аутсорсера не открывается дважды и закрывается целиком", () => {
  const orders = read("content/orders.js");
  // Пока идут await, второй запрос не создаёт вторую модалку.
  assert.match(orders, /let outsourcerOpening = false/);
  assert.match(orders, /outsourcerModalEl \|\| outsourcerOpening\) return/);
  // Закрытие убирает все копии, включая оставшиеся от прошлых гонок.
  assert.match(orders, /querySelectorAll\("\.crmfix-outsourcer-modal"\)/);
  // Устаревший ответ после закрытия не вставляет модалку заново.
  assert.match(orders, /generation !== outsourcerGeneration/);
});
