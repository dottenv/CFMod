// Метки автоимпорта в комментариях к закупкам CrmFix.
// Запуск: node --test tests/invoice-comment.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  AUTO_MARKER,
  hasAutoMarker,
  buildAutoComment,
  invoiceComment
} from "../shared/invoice-comment.js";
import { normalizeInvoices, reconcile } from "../shared/reconcile.js";

const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

test("метка содержит маркер автоимпорта, номер заказа и поставщика", () => {
  const text = buildAutoComment({
    action: "create",
    orderNum: "2644-01708",
    supplierLabel: "Моба",
    at: new Date(2026, 10, 20, 14, 30).getTime()
  });
  assert.match(text, /^\[CFMod:автоимпорт\]/);
  assert.match(text, /Создана закупка по заказу №2644-01708 \(Моба\)/);
  assert.match(text, /20\.11\.2026 14:30/);
  assert.match(text, /Автоимпорт CFMod/);
  assert.equal(AUTO_MARKER, "[CFMod:автоимпорт]");
});

test("append использует отдельный глагол, но тот же маркер", () => {
  const text = buildAutoComment({ action: "append", orderNum: "2644-01709" });
  assert.match(text, /Добавлены позиции по заказу №2644-01709/);
  assert.equal(hasAutoMarker(text), true);
});

test("существующий пользовательский комментарий сохраняется", () => {
  const result = invoiceComment("Быстрый приход по заказу 2644-01708", {
    action: "append",
    orderNum: "2644-01708"
  });
  const lines = result.split("\n");
  assert.equal(lines.length, 2);
  assert.equal(lines[0], "Быстрый приход по заказу 2644-01708");
  assert.match(lines[1], /^\[CFMod:автоимпорт\]/);
});

test("пустой комментарий заменяется меткой без лишней пустой строки", () => {
  const opts = { action: "create", orderNum: "2644-01708", at: 1_700_000_000_000 };
  const result = invoiceComment(null, opts);
  assert.ok(!result.startsWith("\n"));
  assert.equal(result.split("\n").length, 1);
  assert.equal(invoiceComment("", opts), result);
  assert.equal(invoiceComment(undefined, opts), result);
});

test("повторное дописывание не дублирует метку и не затирает правки", () => {
  const first = invoiceComment(null, { action: "create", orderNum: "2644-01708" });
  const edited = first + "\nПроверил вручную";
  assert.equal(invoiceComment(edited, { action: "append", orderNum: "2644-01708" }), edited);
  assert.equal(invoiceComment(first, { action: "append", orderNum: "2644-01708" }), first);
});

test("метка не ломает сверку по номеру заказа в комментарии", () => {
  const orderNum = "2644-01708";
  const comment = buildAutoComment({ action: "create", orderNum, at: new Date(2026, 10, 20, 10, 0).getTime() });
  const invoices = normalizeInvoices([{
    Id: "inv-1",
    CreatedAt: "2026-11-20T10:00:00Z",
    SupplierId: "sup-1",
    Comment: comment,
    // Другое название: покрытие будет только по номеру заказа в комментарии.
    PartItems: [{ Id: "pi-1", Part: { Name: "Другая деталь" }, PurchasePrice: 100 }]
  }], "sup-1");
  const result = reconcile([{
    num: orderNum,
    date: "20.11.2026",
    items: [{ name: "Шланг", qty: 1, price: 100 }]
  }], invoices, { windowBeforeDays: 1, windowAfterDays: 1 });

  assert.equal(result.rows[0].matchedBy, "comment");
  assert.equal(result.rows[0].invoiceComment, comment);
});

test("модуль закупки помечает оба пути — создание и дописывание", () => {
  const serialize = read("../background/order-serialize.js");
  const background = read("../background/reconcile.js");
  assert.match(serialize, /import \{ buildAutoComment, invoiceComment \} from "\.\.\/shared\/invoice-comment\.js"/);
  assert.match(serialize, /Comment: buildAutoComment\(\{ \.\.\.meta, action: "create" \}\)/);
  assert.match(serialize, /body\.Comment = invoiceComment\(invoice\.Comment, \{ \.\.\.meta, action: "append" \}\)/);
  assert.match(background, /appendItemsToInvoice\(token, update\.invoiceId, entries, scId, \{[\s\S]*?orderNum: update\.orderNum/);
  assert.match(background, /meta: \{ orderNum: create\.orderNum, supplierLabel: supplier\.label \}/);
});
