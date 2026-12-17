// Индекс заказов для поиска НЕ должен наследовать окно автоматики статусов:
// старый заказ (например, №01818) обязан находиться по номеру в планере.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  pushOrdersIndex,
  fetchOrdersForAutomation,
  ORDERS_INDEX_MAX,
  INDEX_ORDER_SELECT
} from "../background/orders.js";

const ROOT = new URL("../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, ROOT), "utf8");
const bg = read("background/orders.js");

test("индекс заказов запрошен без фильтра по дате и с увеличенным лимитом", () => {
  assert.ok(bg.includes("const ORDERS_INDEX_MAX = 5000;"), "лимит индекса увеличен");
  const pushAt = bg.indexOf("async function pushOrdersIndex()");
  assert.ok(pushAt > 0, "функция индекса найдена");

  const pushBody = bg.slice(pushAt, bg.indexOf("async function fetchOrderTransfersFromLogs", pushAt));
  assert.ok(pushBody.includes("{ recentOnly: false }"), "индекс явно отключает окно дат");
  assert.ok(pushBody.includes("ORDERS_INDEX_MAX"), "индекс использует свой лимит");
  assert.ok(
    pushBody.includes("statusChangedAt: toIso(row && row.StatusChangedDatetime) || null"),
    "заказ без даты смены статуса отправляется с null, а не с пустой строкой"
  );
});

test("окно 3 месяцев остаётся только в автоматике статусов", () => {
  const fnAt = bg.indexOf("async function fetchOrdersForAutomation(");
  assert.ok(fnAt > 0);
  const fnBody = bg.slice(fnAt, bg.indexOf("async function promptOutsourcerForOrder", fnAt));
  assert.ok(fnBody.includes("{ recentOnly = true } = {}"), "по умолчанию окно включено");
  assert.ok(fnBody.includes("if (recentOnly)"), "фильтр по дате условный");
  assert.ok(fnBody.includes("StatusChangedDatetime ge ${since}"), "фильтр живёт внутри условия");
  assert.ok(fnBody.includes('orderby: "StatusChangedDatetime desc"'), "свежие заказы первыми");

  const watchAt = bg.indexOf("async function watchOrderStatuses()");
  const watchBody = bg.slice(watchAt, bg.indexOf("async function loadOrdersIndexDictionaries", watchAt));
  assert.ok(!watchBody.includes("recentOnly: false"), "автоматика не отключает окно");
});
