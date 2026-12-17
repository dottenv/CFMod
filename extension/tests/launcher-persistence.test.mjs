// Лаунчеры «Маркет» и «Планер»: они живут в одном header CRM на всех
// страницах и не должны превращаться в плавающие кнопки при навигации.
// Запуск: node --test tests/launcher-persistence.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

function makeElement(tag = "div") {
  const el = {
    tagName: String(tag).toUpperCase(),
    id: "",
    children: [],
    parentElement: null,
    hidden: false,
    attrs: {},
    dataset: {},
    style: { cssText: "" },
    classList: {
      names: new Set(),
      add(...values) { values.forEach((value) => this.names.add(value)); },
      remove(...values) { values.forEach((value) => this.names.delete(value)); },
      contains(value) { return this.names.has(value); }
    },
    appendChild(child) {
      if (child.parentElement) child.parentElement.removeChild(child);
      child.parentElement = el;
      el.children.push(child);
      return child;
    },
    insertBefore(child, reference) {
      if (child.parentElement) child.parentElement.removeChild(child);
      const index = reference ? el.children.indexOf(reference) : -1;
      el.children.splice(index < 0 ? el.children.length : index, 0, child);
      child.parentElement = el;
      return child;
    },
    removeChild(child) {
      const index = el.children.indexOf(child);
      if (index >= 0) el.children.splice(index, 1);
      child.parentElement = null;
    },
    querySelectorAll() { return []; },
    querySelector() { return null; },
    getAttribute(name) { return name in el.attrs ? el.attrs[name] : null; },
    setAttribute(name, value) {
      el.attrs[name] = String(value);
      if (name === "id") el.id = String(value);
    },
    hasAttribute(name) { return name in el.attrs; },
    removeAttribute(name) {
      delete el.attrs[name];
      if (name === "id") el.id = "";
    },
    getClientRects() { return [{}]; },
    closest(selector) {
      let node = el;
      while (node) {
        if (selector.startsWith("#") && node.id === selector.slice(1)) return node;
        if (!selector.startsWith("#") && node.classList.contains(selector.replace(/^\./, ""))) return node;
        node = node.parentElement;
      }
      return null;
    },
    get parentNode() { return el.parentElement; },
    get previousElementSibling() {
      if (!el.parentElement) return null;
      const index = el.parentElement.children.indexOf(el);
      return index > 0 ? el.parentElement.children[index - 1] : null;
    },
    get lastElementChild() { return el.children[el.children.length - 1] || null; },
    get isConnected() {
      let node = el;
      while (node) {
        if (node === currentDocument.documentElement) return true;
        node = node.parentElement;
      }
      return false;
    }
  };
  return el;
}

let currentDocument = null;

function findById(element, id) {
  if (!element) return null;
  if (element.id === id) return element;
  for (const child of element.children || []) {
    const found = findById(child, id);
    if (found) return found;
  }
  return null;
}

function createLauncher({ withHeader = false, loggedIn = true } = {}) {
  const documentElement = makeElement("html");
  let header = null;
  const documentStub = {
    documentElement,
    head: makeElement("head"),
    querySelectorAll(selector) {
      return selector === ".ant-layout-header" && header && header.isConnected ? [header] : [];
    },
    getElementById(id) { return findById(documentElement, id); },
    createElement(tag) { return makeElement(tag); }
  };
  currentDocument = documentStub;
  documentElement.appendChild(documentStub.head);

  if (withHeader) {
    header = makeElement("header");
    documentElement.appendChild(header);
  }

  const sandbox = {
    window: { addEventListener() {}, __cfCrmfixAuth: { loggedIn } },
    document: documentStub
  };
  vm.runInContext(read("../shared/ui/launcher.js"), vm.createContext(sandbox), {
    filename: "shared/ui/launcher.js"
  });

  const host = makeElement("crmfix-cart-widget");
  host.shadowRoot = { querySelector() { return null; } };
  return {
    launcher: sandbox.window.__cfLauncher,
    host,
    documentStub,
    setAuth(next) {
      sandbox.window.__cfCrmfixAuth = { loggedIn: next };
    },
    setHeader(next) {
      header = next;
      documentElement.appendChild(next);
    },
    removeHeader() {
      if (!header) return;
      header.parentElement.removeChild(header);
      header = null;
    }
  };
}

test("mount без header не прячет кнопку и не создаёт floating-копию", () => {
  const { launcher, host } = createLauncher();
  assert.equal(launcher.mount(host, { floating: true, forceFloating: true }), null);
  assert.equal(host.hidden, false);
  assert.equal(host.hasAttribute("floating"), false);
});

test("до входа в CRM лаунчеры не монтируются и убирают уже показанную группу", () => {
  const { launcher, host, documentStub, setAuth } = createLauncher({
    withHeader: true,
    loggedIn: false
  });
  assert.equal(launcher.mount(host), null);
  assert.equal(documentStub.getElementById("crmfix-launcher-group"), null);

  setAuth(true);
  const group = launcher.mount(host);
  assert.ok(group, "после входа группа появляется");
  assert.equal(documentStub.getElementById("crmfix-launcher-group"), group);

  // Выход без перезагрузки страницы: флаг обновился, интервальный mount
  // должен убрать кнопки, а не оставить их на форме логина.
  setAuth(false);
  assert.equal(launcher.mount(host), null);
  assert.equal(documentStub.getElementById("crmfix-launcher-group"), null);
});

test("порядок кнопок детерминирован: «Маркет» перед «Планером»", () => {
  const { launcher, documentStub } = createLauncher({ withHeader: true });
  const planner = documentStub.createElement("span");
  planner.setAttribute("id", "crmfix-todo-widget");
  const market = documentStub.createElement("span");
  market.setAttribute("id", "crmfix-cart-widget");

  // Нарочно монтируем в обратном порядке — SPA/переменный тайминг не должны
  // менять то, что видит пользователь.
  launcher.mount(planner);
  const group = launcher.mount(market);
  assert.deepEqual(group.children.map((el) => el.id), [
    "crmfix-cart-widget",
    "crmfix-todo-widget"
  ]);

  launcher.mount(planner);
  launcher.mount(market);
  assert.deepEqual(group.children.map((el) => el.id), [
    "crmfix-cart-widget",
    "crmfix-todo-widget"
  ]);

  // Посторонний узел в группе не должен сдвигать кнопки: порядок хостов
  // задаётся HOST_ORDER, а не историей appendChild.
  const stray = documentStub.createElement("span");
  stray.id = "stray-node";
  group.appendChild(stray);
  launcher.enforceLauncherOrder(group);
  assert.deepEqual(group.children.slice(0, 3).map((el) => el.id), [
    "crmfix-cart-widget",
    "crmfix-todo-widget",
    "stray-node"
  ]);
});

test("при замене header SPA лаунчер возвращается в новый header", () => {
  const { launcher, host, setHeader, removeHeader } = createLauncher({ withHeader: true });
  const firstGroup = launcher.mount(host);
  assert.ok(firstGroup);
  assert.equal(host.parentElement, firstGroup);
  assert.equal(firstGroup.classList.contains("launcher"), false);
  assert.equal(host.classList.contains("launcher"), true);

  removeHeader();
  const newHeader = makeElement("header");
  setHeader(newHeader);

  const secondGroup = launcher.mount(host);
  assert.ok(secondGroup);
  assert.equal(secondGroup.parentElement, newHeader, "группа переехала в новый header");
  assert.equal(host.parentElement, secondGroup, "кнопка осталась в общей группе");
  assert.equal(host.hasAttribute("floating"), false);
});

test("в исходниках нет плавающего режима лаунчеров и повторной скрытой кнопки", () => {
  const shared = read("../shared/ui/launcher.js");
  const cart = read("../content/cart.js");
  const todo = read("../content/todo.js");
  assert.match(shared, /MutationObserver/);
  for (const [name, source] of [["shared", shared], ["cart", cart], ["todo", todo]]) {
    assert.doesNotMatch(source, /forceFloating|setAttribute\("floating"|hide\(host\)|__cfLauncher\.hide/, name);
  }
  for (const [name, source] of [["cart", cart], ["todo", todo]]) {
    assert.match(source, /window\.__cfLauncher/, `${name}: нет делегирования в общий лаунчер`);
    assert.match(source, /isAuthed|launcher\.mount/, `${name}: нужен guard до входа в CRM`);
  }
  assert.match(cart, /window\.__cfLauncher\.mount\(host\)/);
  assert.match(todo, /const launcher = window\.__cfLauncher;[\s\S]*?launcher\.mount\(host\)/);
  assert.doesNotMatch(todo, /:host\(\[floating\]\)/);
});

test("«Маркет» и «Планер» не закрываются при уходе со страницы заказов", () => {
  const cartSource = read("../content/cart.js");
  const todoSource = read("../content/todo.js");
  const shared = read("../shared/ui/launcher.js");
  assert.match(shared, /enforceLauncherOrder/);
  assert.match(cartSource, /window\.__cfLauncher\.mount\(host\)/);
  // Раньше SPA-переход с /orders закрывал панель через таймер 500 мс.
  assert.doesNotMatch(cartSource, /!path\.startsWith\("\/orders"\) && state\.open/);
  assert.doesNotMatch(cartSource, /leaveOrdersTimer = setTimeout/);
  assert.doesNotMatch(todoSource, /!isOrdersPage\(\) && state\.open\) closeTodo\(\)/);
});

test("manifest грузит оба лаунчера на всех страницах CRM", () => {
  const manifest = JSON.parse(read("../manifest.json"));
  const common = manifest.content_scripts.find((entry) =>
    (entry.matches || []).includes("https://crmfix.ru/*"));
  assert.ok(common, "не найдена общая CRM-запись content_scripts");
  for (const file of ["shared/ui/launcher.js", "content/cart.js", "content/todo.js"]) {
    assert.ok(common.js.includes(file), `${file} отсутствует на всех страницах CRM`);
  }
});
