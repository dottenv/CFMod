// Границы монтирования лаунчеров: только header основной страницы после входа.
// Проверяем оба состояния: форма логина — кнопок нет, авторизованный header —
// есть обе кнопки в общей группе перед «Прайс лист» в порядке HOST_ORDER.
// Запуск: node --test tests/launcher-scope.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const GROUP_ID = "crmfix-launcher-group";

function attrPart(part) {
  const asAttr = part.match(/^\[([^\]=~*^$]+)(?:(=|~=|\*=|\^=|\$=)\s*['"]?([^'"\]]+)['"]?)?\]$/);
  if (!asAttr) return null;
  const [, name, op, value] = asAttr;
  return { name, op: op || null, value: value || null };
}

function matchesPart(el, part) {
  part = String(part || "").trim();
  if (!part) return false;
  if (part.startsWith("#")) return el.id === part.slice(1);
  if (part.startsWith(".")) return el.classes.has(part.slice(1));

  const attr = attrPart(part);
  if (attr) {
    const raw = el.getAttribute(attr.name);
    if (raw === null) return false;
    if (!attr.op) return true;
    if (attr.op === "=") return String(raw) === attr.value;
    if (attr.op === "*=") return String(raw).includes(attr.value);
    if (attr.op === "^=") return String(raw).startsWith(attr.value);
    if (attr.op === "$=") return String(raw).endsWith(attr.value);
    return false;
  }

  const tag = part.match(/^([a-zA-Z][\w-]*)(.*)$/);
  if (!tag) return false;
  if (el.tagName !== tag[1].toUpperCase()) return false;
  const rest = tag[2];
  if (!rest) return true;
  const attrRe = /\[([^\]=~*^$]+)(?:(=|~=|\*=|\^=|\$=)\s*['"]?([^'"\]]+)['"]?)?\]/g;
  let match;
  while ((match = attrRe.exec(rest))) {
    const raw = el.getAttribute(match[1]);
    const op = match[2] || null;
    const value = match[3] || "";
    if (raw === null) return false;
    if (op === "=" && String(raw) !== value) return false;
    if (op === "*=" && !String(raw).includes(value)) return false;
    if (op === "^=" && !String(raw).startsWith(value)) return false;
    if (op === "$=" && !String(raw).endsWith(value)) return false;
  }
  return true;
}

function matches(el, selector) {
  return String(selector).split(",").some((part) => matchesPart(el, part));
}

class El {
  constructor(tag, options = {}) {
    this.tagName = String(tag).toUpperCase();
    this.id = options.id || "";
    this.attrs = { ...(options.attrs || {}) };
    this.dataset = { ...(options.dataset || {}) };
    if (options.role) this.attrs.role = options.role;
    this.children = [];
    this.parentElement = null;
    this.hidden = Boolean(options.hidden);
    this._text = options.textContent || "";
    this.style = { cssText: options.style || "" };
    this.classes = new Set(String(options.className || "").split(/\s+/).filter(Boolean));
    const self = this;
    this.classList = {
      add(...values) {
        values.forEach((value) => self.classes.add(value));
        self.className = [...self.classes].join(" ");
      },
      remove(...values) {
        values.forEach((value) => self.classes.delete(value));
        self.className = [...self.classes].join(" ");
      },
      contains(value) { return self.classes.has(value); }
    };
    this.className = options.className || "";
  }

  append(...nodes) { nodes.forEach((node) => this.appendChild(node)); return this; }
  appendChild(child) {
    if (child.parentElement) child.parentElement.removeChild(child);
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  insertBefore(child, reference) {
    if (child.parentElement) child.parentElement.removeChild(child);
    const index = reference ? this.children.indexOf(reference) : -1;
    this.children.splice(index < 0 ? this.children.length : index, 0, child);
    child.parentElement = this;
    return child;
  }
  removeChild(child) {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    if (child.parentElement === this) child.parentElement = null;
    return child;
  }
  getAttribute(name) {
    if (name === "class") return this.className;
    if (name === "id") return this.id;
    return name in this.attrs ? this.attrs[name] : null;
  }
  setAttribute(name, value) {
    this.attrs[name] = String(value);
    if (name === "id") this.id = String(value);
    if (name === "class") {
      this.className = String(value);
      this.classes = new Set(this.className.split(/\s+/).filter(Boolean));
    }
  }
  hasAttribute(name) { return name in this.attrs; }
  removeAttribute(name) { delete this.attrs[name]; }
  getClientRects() { return this.hidden ? [] : [{}]; }
  matches(selector) { return matches(this, selector); }
  closest(selector) {
    let node = this;
    while (node) {
      if (matches(node, selector)) return node;
      node = node.parentElement;
    }
    return null;
  }
  querySelectorAll(selector) {
    const found = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (matches(child, selector)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  get textContent() {
    return String(this._text || "") + this.children.map((child) => child.textContent).join("");
  }
  set textContent(value) { this._text = String(value || ""); }
  get parentNode() { return this.parentElement; }
  get previousElementSibling() {
    if (!this.parentElement) return null;
    const index = this.parentElement.children.indexOf(this);
    return index > 0 ? this.parentElement.children[index - 1] : null;
  }
  get lastElementChild() { return this.children[this.children.length - 1] || null; }
  get isConnected() {
    let node = this;
    while (node) {
      if (node === currentEnv.documentElement) return true;
      node = node.parentElement;
    }
    return false;
  }
}

let currentEnv = null;

function findById(root, id) {
  if (!root) return null;
  if (root.id === id) return root;
  for (const child of root.children) {
    const found = findById(child, id);
    if (found) return found;
  }
  return null;
}

function createEnv({ path = "/orders", loggedIn = true, header = "ant-layout-header" } = {}) {
  const [pathname, query] = String(path).split("?");
  const documentElement = new El("html");
  const head = new El("head");
  const body = new El("body");
  documentElement.append(head, body);

  const documentStub = {
    documentElement,
    head,
    body,
    listeners: new Map(),
    querySelectorAll(selector) { return documentElement.querySelectorAll(selector); },
    getElementById(id) { return findById(documentElement, id); },
    createElement(tag) { return new El(tag); },
    addEventListener(name, handler) {
      if (!this.listeners.has(name)) this.listeners.set(name, new Set());
      this.listeners.get(name).add(handler);
    },
    dispatchEvent(event) {
      const handlers = this.listeners.get(event.type);
      if (handlers) handlers.forEach((handler) => handler(event));
    }
  };

  const locations = [];
  const observers = [];
  class MutationObserverStub {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe() {}
    emit() { this.callback([]); }
  }
  class CustomEventStub {
    constructor(type, options = {}) { this.type = type; this.detail = options.detail; }
  }

  const windowStub = { __cfCrmfixAuth: undefined, addEventListener() {} };
  const sandbox = {
    window: windowStub,
    document: documentStub,
    location: { pathname, search: query ? `?${query}` : "" },
    localStorage: {
      getItem() { return "token"; },
      setItem() {},
      removeItem() {}
    },
    MutationObserver: MutationObserverStub,
    CustomEvent: CustomEventStub,
    requestAnimationFrame: (fn) => fn(),
    queueMicrotask: (fn) => fn()
  };
  currentEnv = { documentElement, documentStub, sandbox, observers, locations };
  vm.runInContext(read("../shared/ui/launcher.js"), vm.createContext(sandbox), {
    filename: "shared/ui/launcher.js"
  });

  const env = {
    ...currentEnv,
    launcher: windowStub.__cfLauncher,
    setAuth(next) {
      if (next === undefined) {
        delete windowStub.__cfCrmfixAuth;
        delete documentElement.dataset.cfCrmfixAuth;
        return;
      }
      windowStub.__cfCrmfixAuth = { loggedIn: next };
      documentElement.dataset.cfCrmfixAuth = next ? "in" : "out";
      documentStub.dispatchEvent(new CustomEventStub(windowStub.__cfLauncher.AUTH_EVENT, {
        detail: { loggedIn: next }
      }));
    },
    addHeader(className = header) {
      const node = new El(className === "header" ? "header" : "div", { className });
      node.append(new El("button", { textContent: "Прайс лист" }));
      documentElement.appendChild(node);
      return node;
    },
    addHosts() {
      return ["crmfix-cart-widget", "crmfix-todo-widget"].map((id) => {
        const host = new El(id === "crmfix-todo-widget" ? "crmfix-todo-widget" : "span", { id });
        host.shadowRoot = null;
        documentElement.appendChild(host);
        return host;
      });
    },
    addLoginForm() {
      const form = new El("form", { className: "login-form" });
      form.append(
        new El("input", { attrs: { type: "text", name: "login" } }),
        new El("input", { attrs: { type: "password", name: "password" } }),
        new El("button", { textContent: "Войти" })
      );
      body.appendChild(form);
      return form;
    },
    group() { return documentStub.getElementById(GROUP_ID); },
    emitMutations() { observers.forEach((observer) => observer.emit()); }
  };

  if (loggedIn !== null && loggedIn !== undefined) env.setAuth(loggedIn);
  return env;
}

test("форма логина: даже при loggedIn:true лаунчеры не монтируются", () => {
  const env = createEnv({ path: "/login", loggedIn: true });
  env.addHeader();
  const [market, planner] = env.addHosts();
  env.addLoginForm();

  assert.equal(env.launcher.isLoginScreen(), true);
  assert.equal(env.launcher.mount(market), null);
  assert.equal(env.launcher.mount(planner), null);
  assert.equal(env.group(), null);
});

test("форма входа на обычном URL тоже блокирует монтирование", () => {
  const env = createEnv({ path: "/orders", loggedIn: true });
  const wrapper = new El("div", { className: "login-page" });
  wrapper.append(new El("input", { attrs: { type: "password", name: "password" } }));
  wrapper.append(new El("button", { textContent: "Войти" }));
  env.documentStub.body.appendChild(wrapper);
  env.addHeader();
  const [market] = env.addHosts();

  assert.equal(env.launcher.isLoginScreen(), true);
  assert.equal(env.launcher.mount(market), null);
  assert.equal(env.group(), null);
});

test("неизвестное состояние авторизации не монтирует, loggedIn:true монтирует обе кнопки", () => {
  const env = createEnv({ loggedIn: null });
  const header = env.addHeader();
  const [market, planner] = env.addHosts();

  assert.equal(env.launcher.isAuthed(), false);
  assert.equal(env.launcher.mount(market), null);
  assert.equal(env.group(), null);

  env.setAuth(true);
  assert.equal(env.launcher.isAuthed(), true);
  const group = env.launcher.mount(market);
  env.launcher.mount(planner);

  assert.ok(group);
  assert.equal(group.parentElement, header);
  assert.equal(header.querySelector("button").previousElementSibling, group);
  assert.equal(env.group(), group);
  assert.deepEqual(group.children.map((el) => el.id), [
    "crmfix-cart-widget",
    "crmfix-todo-widget"
  ]);
});

test("событие смены loggedIn сразу ставит кнопки без повторного ручного mount", () => {
  const env = createEnv({ path: "/login", loggedIn: false });
  env.addHeader();
  env.addHosts();
  const loginForm = env.addLoginForm();

  assert.equal(env.launcher.mount(env.documentStub.getElementById("crmfix-cart-widget")), null);
  assert.equal(env.group(), null);

  loginForm.parentElement.removeChild(loginForm);
  env.sandbox.location.pathname = "/orders";
  env.setAuth(true);

  const group = env.group();
  assert.ok(group, "обработчик cf-crmfix-auth перемонтировал лаунчеры");
  assert.deepEqual(group.children.map((el) => el.id), [
    "crmfix-cart-widget",
    "crmfix-todo-widget"
  ]);
});

test("нет родного header — кнопок нет; modal header не считается основным", () => {
  const noHeader = createEnv({ loggedIn: true });
  const toolbar = new El("div", { className: "ant-toolbar" });
  toolbar.append(new El("button", { textContent: "Прайс лист" }));
  noHeader.documentStub.body.appendChild(toolbar);
  const [market] = noHeader.addHosts();
  assert.equal(noHeader.launcher.mount(market), null);
  assert.equal(noHeader.group(), null);

  const modal = createEnv({ loggedIn: true });
  const modalNode = new El("div", { className: "ant-modal", attrs: { role: "dialog" } });
  const modalHeader = new El("header", { className: "ant-layout-header" });
  modalHeader.append(new El("button", { textContent: "Прайс лист" }));
  modalNode.appendChild(modalHeader);
  modal.documentStub.body.appendChild(modalNode);
  const [market2] = modal.addHosts();
  assert.equal(modal.launcher.mount(market2), null);
  assert.equal(modal.group(), null);
});

test("SPA-замена header возвращает группу, а SPA-логин её убирает", () => {
  const env = createEnv({ loggedIn: true });
  const firstHeader = env.addHeader();
  const [market, planner] = env.addHosts();
  const firstGroup = env.launcher.mount(market);
  env.launcher.mount(planner);
  assert.equal(firstGroup.parentElement, firstHeader);

  firstHeader.parentElement.removeChild(firstHeader);
  const secondHeader = env.addHeader("ant-layout-header");
  env.emitMutations();
  const secondGroup = env.group();
  assert.ok(secondGroup);
  assert.equal(secondGroup.parentElement, secondHeader);
  assert.deepEqual(secondGroup.children.map((el) => el.id), [
    "crmfix-cart-widget",
    "crmfix-todo-widget"
  ]);

  env.addLoginForm();
  env.sandbox.location.pathname = "/login";
  env.emitMutations();
  assert.equal(env.group(), null);
});

test("регрессия TOOLBAR_SELECTORS: поиск контейнера в vm не бросает ReferenceError", () => {
  // Точные адреса из сообщения об ошибке: заказы и страница входа. В старой
  // сборке findContainer() дотягивался до удалённого TOOLBAR_SELECTORS, когда
  // родного header ещё нет, и падал ещё до проверки guard.
  for (const path of ["/orders", "/login?from=%2Forders"]) {
    const env = createEnv({ path, loggedIn: true });
    const toolbar = new El("div", { className: "ant-toolbar" });
    toolbar.append(new El("button", { textContent: "Прайс лист" }));
    env.documentStub.body.appendChild(toolbar);
    const [market] = env.addHosts();

    assert.doesNotThrow(
      () => env.launcher.findContainer(),
      `${path}: findContainer должен работать без TOOLBAR_SELECTORS`
    );
    assert.doesNotThrow(
      () => env.launcher.mount(market),
      `${path}: mount должен работать без TOOLBAR_SELECTORS`
    );
    assert.equal(env.group(), null, `${path}: toolbar не должен получать лаунчеры`);
  }

  const login = createEnv({ path: "/login?from=%2Forders", loggedIn: true });
  login.addHeader();
  login.addHosts();
  assert.equal(login.launcher.isLoginScreen(), true);
  assert.equal(login.launcher.mount(login.documentStub.getElementById("crmfix-cart-widget")), null);
  assert.equal(login.group(), null);
});

test("источники содержат механизм защиты, а не выключенный флаг", () => {
  const shared = read("../shared/ui/launcher.js");
  assert.match(shared, /isLoginScreen/);
  assert.match(shared, /input\[type='password'\]/);
  assert.match(shared, /NON_MAIN_SELECTORS/);
  assert.match(shared, /MutationObserver/);
  assert.match(shared, /isAuthed/);
  for (const path of ["../content/cart.js", "../content/todo.js"]) {
    const source = read(path);
    assert.match(source, /window\.__cfLauncher/, `${path}: нет делегирования в общий лаунчер`);
    assert.match(source, /isAuthed|launcher\.mount/, `${path}: нет проверки входа`);
  }
  assert.match(read("../content/crmfix.js"), /cf-crmfix-auth/);
  // Toolbar-фолбэк больше не существует: он и давал кнопки на форме входа.
  assert.doesNotMatch(read("../shared/ui/launcher.js"), /TOOLBAR_SELECTORS/);
});
