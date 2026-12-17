// Тесты модуля рекламных уведомлений CFMod (adverts).
// Запуск: node --test tests/adverts.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

const adverts = require("../shared/adverts/index.js");

test("Ядро рекламок: реестр содержит только приглашение в группу", () => {
  assert.equal(adverts.STORAGE_KEY, "cfAdverts");
  assert.equal(adverts.ADVERTS.length, 1);
  const advert = adverts.ADVERTS[0];
  assert.equal(advert.id, "telegramGroup");
  assert.equal(advert.url, "https://t.me/cfmodofficial");
  assert.equal(advert.intervalDays, 2);
  assert.equal(advert.qr, true);
});

test("Ядро рекламок: состояние приводится к безопасному виду и чистит мусор", () => {
  const state = adverts.normalizeState({
    telegramGroup: { lastShownAt: "1700000000000", done: false },
    unknown: { done: true }
  });
  assert.deepEqual(state, {
    telegramGroup: { lastShownAt: 1700000000000, done: false }
  });
  assert.deepEqual(adverts.normalizeState(null), {
    telegramGroup: { lastShownAt: 0, done: false }
  });
});

test("Ядро рекламок: первый запуск сразу, дальше раз в 2 дня", () => {
  const advert = adverts.ADVERTS[0];
  const now = 1_700_000_000_000;
  const empty = adverts.normalizeState({});
  assert.equal(adverts.shouldShow(advert, empty, now), true);

  const shown = adverts.markShown(empty, advert, now);
  assert.equal(shown.telegramGroup.lastShownAt, now);
  assert.equal(adverts.shouldShow(advert, shown, now + adverts.DAY_MS), false);
  assert.equal(adverts.shouldShow(advert, shown, now + adverts.DAY_MS * 2 - 1), false);
  assert.equal(adverts.shouldShow(advert, shown, now + adverts.DAY_MS * 2), true);

  // Битые часы не должны вызывать повторный показ.
  assert.equal(adverts.shouldShow(advert, shown, now - 1000), false);
});

test("Ядро рекламок: «Подписан» навсегда выключает рекламку", () => {
  const advert = adverts.ADVERTS[0];
  const done = adverts.markDone(adverts.normalizeState({}), advert, 1_700_000_000_000);
  assert.equal(done.telegramGroup.done, true);
  assert.equal(adverts.shouldShow(advert, done, Number.MAX_SAFE_INTEGER), false);
  // Повторный «Подписан» идемпотентен и не сбрасывает флаг.
  const again = adverts.markDone(done, advert, 1);
  assert.equal(again.telegramGroup.done, true);
});

test("Ядро рекламок: неизвестный идентификатор и битые данные не ломают расписание", () => {
  assert.equal(adverts.shouldShow(null, {}, 1), false);
  assert.equal(adverts.getAdvert("missing"), null);
  assert.equal(adverts.intervalMs({}), adverts.DAY_MS * 2);
  assert.deepEqual(adverts.markDone({}, null, 1), adverts.normalizeState({}));
});

test("Всплывающие уведомления поддерживают липкие карточки", () => {
  const toast = read("../shared/ui/toast.js");
  assert.match(toast, /function showCard\(node, options\)/);
  assert.match(toast, /node\.classList\.add\("cf-toast", `cf-toast--\$\{spec\.type\}`, "cf-toast--card"\)/);
  assert.match(toast, /if \(opts\.sticky !== false\) spec\.duration = 0/);
  assert.match(toast, /showCard,/);
  assert.match(toast, /\.cf-toast--card \{ display: block; padding: 12px 14px; \}/);
});

test("Хост toast не уходит под footer: класс, fixed-слой и top layer", () => {
  const toast = read("../shared/ui/toast.js");
  // Раньше хост получал только id, а CSS писался на .cf-toast-host (класс):
  // нестилизованный div тек в конец <html> и оказывался под footer.
  assert.match(toast, /const HOST_CLASS = "cf-toast-host"/);
  assert.match(toast, /host\.classList\.add\(HOST_CLASS\)/);
  assert.match(toast, /host\.parentNode !== doc\.documentElement\) doc\.documentElement\.appendChild\(host\)/);
  assert.match(toast, /\.cf-toast-host \{[\s\S]*?position: fixed/);
  assert.match(toast, /z-index: 2147483647/);
  assert.match(toast, /setStyle\(style, "z-index", "2147483647"\)/);
  assert.match(toast, /host\.setAttribute\("popover", "manual"\)/);
  assert.match(toast, /host\.showPopover\(\)/);
  assert.match(toast, /\.cf-toast-host:popover-open \{ display: flex; \}/);
});

test("Приглашение идёт через __cfToast.showCard как липкая карточка с top layer", async () => {
  const content = read("../content/adverts.js");
  assert.match(content, /const toast = window\.__cfToast;/);
  assert.match(content, /toast\.showCard\(parts\.card, \{[\s\S]*?topLayer: true/s);

  const page = createAdvertPage({ loggedIn: true, withToast: true });
  await advance(page, 1);
  assert.equal(page.shown.length, 1);
  assert.equal(page.shown[0].node.className, "cf-advert-card");
  assert.equal(page.shown[0].options.topLayer, true);
  assert.equal(page.shown[0].options.sticky, true);
  assert.equal(page.shown[0].options.close, false);
});

test("Карточка рекламы: QR, кнопки и локальное хранилище без внешних зависимостей", () => {
  const content = read("../content/adverts.js");
  assert.match(content, /__cfQrEncoder/);
  assert.match(content, /toSvgDataUrl\(matrix, \{ size: 180, margin: 1 \}\)/);
  assert.match(content, /"Открыть"/);
  assert.match(content, /"Подписан"/);
  assert.match(content, /chrome\.storage\.local\.get/);
  assert.match(content, /markDone\(state, advert, Date\.now\(\)\)/);
  assert.match(content, /target = "_blank"/);
  assert.match(content, /rel = "noopener noreferrer"/);
  assert.doesNotMatch(content, /\bfetch\s*\(|https?:\/\/(?!t\.me\/cfmodofficial)/);
});

test("Стили карточки рекламы построены только на cf-токенах", () => {
  const css = read("../content/adverts.js");
  const rawValues = [...css.matchAll(/(?:color|background|border[^:]*|padding|gap|width|height|font):\s*([^;]+);/g)]
    .map((m) => m[1].trim());
  const forbidden = rawValues.filter((value) => /#[0-9a-f]{3,8}\b|rgba?\(|\b\d+px\b/i.test(value));
  // Исключения: геометрия QR/кнопки закрытия задана в px, но цвета — только токены.
  assert.deepEqual(forbidden.filter((value) => /#|rgba?\(/.test(value)), []);
});

test("Отложенный запуск рекламы не ограничен одной попыткой", () => {
  const content = read("../content/adverts.js");
  assert.match(content, /function isLoginScreen\(\)/);
  assert.match(content, /function scheduleNext\(\)/);
  assert.match(content, /if \(!isAuthed\(\)\) return;/);
  assert.doesNotMatch(content, /setTimeout\(maybeShow, 1500\)/);
});

test("Манифест подключает рекламку на всех страницах CRM после QR и уведомлений", () => {
  const manifest = JSON.parse(read("../manifest.json"));
  assert.equal(manifest.content_scripts.length, 2);
  for (const [index, entry] of manifest.content_scripts.entries()) {
    const js = entry.js;
    const core = js.indexOf("shared/adverts/index.js");
    const ui = js.indexOf("content/adverts.js");
    const qr = js.indexOf("shared/messenger-qr/qr-encoder.js");
    const toast = js.indexOf("shared/ui/toast.js");
    assert.notEqual(core, -1, `запись ${index}: нет shared/adverts/index.js`);
    assert.notEqual(ui, -1, `запись ${index}: нет content/adverts.js`);
    assert.ok(qr >= 0 && qr < core, `запись ${index}: QR-энкодер должен идти до adverts`);
    assert.ok(toast >= 0 && toast < ui, `запись ${index}: toast должен идти до UI adverts`);
  }
});

test("Локальный QR-энкодер строит адрес данных для ссылки группы", () => {
  const sandbox = { window: {} };
  const context = vm.createContext(sandbox);
  vm.runInContext(read("../shared/messenger-qr/qr-encoder.js"), context, {
    filename: "shared/messenger-qr/qr-encoder.js"
  });
  const encoder = sandbox.window.__cfQrEncoder;
  assert.ok(encoder && typeof encoder.encode === "function");
  const matrix = encoder.encode("https://t.me/cfmodofficial", { ecc: "M" });
  const dataUrl = encoder.toSvgDataUrl(matrix, { size: 180, margin: 1 });
  assert.match(dataUrl, /^data:image\/svg\+xml;base64,/);
  assert.ok(dataUrl.length > 200);
  const svg = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64").toString("utf8");
  assert.match(svg, /<svg /);
  assert.match(svg, /<path /);
});

// Минимальный DOM-стенд для проверки отложенного запуска без браузера.
function makeElement(tag) {
  const el = {
    tagName: String(tag).toUpperCase(),
    id: "",
    className: "",
    textContent: "",
    href: "",
    target: "",
    rel: "",
    src: "",
    alt: "",
    type: "",
    children: [],
    parentElement: null,
    attrs: {},
    listeners: {},
    dataset: {},
    classList: {
      names: new Set(),
      add(...values) { values.forEach((value) => this.names.add(value)); },
      contains(value) { return this.names.has(value); }
    },
    appendChild(child) {
      if (child.parentElement) child.parentElement.removeChild(child);
      child.parentElement = el;
      el.children.push(child);
      return child;
    },
    append(...nodes) { nodes.forEach((node) => el.appendChild(node)); },
    removeChild(child) {
      const index = el.children.indexOf(child);
      if (index >= 0) el.children.splice(index, 1);
      child.parentElement = null;
    },
    addEventListener(name, handler) {
      (el.listeners[name] = el.listeners[name] || []).push(handler);
    },
    async fire(name) {
      const handlers = el.listeners[name] || [];
      await Promise.all(handlers.map((handler) => handler({})));
    },
    getAttribute(name) { return name in el.attrs ? el.attrs[name] : null; },
    setAttribute(name, value) {
      el.attrs[name] = String(value);
      if (name === "id") el.id = String(value);
    },
    hasAttribute(name) { return name in el.attrs; },
    querySelectorAll(selector) {
      if (/input/i.test(selector)) return el.children.filter((child) => child.tagName === "INPUT");
      return [];
    },
    getClientRects() { return [{}]; },
    get parentNode() { return el.parentElement; }
  };
  return el;
}

function findById(element, id) {
  if (!element) return null;
  if (element.id === id) return element;
  for (const child of element.children || []) {
    const found = findById(child, id);
    if (found) return found;
  }
  return null;
}

function findByText(element, text) {
  if (!element) return null;
  if (String(element.textContent || "").trim() === text) return element;
  for (const child of element.children || []) {
    const found = findByText(child, text);
    if (found) return found;
  }
  return null;
}

function findByTag(element, tag) {
  if (!element) return null;
  if (element.tagName === tag) return element;
  for (const child of element.children || []) {
    const found = findByTag(child, tag);
    if (found) return found;
  }
  return null;
}

function createTimers() {
  let nextId = 1;
  const jobs = new Map();
  return {
    setTimeout(fn) {
      const id = nextId++;
      jobs.set(id, fn);
      return id;
    },
    clearTimeout(id) { jobs.delete(id); },
    tick() {
      const pending = [...jobs.values()];
      jobs.clear();
      pending.forEach((fn) => fn());
    },
    size() { return jobs.size; }
  };
}

function createAdvertPage({ loggedIn = false, withToken = false, withToast = false, loginVariant = "" } = {}) {
  const timers = createTimers();
  const store = { cfAdverts: {} };
  const writes = [];
  const shown = [];
  const handles = [];
  const zones = [];

  const documentElement = makeElement("html");
  const head = makeElement("head");
  const body = makeElement("body");
  documentElement.appendChild(head);
  documentElement.appendChild(body);

  const locationStub = { pathname: loginVariant === "путь" ? "/login" : "/orders" };

  if (loginVariant === "форма") {
    const form = makeElement("form");
    form.className = "auth-form";
    form.textContent = "Войти";
    const field = makeElement("input");
    field.attrs.name = "login";
    field.attrs.autocomplete = "username";
    form.appendChild(field);
    body.appendChild(form);
    zones.push(form);
  }
  if (loginVariant === "модалка") {
    const modal = makeElement("div");
    modal.className = "ant-modal";
    modal.textContent = "Авторизация";
    const field = makeElement("input");
    field.attrs.name = "login";
    field.attrs.autocomplete = "username";
    modal.appendChild(field);
    body.appendChild(modal);
    zones.push(modal);
  }

  const documentStub = {
    documentElement,
    head,
    body,
    createElement(tag) { return makeElement(tag); },
    getElementById(id) { return findById(documentElement, id); },
    querySelectorAll(selector) {
      if (selector === "input[type='password']") return [];
      if (/form|modal|dialog/i.test(selector)) return zones;
      return [];
    }
  };

  const toast = {
    showCard(node, options) {
      shown.push({ node, options });
      const handle = { node, dismissed: false, dismiss() { handle.dismissed = true; } };
      handles.push(handle);
      return handle;
    }
  };

  const sandbox = {
    window: {
      __cfCrmfixAuth: { loggedIn },
      __cfQrEncoder: {
        encode() { return [[0, 1], [1, 0]]; },
        toSvgDataUrl() { return "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="; }
      },
      __cfToast: withToast ? toast : undefined
    },
    document: documentStub,
    location: locationStub,
    localStorage: {
      getItem(key) { return key === "access_token" && withToken ? "старый-токен" : null; }
    },
    chrome: {
      runtime: {},
      storage: {
        local: {
          get(defaults, callback) {
            const key = Object.keys(defaults)[0];
            callback({ [key]: key in store ? store[key] : defaults[key] });
          },
          set(data, callback) {
            writes.push(JSON.parse(JSON.stringify(data)));
            Object.assign(store, data);
            if (callback) callback();
          },
          remove() {}
        }
      }
    },
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout
  };

  const context = vm.createContext(sandbox);
  vm.runInContext(read("../shared/adverts/index.js"), context, {
    filename: "shared/adverts/index.js"
  });
  vm.runInContext(read("../content/adverts.js"), context, {
    filename: "content/adverts.js"
  });

  return {
    window: sandbox.window,
    timers,
    store,
    writes,
    shown,
    handles,
    locationStub,
    clearLogin() {
      zones.length = 0;
      locationStub.pathname = "/orders";
    },
    setAuth(next) { sandbox.window.__cfCrmfixAuth = { loggedIn: next }; },
    setToast() { sandbox.window.__cfToast = toast; }
  };
}

async function advance(page, rounds = 1) {
  for (let index = 0; index < rounds; index++) {
    page.timers.tick();
    // Ждём микрозадачи: колбэки storage и обработчик «Подписан» асинхронные.
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  }
}

test("Рекламка появляется только после поздней авторизации и готового toast", async () => {
  const page = createAdvertPage({ loggedIn: false });
  await advance(page, 3);
  assert.equal(page.shown.length, 0);
  assert.equal(page.writes.length, 0, "до авторизации отметок быть не должно");

  page.setAuth(true);
  await advance(page, 1);
  assert.equal(page.shown.length, 0, "без готового toast карточки нет");

  page.setToast();
  await advance(page, 1);
  assert.equal(page.shown.length, 1);
  assert.equal(page.writes.length, 1);
  assert.ok(page.store.cfAdverts.telegramGroup.lastShownAt > 0);

  const link = findByTag(page.shown[0].node, "A");
  assert.ok(link);
  assert.equal(link.href, "https://t.me/cfmodofficial");
  assert.equal(link.target, "_blank");
  assert.equal(link.rel, "noopener noreferrer");

  await advance(page, 3);
  assert.equal(page.shown.length, 1, "дубли карточек запрещены");
  assert.equal(page.writes.length, 1, "повторных отметок быть не должно");
});

test("Форма логина со старым токеном блокирует показ рекламы", async () => {
  for (const variant of ["путь", "форма", "модалка"]) {
    const page = createAdvertPage({ loggedIn: true, withToken: true, withToast: true, loginVariant: variant });
    await advance(page, 3);
    assert.equal(page.shown.length, 0, `${variant}: карточка появилась на форме входа`);
    assert.equal(page.writes.length, 0, `${variant}: отметка записана на форме входа`);
  }

  // После ухода с формы входа отложенный запуск всё-таки показывает карточку.
  const page = createAdvertPage({ loggedIn: true, withToken: true, withToast: true, loginVariant: "форма" });
  await advance(page, 2);
  page.clearLogin();
  await advance(page, 1);
  assert.equal(page.shown.length, 1);
});

test("Кнопка «Подписан» идемпотентна и навсегда выключает рекламу", async () => {
  const page = createAdvertPage({ loggedIn: true, withToast: true });
  await advance(page, 1);
  assert.equal(page.shown.length, 1);

  const button = findByText(page.shown[0].node, "Подписан");
  assert.ok(button);
  await button.fire("click");
  await button.fire("click");

  const state = adverts.normalizeState(page.store.cfAdverts);
  assert.equal(state.telegramGroup.done, true);
  assert.equal(adverts.shouldShow(adverts.ADVERTS[0], state, Number.MAX_SAFE_INTEGER), false);
  assert.equal(page.handles[0].dismissed, true);

  await advance(page, 3);
  assert.equal(page.shown.length, 1, "после «Подписан» карточка не возвращается");
});
