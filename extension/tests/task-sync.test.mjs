// Тесты скрытых маркеров задач CFMod Todo (node:test, без chrome и сети).
// Запуск: node --test crmfix-extension/tests/task-sync.test.mjs

import test from "node:test";
import assert from "node:assert/strict";

import {
  TASK_MARKER_START,
  TASK_MARKER_END,
  hashString,
  makeTaskRecord,
  encodeTaskMarker,
  decodeTaskMarkers,
  stripTaskMarkers,
  mergeTaskRecords
} from "../shared/todo/sync-marker.js";
import { hashString as planHashString } from "../shared/todo/plan.js";

const T1 = "2026-11-18T10:00:00.000Z";
const T2 = "2026-11-19T12:30:00.000Z";

function baseTask(patch = {}) {
  return {
    id: "task-1",
    title: "Прозвонить клиента",
    notes: "Секретная заметка с ФИО Иванов Иван",
    status: "in_progress",
    priority: "high",
    dueAt: "2026-11-20T10:00:00.000Z",
    checklist: [{ id: "cl-1", text: "Позвонить", done: false }],
    orderRef: { num: "123-456", id: "id-1", href: "/orders/id-1" },
    updatedAt: T1,
    ...patch
  };
}

test("hashString совпадает с FNV-1a из plan.js", () => {
  for (const value of ["", "abc", "заказ №123", null, undefined, 12345]) {
    assert.equal(hashString(value), planHashString(value));
  }
});

test("encode/decode маркера: точный формат и round-trip", () => {
  const record = {
    hash: "k3x9ab",
    orderNum: "123-456",
    sc: "sc-1",
    updatedAt: T2,
    status: "done",
    priority: "low",
    dueAt: null
  };
  const marker = encodeTaskMarker(record);
  assert.ok(marker.startsWith(TASK_MARKER_START));
  assert.ok(marker.endsWith(TASK_MARKER_END));
  const json = marker.slice(TASK_MARKER_START.length, -TASK_MARKER_END.length);
  assert.deepEqual(Object.keys(JSON.parse(json)), [
    "v", "h", "orderNum", "sc", "updatedAt", "status", "priority", "dueAt"
  ]);
  assert.equal(JSON.parse(json).v, 1);
  assert.deepEqual(decodeTaskMarkers(`префикс ${marker} суффикс`), [record]);
});

test("в маркере нет title/notes/ФИО и других лишних полей", () => {
  const record = makeTaskRecord(baseTask(), { serviceCenterId: "sc-1" });
  const marker = encodeTaskMarker({ ...record, title: "Прозвонить клиента", notes: "Секрет", FIO: "Иванов Иван", checklist: [1] });
  const lower = marker.toLowerCase();
  for (const forbidden of ["прозвонить", "секрет", "иванов", "checklist", "title", "notes", "fio"]) {
    assert.equal(lower.includes(forbidden), false, `маркер не должен содержать ${forbidden}`);
  }
  assert.deepEqual(Object.keys(JSON.parse(marker.slice(TASK_MARKER_START.length, -TASK_MARKER_END.length))), [
    "v", "h", "orderNum", "sc", "updatedAt", "status", "priority", "dueAt"
  ]);
});

test("makeTaskRecord: хеш канонического payload, sc и null без заказа", () => {
  const record = makeTaskRecord(baseTask(), { serviceCenterId: "sc-1" });
  assert.equal(record.orderNum, "123-456");
  assert.equal(record.sc, "sc-1");
  assert.equal(record.updatedAt, T1);
  assert.equal(record.status, "in_progress");
  assert.equal(record.priority, "high");
  assert.equal(record.dueAt, "2026-11-20T10:00:00.000Z");
  assert.equal(typeof record.hash, "string");
  assert.ok(record.hash.length > 0);

  const same = makeTaskRecord(baseTask(), { serviceCenterId: "sc-2" });
  assert.equal(same.hash, record.hash, "хеш не должен зависеть от СЦ");

  const changed = makeTaskRecord(baseTask({ title: "Другой заголовок" }), { serviceCenterId: "sc-1" });
  assert.notEqual(changed.hash, record.hash, "изменение заголовка меняет хеш");

  assert.equal(makeTaskRecord(baseTask({ orderRef: null }), { serviceCenterId: "sc-1" }), null);
});

test("смена статуса меняет updatedAt записи, но не хеш", () => {
  // Хеш не включает служебные атрибуты — свежесть определяется временем.
  const before = makeTaskRecord(baseTask({ status: "todo", updatedAt: T1 }), { serviceCenterId: "sc-1" });
  const after = makeTaskRecord(baseTask({ status: "done", updatedAt: T2 }), { serviceCenterId: "sc-1" });
  assert.equal(after.hash, before.hash);
  assert.equal(after.status, "done");
  assert.equal(after.updatedAt, T2);
  assert.notEqual(JSON.parse(encodeTaskMarker(after).slice(TASK_MARKER_START.length, -TASK_MARKER_END.length)).status, before.status);
});

test("stripTaskMarkers вырезает все маркеры и сохраняет обычный текст", () => {
  const a = encodeTaskMarker(makeTaskRecord(baseTask(), { serviceCenterId: "sc-1" }));
  const b = encodeTaskMarker(makeTaskRecord(baseTask({ id: "task-2" }), { serviceCenterId: "sc-2" }));
  const text = `Обычный комментарий ${a} между ${b} и снова текст`;
  assert.equal(stripTaskMarkers(text), "Обычный комментарий между и снова текст");
  assert.equal(stripTaskMarkers("просто комментарий"), "просто комментарий");
});

test("mergeTaskRecords дедуплицирует по hash + sc", () => {
  const a = makeTaskRecord(baseTask(), { serviceCenterId: "sc-1" });
  const b = { ...a }; // тот же hash и sc
  const otherSc = { ...a, sc: "sc-2" };
  const otherHash = { ...a, hash: "другой-хеш" };

  assert.equal(mergeTaskRecords([a, b]).length, 1);
  const merged = mergeTaskRecords([a, otherSc, otherHash]);
  assert.equal(merged.length, 3);
  assert.deepEqual(
    merged.map((r) => r.sc).sort(),
    ["sc-1", "sc-2", "sc-1"].sort()
  );
});

test("mergeTaskRecords при конфликте берёт запись с большей updatedAt", () => {
  const old = makeTaskRecord(baseTask({ status: "todo" }), { serviceCenterId: "sc-1" });
  const fresh = { ...old, updatedAt: T2, status: "done", priority: "low" };
  const merged = mergeTaskRecords([old], [fresh]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].status, "done");
  assert.equal(merged[0].priority, "low");
  assert.equal(merged[0].updatedAt, T2);

  // Порядок аргументов не важен: побеждает дата, а не позиция в списке.
  const reversed = mergeTaskRecords([fresh], [old]);
  assert.equal(reversed[0].status, "done");
});

test("decodeTaskMarkers пропускает повреждённые маркеры и transfer-маркеры", () => {
  const good = encodeTaskMarker(makeTaskRecord(baseTask(), { serviceCenterId: "sc-1" }));
  const broken = `${TASK_MARKER_START}{не json}${TASK_MARKER_END}`;
  const transfer = '[crmfix-transfer:v1]{"id":"x"}[/crmfix-transfer:v1]';
  const decoded = decodeTaskMarkers(`${transfer} ${broken} ${good}`);
  assert.equal(decoded.length, 1);
  assert.equal(decoded[0].orderNum, "123-456");
});
