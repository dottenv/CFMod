// Регрессия: иконка задачи в заказе должна открывать планер, даже если
// предыдущий mount() лаунчера удалил группу вместе с хостом crmfix-todo-widget.
// Запуск: node --test tests/task-icon-planner-open.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const ordersSource = read("../content/orders.js");
const todoSource = read("../content/todo.js");

/** Вытаскиваем функцию по имени с балансировкой фигурных скобок. */
function extractFunction(source, name, from = 0) {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker, from);
  if (start < 0) throw new Error(`не найдена функция ${name}`);
  // Пропускаем параметры по балансу скобок: у openTodo есть default `detail = {}`.
  const openParen = source.indexOf("(", start + marker.length - 1);
  let parenDepth = 0;
  let closeParen = -1;
  for (let i = openParen; i < source.length; i += 1) {
    if (source[i] === "(") parenDepth += 1;
    else if (source[i] === ")" && --parenDepth === 0) { closeParen = i; break; }
  }
  const open = source.indexOf("{", closeParen + 1);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}" && --depth === 0) {
      const isAsync = source.slice(Math.max(0, start - 6), start) === "async ";
      return (isAsync ? "async " : "") + source.slice(start, i + 1);
    }
  }
  throw new Error(`не закрыта функция ${name}`);
}

function extractConst(source, name) {
  const marker = `const ${name} = `;
  const start = source.indexOf(marker);
  if (start < 0) throw new Error(`не найдена константа ${name}`);
  const end = source.indexOf("\n", source.indexOf("`;", start));
  return source.slice(start, end < 0 ? source.length : end);
}

function fakeClassList(initial = []) {
  const names = new Set(initial);
  return {
    add(...values) { values.forEach((value) => names.add(value)); },
    remove(...values) { values.forEach((value) => names.delete(value)); },
    toggle(value, force) {
      const on = force === undefined ? !names.has(value) : Boolean(force);
      if (on) names.add(value);
      else names.delete(value);
      return on;
    },
    contains(value) { return names.has(value); }
  };
}

test("клик по .crmfix-task-icon передаёт номер и id заказа в планировщик", () => {
  // В orders.js две функции openOrderTask; берём ту, что рядом с decorateTaskIcon.
  const openIndex = ordersSource.lastIndexOf("  function openOrderTask(");
  const code = [
    extractConst(ordersSource, "TASK_ICON_HTML"),
    extractFunction(ordersSource, "setTaskCount"),
    extractFunction(ordersSource, "openOrderTask", openIndex),
    extractFunction(ordersSource, "orderIcons"),
    extractFunction(ordersSource, "decorateTaskIcon")
  ].join("\n");

  const calls = [];
  const numberCell = {
    children: [],
    querySelector(selector) {
      if (selector === ".crmfix-task-icon") return this.children.find((c) => c.className.includes("crmfix-task-icon")) || null;
      return null;
    },
    appendChild(child) { this.children.push(child); child.parentElement = this; return child; },
    insertBefore(child, reference) {
      const index = reference ? this.children.indexOf(reference) : -1;
      this.children.splice(index < 0 ? this.children.length : index, 0, child);
      child.parentElement = this;
      return child;
    }
  };
  const badge = { textContent: "" };
  let clickHandler = null;
  const sandbox = {
    state: { map: { "123-456": { id: "42" } }, taskCounts: {} },
    document: {
      createElement() {
        return {
          className: "",
          dataset: {},
          attrs: {},
          parentElement: null,
          listeners: {},
          textContent: "",
          set innerHTML(_value) {},
          classList: fakeClassList(),
          setAttribute(name, value) { this.attrs[name] = String(value); },
          getAttribute(name) { return this.attrs[name] ?? null; },
          querySelector(selector) { return selector === ".cnt" ? badge : null; },
          addEventListener(type, handler) { this.listeners[type] = handler; }
        };
      }
    },
    window: {
      __crmfixTodoOpen(detail) { calls.push(detail); }
    }
  };
  const context = vm.createContext(sandbox);
  vm.runInContext(code, context, { filename: "content/orders.js#task-icon" });
  const decorateTaskIcon = vm.runInContext("decorateTaskIcon", context);

  decorateTaskIcon(numberCell, "123-456", null);
  const icon = numberCell.querySelector(".crmfix-task-icon");
  assert.ok(icon, "иконка задачи создана");
  assert.equal(icon.dataset.num, "123-456");
  assert.equal(typeof icon.listeners.click, "function");

  icon.listeners.click({ stopPropagation() { clickHandler = "called"; } });
  assert.equal(clickHandler, "called", "клик не должен всплывать в сетку");
  // Объект пришёл из vm-контекста: сравниваем нормализованную копию.
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    { orderNum: "123-456", orderId: "42", filter: "order" }
  ]);
});

test("openTodo возвращает хост в DOM и открывает панель, даже если mount() его удалил", async () => {
  const block = todoSource.slice(
    todoSource.indexOf("  async function openTodo("),
    todoSource.indexOf("  function closeTodo()")
  );
  assert.doesNotMatch(block, /mountLauncher\(\)/, "openTodo не должен перемонтировать лаунчер");
  assert.match(block, /if \(!host\.isConnected[\s\S]*?appendChild\(host\)/);

  const code = extractFunction(todoSource, "openTodo");
  const panel = { classList: fakeClassList() };
  const search = { focus() {} };
  const host = {
    isConnected: false,
    parentElement: null,
    attrs: {},
    setAttribute(name, value) { this.attrs[name] = String(value); },
    removeAttribute(name) { delete this.attrs[name]; }
  };
  const documentElement = {
    appendChild(child) { child.isConnected = true; child.parentElement = this; }
  };
  const sandbox = {
    host,
    document: { documentElement },
    state: { open: false, focusReturn: null, remote: {} },
    $: (selector) => (selector === ".panel" ? panel : search),
    setStatus() {},
    loadState: async () => {},
    applyRemoteSync() {},
    loadRemoteStatus: async () => ({ ok: true }),
    syncRemoteNow() {},
    maybeAutoScan() {},
    syncViewButtons() {},
    renderBoard() {},
    renderDetail() {},
    updateWidgets() {},
    startShiftWatch() {},
    selectTask() {},
    openFromOrder: async () => {},
    // Имитируем предыдущий mount(), который удалил группу вместе с хостом.
    mountLauncher() {
      window.__cfLauncher.mount(host);
    }
  };
  const launcher = {
    mount() { host.isConnected = false; host.parentElement = null; }
  };
  sandbox.window = { __cfLauncher: launcher };
  sandbox.mountLauncher = () => launcher.mount(host);
  const context = vm.createContext(sandbox);
  vm.runInContext(code, context, { filename: "content/todo.js#openTodo" });
  const openTodo = vm.runInContext("openTodo", context);

  sandbox.mountLauncher();
  assert.equal(host.isConnected, false, "mount() действительно отсоединил хост");

  await openTodo({ orderNum: "123-456", orderId: "42", filter: "order" });
  assert.equal(host.isConnected, true, "openTodo вернул хост в DOM");
  assert.equal(host.parentElement, documentElement);
  assert.equal(host.attrs["data-open"], "true");
  assert.equal(panel.classList.contains("is-open"), true, "панель стала видимой");
});

test("mountLauncher не вызывает mount(), когда launch API сообщает «не авторизован»", () => {
  const block = todoSource.slice(
    todoSource.indexOf("  function mountLauncher() {"),
    todoSource.indexOf("  // Число из ячейки")
  );
  assert.match(block, /launcher\.isAuthed\(\)/);
  assert.match(block, /if \(launcher && typeof launcher\.isAuthed === "function" && !launcher\.isAuthed\(\)\) return;/);
  // Штатные точки монтирования обязаны остаться: защита от форм не снимается.
  assert.match(todoSource, /mountLauncher\(\);\n  setInterval\(mountLauncher, 1500\)/);
  assert.match(todoSource, /document\.addEventListener\("DOMContentLoaded", mountLauncher/);
  assert.match(todoSource, /const launcher = window\.__cfLauncher;/);
  assert.doesNotMatch(todoSource, /AUTH_EVENT = "cf-crmfix-auth"/, "guard-зеркало вернулось");
});
