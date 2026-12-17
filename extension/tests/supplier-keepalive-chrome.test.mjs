// Поведенческий тест keepSupplierTabsAlive с подменой Chrome API.
// Запуск: node --test tests/supplier-keepalive-chrome.test.mjs
//
// Загружается настоящий background/suppliers.js: настройки, каталог поставщиков
// и сам цикл. Вместо Chrome подставлен объект-макет, поэтому видно, сколько
// вкладок и групп появляется после двух параллельных вызовов и повторных
// проходов.

import test from "node:test";
import assert from "node:assert/strict";

const realNow = Date.now;
let clockOffset = 0;
Date.now = () => realNow() + clockOffset;

function makeChrome() {
  let nextTabId = 1;
  let nextGroupId = 100;
  const tabs = new Map();
  const groups = new Map();
  const redirects = new Map();
  const calls = { create: 0, remove: 0, group: 0, reload: 0 };
  const store = {
    settings: { supplierKeepAlive: true, supplierKeepAliveMinutes: 10 },
    // Сессия CrmFix: без неё удержание вкладок намеренно не запускается.
    crmfixAuth: { token: "test-token", serviceCenterId: "1" }
  };

  const chrome = {
    storage: {
      local: {
        async get(defaults = {}) {
          if (typeof defaults === "string") return { [defaults]: store[defaults] };
          return { ...defaults, ...store };
        },
        async set(value) {
          Object.assign(store, value);
        },
        async remove(key) {
          delete store[key];
        }
      },
      onChanged: { addListener() {} }
    },
    tabs: {
      async query(queryInfo = {}) {
        return [...tabs.values()]
          .filter((tab) => queryInfo.windowId == null || tab.windowId === queryInfo.windowId)
          .map((tab) => ({ ...tab }));
      },
      async create({ url, active = false, windowId = 1 }) {
        calls.create += 1;
        const id = nextTabId++;
        const tab = { id, url: redirects.get(url) || url, windowId, groupId: -1, active, pinned: false, status: "complete" };
        tabs.set(id, tab);
        return { ...tab };
      },
      async remove(id) {
        calls.remove += 1;
        tabs.delete(id);
      },
      async update(id, props) {
        const tab = tabs.get(id);
        if (!tab) throw new Error("no tab");
        Object.assign(tab, props);
        return { ...tab };
      },
      async reload() {
        calls.reload += 1;
      },
      async group({ tabIds, groupId, createProperties }) {
        let targetId = groupId == null ? null : groupId;
        if (targetId == null) {
          calls.group += 1;
          targetId = nextGroupId++;
          groups.set(targetId, { id: targetId, title: "", collapsed: false, color: "grey", windowId: createProperties?.windowId ?? 1 });
        }
        if (!groups.has(targetId)) throw new Error(`no group ${targetId}`);
        for (const tabId of tabIds) {
          const tab = tabs.get(tabId);
          if (tab) tab.groupId = targetId;
        }
        return targetId;
      },
      async sendMessage() {
        return {};
      }
    },
    tabGroups: {
      async query() {
        return [...groups.values()].map((group) => ({ ...group }));
      },
      async update(id, props) {
        const group = groups.get(id);
        if (!group) throw new Error("no group");
        Object.assign(group, props);
        return { ...group };
      }
    },
    alarms: {
      async get() {
        return null;
      },
      async create() {},
      async clear() {}
    },
    scripting: { async executeScript() {} }
  };

  return {
    chrome,
    calls,
    store,
    redirects,
    tabList: () => [...tabs.values()].map((tab) => ({ ...tab })),
    tabCount: () => tabs.size,
    groupList: () => [...groups.values()].map((group) => ({ ...group })),
    groupCount: () => groups.size,
    closeTab(id) {
      tabs.delete(id);
    }
  };
}

const browser = makeChrome();
globalThis.chrome = browser.chrome;

const { keepSupplierTabsAlive } = await import("../background/suppliers.js");
const { supplierParsers } = await import("../modules/suppliers/index.js");

const EXPECTED_TABS = new Set(supplierParsers().map((parser) => parser.origin)).size;

test.after(() => {
  Date.now = realNow;
});

test("два параллельных вызова keepSupplierTabsAlive создают по одной вкладке на сайт и одну группу", async () => {
  const [first, second] = await Promise.all([keepSupplierTabsAlive(), keepSupplierTabsAlive()]);

  assert.equal(first.ok, true, JSON.stringify(first));
  assert.deepEqual(first, second, "параллельный вызов не запускает второй проход");
  assert.equal(browser.tabCount(), EXPECTED_TABS, "ровно одна вкладка на поставщика");
  assert.equal(browser.calls.create, EXPECTED_TABS);
  assert.equal(browser.groupCount(), 1, "группа создана один раз");
  assert.equal(browser.calls.group, 1);
  assert.ok(browser.groupList().every((group) => group.title === "Поставщики"));
  assert.ok(browser.groupList().every((group) => group.collapsed === true));
  assert.ok(browser.tabList().every((tab) => tab.active === false), "вкладки не воруют фокус");
});

test("повторный цикл не плодит ни вкладки, ни группы", async () => {
  const before = { tabs: browser.tabCount(), groups: browser.groupCount(), created: browser.calls.create };
  for (let index = 0; index < 3; index += 1) {
    const result = await keepSupplierTabsAlive();
    assert.equal(result.opened, 0, "повторный цикл ничего не открывает");
    assert.equal(result.closed, 0);
  }
  assert.equal(browser.tabCount(), before.tabs);
  assert.equal(browser.groupCount(), before.groups, "вторая группа не появляется");
  assert.equal(browser.calls.create, before.created);
});

test("сайт, уводящий вкладку на чужой домен, не открывается каждый цикл", async () => {
  const [tab] = browser.tabList();
  assert.ok(tab, "есть вкладка поставщика");
  browser.closeTab(tab.id);
  browser.redirects.set(tab.url, "https://auth.provider.test/login");
  assert.equal(browser.tabCount(), EXPECTED_TABS - 1);

  // Одна попытка: вкладка снова открывается, но сразу уходит на чужой домен.
  const first = await keepSupplierTabsAlive();
  assert.equal(first.opened, 1);
  assert.equal(browser.groupCount(), 1, "вторая группа не создаётся");

  // Дальше предохранитель не даёт открывать её каждый цикл.
  for (let index = 0; index < 3; index += 1) {
    const guarded = await keepSupplierTabsAlive();
    assert.equal(guarded.opened, 0, "внутри окна ожидания новая вкладка не открывается");
  }
  assert.equal(browser.groupCount(), 1);

  // За окном предохранителя — максимум одна новая попытка, группа та же.
  clockOffset += 16 * 60_000;
  const reopened = await keepSupplierTabsAlive();
  assert.equal(reopened.opened, 1);
  assert.equal(browser.groupCount(), 1);
});
