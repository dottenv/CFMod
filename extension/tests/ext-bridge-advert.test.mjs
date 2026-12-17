// EXT-BRIDGE: серверная advert-ветка без fetch и без публичного домена в UI.
// Запуск: node --test tests/ext-bridge-advert.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const adverts = require("../shared/adverts/index.js");
const contentSource = read("../content/adverts.js");
const panelSource = read("../content/panel.js");
const backgroundSource = read("../background/broadcasts.js");

const broadcast = {
  id: 42,
  title: "Рассылка CFMod",
  message: "Новости модуля",
  url: "https://t.me/cfmodofficial",
  notification_type: "advert",
  qr: true,
  intervalDays: 3
};

test("advert: broadcast мапится в карточку, битые записи отвергаются", () => {
  const advert = adverts.normalizeRemoteAdvert(broadcast);
  assert.deepEqual(advert, {
    id: "42",
    title: "Рассылка CFMod",
    text: "Новости модуля",
    url: "https://t.me/cfmodofficial",
    notification_type: "advert",
    qr: true,
    intervalDays: 3
  });
  assert.equal(adverts.normalizeRemoteAdvert({ ...broadcast, notification_type: "ui" }), null);
  assert.equal(adverts.normalizeRemoteAdvert({ ...broadcast, id: 0 }), null);
  assert.equal(adverts.normalizeRemoteAdvert({ ...broadcast, message: "" }), null);
  assert.equal(adverts.normalizeRemoteAdvert({ ...broadcast, url: "" }), null);
  assert.equal(adverts.normalizeRemoteAdvert({ ...broadcast, intervalDays: 0 }).intervalDays, 2);
});

test("advert: отдельный state-space не ломает локальный реестр", () => {
  const local = adverts.normalizeState(null);
  const remote = adverts.normalizeRemoteState({ "42": { lastShownAt: 100, done: true }, telegramGroup: { done: true } });
  assert.deepEqual(Object.keys(remote), ["42"]);
  assert.equal(remote["42"].done, true);
  assert.deepEqual(local, { telegramGroup: { lastShownAt: 0, done: false } });
  assert.equal(adverts.ADVERTS.length, 1);

  const state = adverts.normalizeRemoteState({});
  const advert = adverts.normalizeRemoteAdvert(broadcast);
  assert.equal(adverts.shouldShowRemote(advert, state, 1_000), true);
  const shown = adverts.markShownRemote(state, advert, 1_000);
  assert.equal(adverts.shouldShowRemote(advert, shown, 1_000 + adverts.DAY_MS * 2), false);
  assert.equal(adverts.shouldShowRemote(advert, shown, 1_000 + adverts.DAY_MS * 3), true);
  assert.equal(adverts.markDoneRemote(shown, advert, 1_000)["42"].done, true);
});

test("advert: контент не делает сетевых запросов и использует липкую карточку", () => {
  assert.match(contentSource, /async showRemoteAdvert\(broadcast\)/);
  assert.match(contentSource, /__cfToast\.showCard/);
  assert.match(contentSource, /type: "info", sticky: true, close: false, topLayer: true/);
  assert.doesNotMatch(contentSource, /\bfetch\s*\(|https?:\/\/(?!t\.me\/cfmodofficial)/);
  assert.match(panelSource, /message\.type === 'SHOW_REMOTE_ADVERT'/);
  assert.match(panelSource, /showRemoteAdvert\(message\.broadcast\)/);
  assert.match(backgroundSource, /item\.notification_type === "advert"/);
  assert.match(backgroundSource, /type: "SHOW_REMOTE_ADVERT",\s*broadcast: item/);
});

function makeEl(tag) {
  const el = {
    tagName: String(tag || "div").toUpperCase(),
    className: "",
    textContent: "",
    attrs: {},
    children: [],
    isConnected: true,
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {} },
    appendChild(child) { this.children.push(child); return child; },
    append(...items) { this.children.push(...items); },
    addEventListener(name, fn) { (this.handlers[name] = this.handlers[name] || []).push(fn); },
    removeEventListener() {},
    setAttribute(name, value) { this.attrs[name] = value; },
    getAttribute(name) { return this.attrs[name] || ""; },
    hasAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name); },
    getClientRects() { return [{ width: 1, height: 1 }]; },
    querySelectorAll() { return []; },
    handlers: {}
  };
  return el;
}

function findByText(node, text) {
  if (String(node.textContent || "").trim() === text) return node;
  for (const child of node.children || []) {
    const found = findByText(child, text);
    if (found) return found;
  }
  return null;
}

function collectText(node) {
  const parts = [String(node.textContent || "")];
  for (const child of node.children || []) parts.push(collectText(child));
  return parts.join(" ");
}

async function fire(node, name) {
  for (const fn of node.handlers[name] || []) await fn({ target: node });
}

function createPage() {
  const store = { cfAdverts: {}, cfRemoteAdverts: {} };
  const shown = [];
  const root = makeEl("html");
  const documentStub = {
    documentElement: root,
    head: makeEl("head"),
    body: makeEl("body"),
    createElement: makeEl,
    getElementById: () => null,
    querySelectorAll: () => []
  };
  const toast = {
    showCard(node, options) {
      const handle = { node, options, dismissed: false, dismiss() { handle.dismissed = true; } };
      shown.push(handle);
      return handle;
    }
  };
  const sandbox = {
    window: {
      __cfCrmfixAuth: { loggedIn: true },
      __cfQrEncoder: { encode: () => [[0, 1]], toSvgDataUrl: () => "data:image/svg+xml;base64,AA==" },
      __cfToast: toast
    },
    document: documentStub,
    location: { pathname: "/orders" },
    localStorage: { getItem: () => "token" },
    chrome: {
      runtime: {},
      storage: {
        local: {
          get(defaults, cb) {
            const key = Object.keys(defaults)[0];
            cb({ [key]: key in store ? store[key] : defaults[key] });
          },
          set(data, cb) { Object.assign(store, data); if (cb) cb(); }
        }
      }
    },
    // Фейковые таймеры: content script запускает polling, тесту не нужны
    // реальные интервалы, которые держали бы процесс открытым.
    setTimeout: () => 0,
    clearTimeout: () => {}
  };
  const context = vm.createContext(sandbox);
  vm.runInContext(read("../shared/adverts/index.js"), context);
  vm.runInContext(contentSource, context);
  return { ui: sandbox.window.__cfAdvertsUI, window: sandbox.window, store, shown };
}

test("advert: entry point показывает карточку, дедуплицирует и хранит отдельный ключ", async () => {
  const page = createPage();
  assert.equal(await page.ui.showRemoteAdvert(broadcast), true);
  assert.equal(page.shown.length, 1);
  assert.equal(page.shown[0].options.topLayer, true);
  assert.equal(page.shown[0].options.sticky, true);
  assert.equal(page.shown[0].options.close, false);

  const cardText = collectText(page.shown[0].node);
  assert.match(cardText, /Новости модуля/);
  assert.match(cardText, /Рассылка CFMod/);
  assert.equal(page.store.cfRemoteAdverts["42"].lastShownAt > 0, true);
  assert.deepEqual(page.store.cfAdverts, {});

  // Повтор с тем же server id в тот же интервал не показывает карточку.
  assert.equal(await page.ui.showRemoteAdvert(broadcast), false);
  assert.equal(page.shown.length, 1);

  const done = findByText(page.shown[0].node, "Подписан");
  assert.ok(done);
  await fire(done, "click");
  assert.equal(page.store.cfRemoteAdverts["42"].done, true);
  assert.equal(await page.ui.showRemoteAdvert(broadcast), false);
});

test("advert: форма логина блокирует server-карточку", async () => {
  const page = createPage();
  page.window.__cfCrmfixAuth = { loggedIn: false };
  assert.equal(await page.ui.showRemoteAdvert(broadcast), false);
  assert.equal(page.shown.length, 0);
});
