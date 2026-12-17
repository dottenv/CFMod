// Окно автоматики и попап выбора аутсорсера: старые заказы не трогаем,
// выбранный аутсорсер закрывает модалку и запоминается.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  ORDER_WATCH_LOOKBACK_MS,
  isRecentStatusChange
} from "../shared/order-automation.js";

const ROOT = new URL("../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, ROOT), "utf8");
const bg = read("background/messages.js");
const ordersBg = read("background/orders.js");
const orders = read("content/orders.js");

const NOW = Date.parse("2030-06-01T00:00:00.000Z");
const iso = (daysAgo) => new Date(NOW - daysAgo * 24 * 60 * 60 * 1000).toISOString();

test("окно автоматики — 3 месяца: свежие статусы берём, старые и битые пропускаем", () => {
  assert.equal(ORDER_WATCH_LOOKBACK_MS, 90 * 24 * 60 * 60 * 1000);
  assert.equal(isRecentStatusChange({ StatusChangedDatetime: iso(60) }, NOW), true);
  assert.equal(isRecentStatusChange({ StatusChangedDatetime: iso(89) }, NOW), true);
  assert.equal(isRecentStatusChange({ StatusChangedDatetime: iso(91) }, NOW), false);
  assert.equal(isRecentStatusChange({ statusChangedAt: iso(30) }, NOW), true);
  assert.equal(isRecentStatusChange({ StatusChangedDatetime: "мусор" }, NOW), false);
  assert.equal(isRecentStatusChange({}, NOW), false);
  assert.equal(isRecentStatusChange(null, NOW), false);
  // Явно заданное окно имеет приоритет над значением по умолчанию.
  assert.equal(isRecentStatusChange({ StatusChangedDatetime: iso(40) }, NOW, 30 * 24 * 60 * 60 * 1000), false);
});

test("OData-запрос автоматики ограничен датой и берёт свежие статусы первыми", () => {
  assert.ok(ordersBg.includes("ORDER_WATCH_LOOKBACK_MS"), "окно определено в модуле заказов");
  assert.ok(ordersBg.includes("StatusChangedDatetime ge ${since}"), "фильтр по дате в OData");
  assert.ok(ordersBg.includes('orderby: "StatusChangedDatetime desc"'), "сначала свежие заказы");
  assert.ok(ordersBg.includes("if (!isRecentStatusChange(row)) continue;"), "вторая проверка в цикле");
});

test("выбор аутсорсера закрывает попап и сохраняется в карте заказов", () => {
  const chooseStart = orders.indexOf('action.dataset.act !== "choose"');
  assert.ok(chooseStart > 0, "обработчик выбора найден");
  const sendStart = orders.indexOf('type: "OUTSOURCER_TRANSFER_PICK"', chooseStart);
  const closeAt = orders.indexOf("closeOutsourcerModal()", chooseStart);
  assert.ok(closeAt > chooseStart && closeAt < sendStart,
    "попап закрывается до отправки выбора, а не после неё");
  assert.ok(orders.slice(chooseStart, sendStart + 700).includes("catch ("),
    "ошибка отправки не оставляет открытый попап без сообщения");

  const handlerStart = bg.indexOf('case "OUTSOURCER_TRANSFER_PICK"');
  const handlerEnd = bg.indexOf('case "GET_OUTSOURCER_MAP"', handlerStart);
  assert.ok(handlerStart > 0 && handlerEnd > handlerStart, "обработчик выбора найден");
  const handler = bg.slice(handlerStart, handlerEnd);
  assert.ok(handler.includes("map[orderId] = toId"), "выбранный аутсорсер запоминается");
  assert.ok(ordersBg.includes("!chosenOutsourcer"), "выбор блокирует повторный запрос");
  assert.ok(ordersBg.includes("needsOutsourcerPrompt(statusId, local, null)"),
    "при отсутствии выбора проверяем историю перемещений");
});
