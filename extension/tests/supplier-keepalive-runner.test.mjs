// Поведенческий тест исполнителя цикла удержания вкладок поставщиков.
// Запуск: node --test tests/supplier-keepalive-runner.test.mjs
//
// Chrome API подменён объектом-макетом: вкладки, группы и хранилище живут
// в памяти, поэтому проверяется именно поведение — сколько вкладок и групп
// появляется после параллельных и повторных проходов.

import test from "node:test";
import assert from "node:assert/strict";
import { createKeepAliveRunner, KEEPALIVE_ATTEMPTS_KEY } from "../shared/supplier-keepalive.js";

function target(origin, label = origin) {
  return { parser: "test", label, origin };
}

/**
 * Макет браузера: tabs/tabGroups/storage как в Chrome, но без Chrome.
 * `redirects` имитирует сайт, который уводит вкладку на чужой домен.
 */
function makeBrowser() {
  let nextTabId = 1;
  let nextGroupId = 100;
  const tabs = new Map();
  const groups = new Map();
  const redirects = new Map();
  const calls = { create: 0, group: 0, remove: 0, reload: 0 };
  const browser = { clock: 1_000_000 };

  const api = {
    tabs: {
      async query(queryInfo = {}) {
        return [...tabs.values()]
          .filter((tab) => queryInfo.windowId == null || tab.windowId === queryInfo.windowId)
          .map((tab) => ({ ...tab }));
      },
      async create({ url, active = false, windowId = 1 }) {
        calls.create += 1;
        const id = nextTabId++;
        const tab = {
          id,
          url: redirects.get(url) || url,
          windowId,
          groupId: -1,
          active,
          pinned: false,
          status: "complete"
        };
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
        // Chrome удаляет группу, из которой ушли все вкладки.
        for (const group of [...groups.values()]) {
          if (![...tabs.values()].some((tab) => tab.groupId === group.id)) groups.delete(group.id);
        }
        return targetId;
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
    storage: {
      data: {},
      async get(defaults = {}) {
        return { ...defaults, ...this.data };
      },
      async set(value) {
        Object.assign(this.data, value);
      }
    }
  };

  return {
    api,
    calls,
    redirects,
    now: () => browser.clock,
    advance(minutes) {
      browser.clock += minutes * 60_000;
    },
    list: () => [...tabs.values()].map((tab) => ({ ...tab })),
    tabCount: () => tabs.size,
    groupList: () => [...groups.values()].map((group) => ({ ...group })),
    groupCount: () => groups.size,
    closeSite(origin) {
      for (const [id, tab] of tabs) {
        if (tab.url === origin) tabs.delete(id);
      }
    },
    findSite(origin) {
      return [...tabs.values()].find((tab) => tab.url === origin) || null;
    }
  };
}

function makeRunner(browser, options = {}) {
  return createKeepAliveRunner({
    tabs: browser.api.tabs,
    tabGroups: browser.api.tabGroups,
    storage: browser.api.storage,
    now: browser.now,
    ...options
  });
}

test("два параллельных вызова и повторный цикл не создают вторую вкладку и вторую группу", async () => {
  const browser = makeBrowser();
  const runner = makeRunner(browser);
  const targets = [target("https://alpha.test"), target("https://beta.test")];

  const [first, second] = await Promise.all([runner.run({ targets }), runner.run({ targets })]);
  assert.deepEqual(first, second, "параллельный вызов должен получить тот же проход");

  assert.equal(browser.calls.create, 2, "на два сайта ровно две вкладки");
  assert.equal(browser.tabCount(), 2);
  assert.equal(browser.calls.group, 1, "группа создаётся один раз");
  assert.equal(browser.groupCount(), 1);
  assert.ok(browser.groupList().every((group) => group.title === "Поставщики"));
  assert.ok(browser.groupList().every((group) => group.collapsed === true));

  const third = await runner.run({ targets });
  assert.equal(third.opened, 0, "повторный цикл ничего не открывает");
  assert.equal(browser.calls.create, 2);
  assert.equal(browser.tabCount(), 2);
  assert.equal(browser.groupCount(), 1, "вторая группа не появляется");
});

test("дубль вкладки закрывается, а группа остаётся одна", async () => {
  const browser = makeBrowser();
  const runner = makeRunner(browser);
  const targets = [target("https://alpha.test")];
  await runner.run({ targets });

  // Пользователь открыл ещё одну вкладку того же сайта вручную.
  await browser.api.tabs.create({ url: "https://www.alpha.test/" });
  assert.equal(browser.tabCount(), 2);

  const result = await runner.run({ targets });
  assert.equal(result.closed, 1, "лишний дубль закрыт");
  assert.equal(browser.tabCount(), 1);
  assert.equal(browser.groupCount(), 1);
});

test("предохранитель: закрытую вкладку не открывают сразу, только после окна ожидания", async () => {
  const browser = makeBrowser();
  const runner = makeRunner(browser);
  const targets = [target("https://alpha.test"), target("https://beta.test")];
  await runner.run({ targets });
  assert.equal(browser.calls.create, 2);

  browser.closeSite("https://beta.test");
  const guarded = await runner.run({ targets });
  assert.equal(browser.calls.create, 2, "недавно открытую вкладку повторно не открываем");
  assert.equal(guarded.opened, 0);
  assert.equal(guarded.guarded, 1);

  // Ещё один цикл внутри окна — тоже без новой вкладки.
  await runner.run({ targets });
  assert.equal(browser.calls.create, 2);

  browser.advance(16);
  const reopened = await runner.run({ targets });
  assert.equal(reopened.opened, 1, "после окна ожидания одна попытка разрешена");
  assert.equal(browser.calls.create, 3);
  assert.equal(browser.tabCount(), 2);
  assert.equal(browser.groupCount(), 1);
});

test("редирект на чужой домен не превращается в бесконечное открытие вкладок", async () => {
  const browser = makeBrowser();
  const runner = makeRunner(browser);
  const targets = [target("https://redirect.test")];
  browser.redirects.set("https://redirect.test", "https://auth.provider.test/login");

  const first = await runner.run({ targets });
  assert.equal(first.opened, 1);
  assert.equal(browser.tabCount(), 1);
  assert.equal(browser.findSite("https://redirect.test"), null, "вкладка осталась на чужом домене");

  for (const _ of [1, 2, 3]) {
    const result = await runner.run({ targets });
    assert.equal(result.opened, 0, "внутри окна ожидания новые вкладки не открываются");
  }
  assert.equal(browser.calls.create, 1);
  // Чужая вкладка из группы поставщиков убирается как осиротевшая.
  assert.equal(browser.tabCount(), 0);

  browser.advance(16);
  await runner.run({ targets });
  assert.equal(browser.calls.create, 2, "за окно ожидания — максимум одна новая попытка");
  assert.equal(browser.tabCount(), 1);
});

test("осиротевшая вкладка отключённого поставщика закрывается", async () => {
  const browser = makeBrowser();
  const runner = makeRunner(browser);
  await runner.run({ targets: [target("https://alpha.test"), target("https://beta.test")] });
  assert.equal(browser.tabCount(), 2);

  const result = await runner.run({ targets: [target("https://alpha.test")] });
  assert.equal(browser.findSite("https://beta.test"), null, "вкладка отключённого поставщика закрыта");
  assert.equal(result.closed >= 1, true);
  assert.equal(browser.tabCount(), 1);
});

test("новая вкладка открывается в окне группы, а не в текущем окне", async () => {
  const browser = makeBrowser();
  const runner = makeRunner(browser);
  const targets = [target("https://alpha.test"), target("https://beta.test")];

  // Группа поставщиков живёт во втором окне, текущее (последнее активное) — первое.
  await browser.api.tabs.create({ url: "https://alpha.test", windowId: 2 });
  await browser.api.tabs.create({ url: "https://beta.test", windowId: 2 });
  const group = await browser.api.tabs.group({ tabIds: [1, 2], createProperties: { windowId: 2 } });
  await browser.api.tabGroups.update(group, { title: "Поставщики", collapsed: true });
  browser.closeSite("https://beta.test");

  const result = await runner.run({ targets });
  assert.equal(result.opened, 1);
  assert.equal(browser.groupCount(), 1, "вторая группа с одной вкладкой не создаётся");
  const beta = browser.findSite("https://beta.test");
  assert.ok(beta, "вкладка открыта");
  assert.equal(beta.windowId, 2, "вкладка открыта в окне группы");
  assert.equal(beta.groupId, browser.groupList()[0].id, "вкладка попала в группу поставщиков");
});

test("дубли групп в одном окне склеиваются в одну", async () => {
  const browser = makeBrowser();
  const runner = makeRunner(browser);
  const targets = [target("https://alpha.test"), target("https://beta.test")];

  const alpha = await browser.api.tabs.create({ url: "https://alpha.test", active: true });
  const beta = await browser.api.tabs.create({ url: "https://beta.test", active: false });
  const first = await browser.api.tabs.group({ tabIds: [alpha.id], createProperties: { windowId: 1 } });
  const second = await browser.api.tabs.group({ tabIds: [beta.id], createProperties: { windowId: 1 } });
  await browser.api.tabGroups.update(first, { title: "Поставщики", collapsed: true });
  await browser.api.tabGroups.update(second, { title: "Поставщики", collapsed: true });
  assert.equal(browser.groupCount(), 2);

  await runner.run({ targets });
  assert.equal(browser.groupCount(), 1, "осталась одна группа поставщиков");
  const groupId = browser.groupList()[0].id;
  assert.ok(browser.list().every((tab) => tab.groupId === groupId), "все вкладки в одной группе");
});

test("метка попытки сохраняется в хранилище и переживает новый исполнитель", async () => {
  const browser = makeBrowser();
  const targets = [target("https://alpha.test")];
  browser.redirects.set("https://alpha.test", "https://auth.provider.test/login");
  await makeRunner(browser).run({ targets });

  const stored = browser.api.storage.data[KEEPALIVE_ATTEMPTS_KEY];
  assert.equal(typeof stored?.["alpha.test"], "number", "метка попытки записана");

  // Новый исполнитель (воркер проснулся заново) уважает сохранённую метку.
  const restarted = makeRunner(browser);
  const result = await restarted.run({ targets });
  assert.equal(result.opened, 0);
  assert.equal(browser.calls.create, 1);
});
