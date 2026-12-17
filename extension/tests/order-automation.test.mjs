// Автоматика «статус заказа → перемещения»: чистые функции без chrome API.
// Запуск: node --test tests/order-automation.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import {
  ARCHIVED_CLOSING_STATUS_PREFIXES,
  CLOSING_STATUS_IDS,
  OUTSOURCER_STATUS_ID,
  OUTSOURCER_STATUS_NAME,
  TRANSFER_ARRIVED_TO_SC_ID,
  TRANSFER_TO_SC_ID,
  buildWatchEntry,
  closingTransitionStarted,
  hasOutsourcerTransfer,
  isClosingStatus,
  isOutsourcerStatus,
  isPromptDue,
  missingTransferKinds,
  needsOutsourcerPrompt,
  normalizeWatchMap,
  statusIdOf,
  statusNameOf,
  transferKind
} from "../shared/order-automation.js";
import {
  crmStartCall,
  crmEndCall,
  addTransfer,
  getTransferHistory,
  promptOutsourcerForOrder,
  watchOrderStatuses,
  pushOrdersIndex,
  resolveOrderIdByNumber,
  writeTaskSyncMarker,
  syncTaskRecordsFromLogs
} from "../background/orders.js";

const CLOSED = CLOSING_STATUS_IDS[0];
const TILDE_CLOSED = CLOSING_STATUS_IDS[1];
const ISSUED = CLOSING_STATUS_IDS[2];
const POSTPONED = CLOSING_STATUS_IDS[3];

test("закрывающие статусы заданы явными id, а не только TypeId", () => {
  assert.equal(CLOSING_STATUS_IDS.length, 4);
  assert.ok(CLOSING_STATUS_IDS.includes(POSTPONED));
  assert.equal(ARCHIVED_CLOSING_STATUS_PREFIXES.length, 5);
  assert.ok(isClosingStatus(CLOSED));
  assert.ok(isClosingStatus(TILDE_CLOSED));
  assert.ok(isClosingStatus(ISSUED));
  assert.ok(isClosingStatus(POSTPONED));
  assert.ok(isClosingStatus(ARCHIVED_CLOSING_STATUS_PREFIXES[0] + "cb56-11e5-adbc-00155d464501"));
  // TypeId — дополнительный сигнал, но решающий id.
  assert.equal(isClosingStatus({ OrderStatusId: POSTPONED, TypeId: "Отложенный" }), true);
  assert.equal(isClosingStatus({ OrderStatusId: "unknown-id", TypeId: "Закрыт" }), true);
  assert.equal(isClosingStatus({ OrderStatusId: OUTSOURCER_STATUS_ID, TypeId: "НаИсполнении" }), false);
  // Противоречивый TypeId не перебивает известный id.
  assert.equal(isClosingStatus({ OrderStatusId: OUTSOURCER_STATUS_ID, TypeId: "Закрыт" }), false);
  assert.equal(isClosingStatus(""), false);
  assert.equal(isClosingStatus(null), false);
});

test("«Отложен без ремонта» запускает ту же автоматику: оба отсутствующих перемещения", () => {
  const row = { OrderStatusId: POSTPONED, TypeId: "Отложенный", Name: "Отложен без ремонта" };
  assert.equal(isClosingStatus(row), true);
  assert.equal(closingTransitionStarted(OUTSOURCER_STATUS_ID, row), true);
  assert.deepEqual(missingTransferKinds([]), ["sent", "arrived"]);
  assert.deepEqual(missingTransferKinds([
    { toId: TRANSFER_TO_SC_ID, toName: "Отправлен в СЦ" }
  ]), ["arrived"]);
  // Повторное чтение истории после первой записи не должно дублировать «Отправлен в СЦ».
  assert.deepEqual(missingTransferKinds([
    { toId: TRANSFER_TO_SC_ID }, { toId: TRANSFER_ARRIVED_TO_SC_ID }
  ]), []);
});

test("статус извлекается из строки и из строки OData", () => {
  assert.equal(statusIdOf("  " + CLOSED + " "), CLOSED);
  assert.equal(statusIdOf({ OrderStatusId: CLOSED, Name: "Закрыт" }), CLOSED);
  assert.equal(statusIdOf({ Status: { Id: CLOSED } }), CLOSED);
  assert.equal(statusNameOf({ Name: "Закрыт", TypeId: "Закрыт" }), "Закрыт");
  assert.equal(statusNameOf(POSTPONED), "Отложен без ремонта");
  assert.equal(statusNameOf(OUTSOURCER_STATUS_ID), OUTSOURCER_STATUS_NAME);
});

test("аутсорсер в работе: id и название, но не один TypeId", () => {
  assert.equal(isOutsourcerStatus(OUTSOURCER_STATUS_ID), true);
  assert.equal(isOutsourcerStatus({ OrderStatusId: OUTSOURCER_STATUS_ID, TypeId: "НаИсполнении" }), true);
  assert.equal(isOutsourcerStatus({ Name: " Аутсорсер в работе " }), true);
  assert.equal(isOutsourcerStatus({ TypeId: "НаИсполнении" }), false);
  assert.equal(isOutsourcerStatus(CLOSED), false);
  assert.equal(isOutsourcerStatus({ OrderStatusId: CLOSED, Name: OUTSOURCER_STATUS_NAME }), false);
});

test("история: типы записей и запрос выбора аутсорсера", () => {
  assert.equal(transferKind({ toId: TRANSFER_TO_SC_ID }), "sent");
  assert.equal(transferKind({ toId: TRANSFER_ARRIVED_TO_SC_ID }), "arrived");
  assert.equal(transferKind({ toId: "outsourcer-1" }), "outsourcer");
  assert.equal(transferKind({ toId: "" }), "");

  const scOnly = [{ toId: TRANSFER_TO_SC_ID }, { toId: TRANSFER_ARRIVED_TO_SC_ID }];
  assert.equal(hasOutsourcerTransfer(scOnly), false);
  assert.equal(needsOutsourcerPrompt(OUTSOURCER_STATUS_ID, scOnly, null), true);
  assert.equal(needsOutsourcerPrompt(OUTSOURCER_STATUS_ID, scOnly, "outsourcer-1"), true);
  assert.equal(needsOutsourcerPrompt(CLOSED, scOnly, null), false);

  const withOutsourcer = [...scOnly, { toId: "outsourcer-1", toName: "Сервис" }];
  assert.equal(hasOutsourcerTransfer(withOutsourcer), true);
  assert.equal(hasOutsourcerTransfer(withOutsourcer, "outsourcer-1"), true);
  assert.equal(hasOutsourcerTransfer(withOutsourcer, "outsourcer-2"), false);
  assert.equal(needsOutsourcerPrompt(OUTSOURCER_STATUS_ID, withOutsourcer, null), false);
  assert.equal(needsOutsourcerPrompt(OUTSOURCER_STATUS_ID, withOutsourcer, "outsourcer-2"), true);
});

test("переход в закрытый статус: первая фиксация, смена и повтор", () => {
  assert.equal(closingTransitionStarted(null, CLOSED), true);
  assert.equal(closingTransitionStarted(OUTSOURCER_STATUS_ID, CLOSED), true);
  assert.equal(closingTransitionStarted(OUTSOURCER_STATUS_ID, POSTPONED), true);
  assert.equal(closingTransitionStarted(CLOSED, TILDE_CLOSED), false);
  assert.equal(closingTransitionStarted(TILDE_CLOSED, CLOSED), false);
  assert.equal(closingTransitionStarted(CLOSED, OUTSOURCER_STATUS_ID), false);
});

test("запрос аутсорсера не чаще одного раза в сутки", () => {
  const now = Date.parse("2030-01-02T12:00:00.000Z");
  assert.equal(isPromptDue("", now), true);
  assert.equal(isPromptDue("мусор", now), true);
  assert.equal(isPromptDue("2030-01-01T12:00:00.000Z", now), true);
  assert.equal(isPromptDue("2030-01-01T12:00:01.000Z", now), false);
  assert.equal(isPromptDue(Date.parse("2030-01-02T11:59:59.000Z"), now), false);
});

test("карта наблюдения и метка времени из OData", () => {
  const now = () => Date.parse("2030-01-01T00:00:00.000Z");
  const entry = buildWatchEntry({
    OrderStatusId: POSTPONED,
    StatusChangedDatetime: "2026-11-20T10:11:12+03:00"
  }, now);
  assert.equal(entry.statusId, POSTPONED);
  assert.equal(entry.at, "2026-11-20T07:11:12.000Z");
  assert.equal(buildWatchEntry({ OrderStatusId: CLOSED, StatusChangedDatetime: "мусор" }, now).at,
    "2030-01-01T00:00:00.000Z");

  const map = normalizeWatchMap({
    [CLOSED]: { statusId: CLOSED, at: "x" },
    "": { statusId: CLOSED },
    bad: "string"
  });
  assert.deepEqual(Object.keys(map), [CLOSED]);
  assert.deepEqual(normalizeWatchMap(null), {});
});
