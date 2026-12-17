// Тесты локального QR для привязки мессенджера (зона Агента A).
// Запуск: node --test crmfix-extension/tests/messenger-qr.test.mjs
//
// Классические скрипты грузятся в vm с подставным window; DOM минимален.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const HERE = dirname(fileURLToPath(import.meta.url));
const SHARED = resolve(HERE, "../shared/messenger-qr");
const ENCODER_FILE = resolve(SHARED, "qr-encoder.js");
const INDEX_FILE = resolve(SHARED, "index.js");
const PAYLOAD_PREFIX = "https://pedant.ru/checkout?ServiceCenterCode=";
const PAYLOAD = PAYLOAD_PREFIX + "2644";

function loadScripts(files, extras = {}) {
  const sandbox = { window: {}, console };
  Object.assign(sandbox, extras);
  const context = vm.createContext(sandbox);
  for (const file of files) {
    vm.runInContext(readFileSync(file, "utf8"), context, { filename: file });
  }
  return { sandbox, win: sandbox.window };
}

// --- Минимальный或通过ный DOM: только то, что читают тестируемые функции ---

function matchSimple(node, selector) {
  const m = /^\[([\w-]+)([*~^$]?)=(?:"([^"]*)"|'([^']*)')\]$/.exec(selector);
  if (!m) return false;
  const attr = m[1];
  const op = m[2];
  const wanted = m[3] ?? m[4] ?? "";
  const actual = attr === "class" ? node.className : node.attrs[attr];
  if (actual == null) return false;
  return op === "*" ? actual.includes(wanted) : actual === wanted;
}

function makeDom() {
  const doc = { nodeType: 9 };
  function el(spec = {}) {
    const node = {
      nodeType: 1,
      tagName: (spec.tagName || "DIV").toUpperCase(),
      className: spec.className || "",
      attrs: { ...(spec.attrs || {}) },
      children: [...(spec.children || [])],
      ownerDocument: doc,
      matches(sel) { return matchSimple(this, sel); },
      matchesSelector(sel) { return matchSimple(this, sel); },
      querySelectorAll(sel) {
        const out = [];
        const walk = (current) => {
          for (const child of current.children) {
            if (matchSimple(child, sel)) out.push(child);
            walk(child);
          }
        };
        walk(this);
        return out;
      },
      get textContent() {
        return (spec.textContent || "") + this.children.map((c) => c.textContent).join("");
      }
    };
    return node;
  }
  const body = el({ tagName: "body" });
  const html = el({ tagName: "html", children: [body] });
  doc.body = body;
  doc.documentElement = html;
  return { doc, body, html, el };
}

test("buildPayload: корректный код СЦ и обрезка пробелов", () => {
  const { win } = loadScripts([INDEX_FILE]);
  const api = win.__cfMessengerQr;
  assert.deepEqual(Object.keys(api).sort(), [
    "buildPayload", "findDialogContainer", "isQrDialog", "renderQrDataUrl"
  ]);
  assert.equal(api.buildPayload(2644), PAYLOAD);
  assert.equal(api.buildPayload(" 2644 "), PAYLOAD);
  assert.equal(api.buildPayload("\t2644\n"), PAYLOAD);
  assert.equal(api.buildPayload("000001"), PAYLOAD_PREFIX + "000001");
});

test("buildPayload: отклоняет пустые, нецифровые и длинные коды", () => {
  const { win } = loadScripts([INDEX_FILE]);
  const api = win.__cfMessengerQr;
  for (const bad of ["", "   ", null, undefined, "abc", "26 44", "2644a", "1234567", "12345678", "-2644", "2.644"]) {
    assert.equal(api.buildPayload(bad), null, `должен отклоняться: ${JSON.stringify(bad)}`);
  }
});

test("энкодер: детерминированная квадратная матрица и корректный SVG", () => {
  const { win } = loadScripts([ENCODER_FILE]);
  const enc = win.__cfQrEncoder;
  const matrix = enc.encode(PAYLOAD, { ecc: "M" });
  assert.ok(Array.isArray(matrix) && matrix.length >= 21);
  assert.equal(matrix.length, matrix[0].length, "матрица должна быть квадратной");
  assert.ok(matrix.every((row) => row.every((v) => typeof v === "boolean")));
  assert.deepEqual(enc.encode(PAYLOAD, { ecc: "M" }), matrix, "энкодер детерминирован");

  const url = enc.toSvgDataUrl(matrix);
  assert.match(url, /^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/);
  const svg = Buffer.from(url.slice(url.indexOf(",") + 1), "base64").toString("utf8");
  assert.match(svg, /^<svg /);
  assert.match(svg, /fill="#FFFFFF"/);
  assert.match(svg, /fill="#000000"/);
  assert.match(svg, /<path fill="#000000" d="M/);
});

test("renderQrDataUrl: SVG data URL с непустым телом и учётом size", () => {
  const { win } = loadScripts([ENCODER_FILE, INDEX_FILE]);
  const api = win.__cfMessengerQr;
  const url = api.renderQrDataUrl(PAYLOAD);
  assert.match(url, /^data:image\/svg\+xml;base64,/);
  const body = url.slice(url.indexOf(",") + 1);
  assert.ok(body.length > 100, "base64-тело не должно быть пустым");
  const svg = Buffer.from(body, "base64").toString("utf8");
  assert.match(svg, /width="256"/);

  const big = api.renderQrDataUrl(PAYLOAD, { size: 512 });
  assert.match(Buffer.from(big.slice(big.indexOf(",") + 1), "base64").toString("utf8"), /width="512"/);
});

test("renderQrDataUrl: не бросает и возвращает '' без энкодера / на плохих аргументах", () => {
  const bare = loadScripts([INDEX_FILE]).win.__cfMessengerQr;
  assert.equal(bare.renderQrDataUrl(PAYLOAD), "");

  const api = loadScripts([ENCODER_FILE, INDEX_FILE]).win.__cfMessengerQr;
  assert.doesNotThrow(() => api.renderQrDataUrl(null));
  assert.doesNotThrow(() => api.renderQrDataUrl(PAYLOAD, {}));
  assert.doesNotThrow(() => api.renderQrDataUrl(PAYLOAD, { size: -5 }));
  assert.doesNotThrow(() => api.renderQrDataUrl(PAYLOAD, { size: "abc" }));
  assert.equal(typeof api.renderQrDataUrl(PAYLOAD), "string");
});

test("toPngDataUrl: работает через подставной canvas и не требует сети", () => {
  const calls = [];
  const ctx = {
    fillStyle: "",
    fillRect(...args) { calls.push(args); }
  };
  const canvas = {
    width: 0,
    height: 0,
    getContext(kind) { return kind === "2d" ? ctx : null; },
    toDataURL(kind) { return kind === "image/png" ? "data:image/png;base64,AAAA" : ""; }
  };
  const sandbox = { window: {}, document: { createElement: () => canvas } };
  const enc = loadScripts([ENCODER_FILE], sandbox).win.__cfQrEncoder;
  const matrix = enc.encode(PAYLOAD);
  assert.equal(enc.toPngDataUrl(matrix, { size: 64 }), "data:image/png;base64,AAAA");
  assert.equal(canvas.width, 64);
  assert.ok(calls.length > 2, "ожидались вызовы fillRect для тёмных модулей");
  assert.equal(calls[0].join(","), "0,0,64,64");
});

test("isQrDialog: находит оба маркера без учёта регистра", () => {
  const dom = makeDom();
  const api = loadScripts([INDEX_FILE]).win.__cfMessengerQr;
  assert.equal(api.isQrDialog(dom.el({ textContent: "Авторизация в мессенджере" })), true);
  assert.equal(api.isQrDialog(dom.el({ textContent: "авторизация в мессенджере" })), true);
  assert.equal(api.isQrDialog(dom.el({ textContent: "АВТОРИЗАЦИЯ В МЕССЕНДЖЕРЕ" })), true);
  assert.equal(api.isQrDialog(dom.el({ textContent: "Ожидаем сканирование QR-кода клиентом" })), true);
  assert.equal(api.isQrDialog(dom.el({ textContent: "ожидаем сканирование qr-кода клиентом" })), true);
  const wrap = dom.el({ children: [dom.el({ textContent: "Авторизация в мессенджере" })] });
  assert.equal(api.isQrDialog(wrap), true, "текст поддерева тоже учитывается");
});

test("isQrDialog: отрицательные случаи и guard для document/body", () => {
  const dom = makeDom();
  const api = loadScripts([INDEX_FILE]).win.__cfMessengerQr;
  assert.equal(api.isQrDialog(null), false);
  assert.equal(api.isQrDialog(undefined), false);
  assert.equal(api.isQrDialog({}), false);
  assert.equal(api.isQrDialog(dom.el({ textContent: "Настройки" })), false);
  assert.equal(api.isQrDialog(dom.doc), false);
  assert.equal(api.isQrDialog(dom.body), false);
  assert.equal(api.isQrDialog(dom.html), false);
});

test("findDialogContainer: выбирает нужный dialog среди нескольких", () => {
  const dom = makeDom();
  const api = loadScripts([INDEX_FILE]).win.__cfMessengerQr;
  const settings = dom.el({ attrs: { role: "dialog" }, textContent: "Настройки" });
  const byClass = dom.el({ className: "dialog-content modal-confirm-content", textContent: "Авторизация в мессенджере" });
  const wanted = dom.el({
    attrs: { role: "dialog" },
    className: "dialog-content modal-confirm-content-info",
    textContent: "Авторизация в мессенджере / Ожидаем сканирование QR-кода клиентом"
  });
  const root = dom.el({ children: [byClass, settings, wanted] });
  assert.equal(api.findDialogContainer(root), wanted, "role=dialog имеет приоритет");
  assert.equal(api.findDialogContainer(root), api.findDialogContainer(root), "идемпотентно");
});

test("findDialogContainer: class-фолбэк, null когда нет совпадений и защита от мутаций", () => {
  const dom = makeDom();
  const api = loadScripts([INDEX_FILE]).win.__cfMessengerQr;
  const byClass = dom.el({ className: "modal-confirm-content", textContent: "Ожидаем сканирование QR-кода клиентом" });
  const root = dom.el({ children: [byClass] });
  assert.equal(api.findDialogContainer(root), byClass);
  assert.equal(api.findDialogContainer(dom.el({ textContent: "Настройки" })), null);
  assert.equal(api.findDialogContainer(null), null);
  assert.equal(api.findDialogContainer({}), null);
  assert.equal(root.children.length, 1, "функция не должна изменять DOM");
  assert.equal(byClass.children.length, 0);
});

test("аудит исходников: нет запрещённых API, внешних URL и токенов", () => {
  for (const file of [ENCODER_FILE, INDEX_FILE]) {
    const src = readFileSync(file, "utf8");
    assert.doesNotMatch(src, /chrome\s*\./, `${file}: chrome API`);
    assert.doesNotMatch(src, /\bfetch\s*\(/, `${file}: fetch`);
    assert.doesNotMatch(src, /\b(?:token|jwt|secret|bearer|api[_-]?key|install[_-]?id)\b/i,
      `${file}: похоже на секрет`);
    const withoutAllowedUrl = src.split(PAYLOAD_PREFIX).join("");
    assert.doesNotMatch(withoutAllowedUrl, /http/i, `${file}: посторонний URL`);
  }
  assert.ok(readFileSync(ENCODER_FILE, "utf8").length < 40 * 1024, "энкодер должен быть < 40 КБ");
});
