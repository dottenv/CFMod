// Тесты UI-доработок CFMod без DOM: чистые хелперы планера, лаунчера и toast.
// Запуск: node --test tests/ui-improvements.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const require = createRequire(import.meta.url);

function loadClassic(relativePath, sandbox = {}) {
  const context = vm.createContext(sandbox);
  const code = readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
  vm.runInContext(code, context, { filename: relativePath });
  return context;
}

test("todo-stats: normalizeCount ограничивает badge и отбрасывает мусор", () => {
  const stats = require("../shared/ui/todo-stats.js");
  assert.equal(stats.normalizeCount(21), 21);
  assert.equal(stats.normalizeCount(-3), 0);
  assert.equal(stats.normalizeCount("33"), 33);
  assert.equal(stats.normalizeCount(150), 99);
  assert.equal(stats.normalizeCount(Number.NaN), 0);
  assert.equal(stats.normalizeCount(null), 0);
});

test("todo-stats: открытые задачи считаются по номеру и Id заказа", () => {
  const stats = require("../shared/ui/todo-stats.js");
  const state = {
    tasks: [
      { id: "a", status: "todo", orderRef: { num: "123-456", id: "10" } },
      { id: "b", status: "in_progress", orderRef: { num: "123-456" } },
      { id: "c", status: "done", orderRef: { num: "123-456" } },
      { id: "d", status: "cancelled", orderRef: { num: "123-456" } },
      { id: "e", status: "todo", orderRef: { num: "999-000" } },
      { id: "f", status: "todo", orderRef: { num: "", id: "77" } }
    ]
  };
  assert.equal(stats.isOpenTask(state.tasks[0]), true);
  assert.equal(stats.isOpenTask(state.tasks[2]), false);
  assert.equal(stats.countOpenTasks(state.tasks), 4);
  assert.equal(stats.countOpenTasksForOrder(state, "123-456"), 2);
  assert.equal(stats.countOpenTasksForOrder(state, "77"), 1);
  assert.deepEqual(stats.countOpenTasksByOrder(state), { "123-456": 2, "999-000": 1 });
});

test("launcher: normalizeTodoCount и подписка на cf-todo-stats доступны без DOM", () => {
  const events = [];
  const sandbox = { window: { addEventListener: (name) => events.push(name) } };
  loadClassic("../shared/ui/launcher.js", sandbox);
  const launcher = sandbox.window.__cfLauncher;

  assert.equal(launcher.normalizeTodoCount("21"), 21);
  assert.equal(launcher.normalizeTodoCount(150), 99);
  assert.equal(launcher.normalizeTodoCount(-1), 0);
  assert.equal(launcher.setTodoCount(500), 99);
  assert.equal(launcher.TODO_STATS_EVENT, "cf-todo-stats");
  assert.ok(events.includes("cf-todo-stats"));

  // Открытое окно «Маркета» живёт в body: mount обязан его не трогать,
  // иначе periodic mount вернёт панель в header и сайдбар снова её накроет.
  const parked = { hasAttribute: (name) => name === "data-cart-open" };
  assert.equal(launcher.mount(parked), null);

  const launcherSource = readFileSync(
    fileURLToPath(new URL("../shared/ui/launcher.js", import.meta.url)),
    "utf8"
  );
  assert.match(launcherSource, /hasAttribute\("data-cart-open"\)/);
  for (const file of ["../content/cart.js", "../content/todo.js"]) {
    const src = readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8");
    assert.match(src, /window\.__cfLauncher/);
  }
});

test("шестерёнка настроек уезжает в бок вместе с плавающими виджетами", () => {
  for (const rel of ["../content/orders.js", "../content/todo.js"]) {
    const src = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
    assert.match(src, /crmfix-settings-widget/);
  }
  const settings = readFileSync(
    fileURLToPath(new URL("../content/cfmod-settings.js", import.meta.url)),
    "utf8"
  );
  assert.match(settings, /:host\(\.crmfix-widget-shifted\)/);
  assert.match(settings, /--cf-widget-shift/);
  assert.match(settings, /prefers-reduced-motion: reduce/);
});

test("toast: нормализация типа/текста/длительности и работа без DOM", () => {
  const sandbox = { window: {} };
  loadClassic("../shared/ui/toast.js", sandbox);
  const toast = sandbox.window.__cfToast;

  assert.equal(toast.normalizeType("ok"), "success");
  assert.equal(toast.normalizeType("err"), "error");
  assert.equal(toast.normalizeType("warning"), "warn");
  assert.equal(toast.normalizeType(null), "info");
  assert.equal(toast.normalizeText(`  ${"x".repeat(600)}  `).length, 500);
  assert.equal(toast.normalizeDuration(200), 1200);
  assert.equal(toast.normalizeDuration(999999), 15000);
  assert.equal(toast.normalizeDuration(0), 0);

  const spec = toast.normalize("План-график: записей 21", "success");
  assert.equal(spec.text, "План-график: записей 21");
  assert.equal(spec.type, "success");
  assert.equal(spec.duration, 4200);
  assert.equal(spec.icon, "✓");
  // Без document show() ничего не создаёт — модуль остаётся тестируемым в Node.
  assert.equal(toast.show("Задача удалена"), null);
});

// DOM-стенд с Popover API: проверяем реальное поведение хоста, а не только исходник.
function makeToastDom() {
  const calls = [];
  function makeNode(tag) {
    const children = [];
    const attrs = {};
    const classes = new Set();
    const listeners = {};
    const node = {
      nodeType: 1,
      tagName: String(tag).toUpperCase(),
      id: "",
      className: "",
      textContent: "",
      children,
      style: {
        setProperty(name, value) {
          node.style[name.replace(/-([a-z])/g, (_, char) => char.toUpperCase())] = value;
        }
      },
      classList: {
        add(...names) {
          names.forEach((name) => {
            classes.add(name);
            if (!node.className.split(/\s+/).includes(name)) {
              node.className = `${node.className} ${name}`.trim();
            }
          });
        },
        contains(name) { return classes.has(name); }
      },
      setAttribute(name, value) {
        attrs[name] = String(value);
        if (name === "id") node.id = String(value);
      },
      getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
      },
      hasAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name); },
      removeAttribute(name) { delete attrs[name]; },
      appendChild(child) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = node;
        children.push(child);
        return child;
      },
      append(...nodes) { nodes.forEach((child) => node.appendChild(child)); },
      removeChild(child) {
        const index = children.indexOf(child);
        if (index >= 0) children.splice(index, 1);
        child.parentNode = null;
      },
      addEventListener(name, handler) {
        (listeners[name] = listeners[name] || []).push(handler);
      },
      matches(selector) { return selector === ":popover-open" ? popoverOpen : false; },
      showPopover() { calls.push("show"); popoverOpen = true; },
      hidePopover() { calls.push("hide"); popoverOpen = false; },
      get isOpen() { return popoverOpen; }
    };
    let popoverOpen = false;
    let parentNode = null;
    Object.defineProperty(node, "parentNode", {
      get() { return parentNode; },
      set(value) { parentNode = value; }
    });
    return node;
  }

  const documentElement = makeNode("html");
  const head = makeNode("head");
  documentElement.appendChild(head);
  const documentStub = {
    documentElement,
    head,
    createElement(tag) { return makeNode(tag); },
    getElementById(id) { return findByIdStub(documentElement, id); }
  };
  const windowStub = { document: documentStub, setTimeout, clearTimeout };
  const sandbox = {
    window: windowStub,
    document: documentStub,
    setTimeout,
    clearTimeout
  };
  loadClassic("../shared/ui/toast.js", sandbox);
  return {
    toast: windowStub.__cfToast,
    calls,
    documentElement,
    createElement(tag) { return makeNode(tag); },
    find(id) { return findByIdStub(documentElement, id); }
  };
}

function findByIdStub(node, id) {
  if (!node) return null;
  if (node.id === id) return node;
  for (const child of node.children || []) {
    const found = findByIdStub(child, id);
    if (found) return found;
  }
  return null;
}

test("toast: хост закреплён под documentElement, стилизован и поднят в top layer", () => {
  const dom = makeToastDom();
  const handle = dom.toast.show("Тестовое сообщение", { type: "info" });
  assert.ok(handle);

  const host = dom.find("cf-toast-host");
  assert.ok(host, "хост #cf-toast-host не создан");
  assert.equal(host.parentNode, dom.documentElement, "хост должен быть прямым ребёнком documentElement");
  assert.match(host.className, /(^|\s)cf-toast-host(\s|$)/, "класс cf-toast-host обязателен для CSS");
  assert.equal(host.style.position, "fixed");
  assert.equal(host.style.zIndex, "2147483647");
  assert.equal(host.style.pointerEvents, "none");
  assert.equal(host.getAttribute("aria-live"), "polite");
  assert.equal(host.getAttribute("popover"), "manual");
  assert.equal(host.isOpen, true, "хост должен быть в top layer браузера");
  assert.deepEqual(dom.calls, ["show"]);

  assert.equal(host.children.length, 1);
  assert.match(host.children[0].className, /cf-toast cf-toast--info/);
  assert.equal(host.children[0].children[1].textContent, "Тестовое сообщение");
});

test("toast: карточка с topLayer переоткрывает поповер и возвращает хост после SPA", () => {
  const dom = makeToastDom();
  const node = dom.createElement("div");
  node.classList.add("cf-advert-card");
  const handle = dom.toast.showCard(node, {
    type: "info", sticky: true, close: false, topLayer: true
  });
  assert.ok(handle);
  assert.match(node.className, /cf-advert-card.*cf-toast--card|cf-toast--card.*cf-advert-card/);
  assert.equal(handle.spec.duration, 0, "липкая карточка не должна исчезать сама");

  const host = dom.find("cf-toast-host");
  assert.equal(host.getAttribute("popover"), "manual");
  assert.equal(host.isOpen, true);
  assert.deepEqual(dom.calls, ["show"]);

  // Повторный показ той же карточки переоткрывает поповер: она становится верхней.
  dom.toast.showCard(node, { topLayer: true, close: false });
  assert.deepEqual(dom.calls, ["show", "hide", "show"], "карточка должна стать верхним поповером");

  // SPA мог вынести хост из корня — следующий показ создаст и закрепит новый.
  dom.documentElement.removeChild(host);
  assert.equal(host.parentNode, null);
  dom.toast.showCard(node, { topLayer: true, close: false });
  const recreated = dom.find("cf-toast-host");
  assert.ok(recreated && recreated !== host);
  assert.equal(recreated.parentNode, dom.documentElement);
  assert.equal(recreated.isOpen, true);
});
