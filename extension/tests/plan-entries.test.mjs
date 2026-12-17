// Сканер план-графика: одна запись /odata/enrollments = одна задача планера.
import test from "node:test";
import assert from "node:assert/strict";
import {
  makeEnrollmentTask, makeEnrollmentTasks, isLegacyPlanTask, hashString
} from "../shared/todo/plan-entries.js";
import { validateTask } from "../shared/todo/validation.js";

const SC = "84aacdc2-1211-11f1-81e7-005056011ef2";
const NOW = Date.parse("2026-11-19T12:00:00.000Z");

function enrollment(overrides = {}) {
  return {
    Id: "3be141f2-eb54-4a9e-8729-15e21bf73c4d",
    ServiceCenterId: SC,
    CustomerName: "Волчонок",
    CustomerPhone: "*******3678",
    DateBegin: "2026-11-20T13:00:00Z",
    DateEnd: "2026-11-20T13:30:00Z",
    Model: { Name: "iPhone 15" },
    Service: { Name: "Диагностика (бесплатно)" },
    Target: { Name: "Ремонт" },
    Color: null,
    User: { Name: "Стажер СС 1" },
    Confirmed: false,
    IsWarranted: false,
    Comment: null,
    Type: "Salebot",
    ...overrides
  };
}

test("отметки «Придет» и «Пришел» не создают задачу в планере", () => {
  for (const marks of [
    { IsNotCame: "Придет" },
    { IsCame: "Приш." },
    { IsCame: "Пришел" }
  ]) {
    assert.equal(makeEnrollmentTask(enrollment(marks), { serviceCenterId: SC, now: NOW }), null, JSON.stringify(marks));
  }
  // «Не придет» и пустые отметки по-прежнему требуют обзвона.
  assert.ok(makeEnrollmentTask(enrollment({ IsNotCame: "Не придет" }), { serviceCenterId: SC, now: NOW }));
  assert.ok(makeEnrollmentTask(enrollment({ IsCame: "", IsNotCame: "" }), { serviceCenterId: SC, now: NOW }));
});

test("запись плана превращается в отдельную задачу с данными из плана", () => {
  const task = makeEnrollmentTask(enrollment(), { serviceCenterId: SC, now: NOW });
  assert.ok(task);
  assert.equal(task.kind, "system");
  assert.equal(task.source, "plan-graph");
  assert.equal(task.status, "todo");
  assert.equal(task.title, "Волчонок · iPhone 15 · Диагностика (бесплатно)");
  assert.equal(task.dueAt, "2026-11-20T13:00:00.000Z");
  assert.match(task.notes, /Запись из плана-графика CrmFix/);
  assert.match(task.notes, /Клиент: Волчонок/);
  assert.match(task.notes, /Телефон: \*{7}3678/);
  assert.match(task.notes, /Устройство: iPhone 15/);
  assert.match(task.notes, /Работа: Диагностика \(бесплатно\)/);
  assert.match(task.notes, /Цель записи: Ремонт/);
  assert.match(task.notes, /Мастер: Стажер СС 1/);
  assert.match(task.notes, /Подтверждено: нет/);
  assert.match(task.notes, /crmfix\.ru\/schedule/);
  assert.equal(validateTask(task), null);
});

test("стабильный id и callRef для реального звонка", () => {
  const a = makeEnrollmentTask(enrollment(), { serviceCenterId: SC, now: NOW });
  const b = makeEnrollmentTask(enrollment(), { serviceCenterId: SC, now: NOW + 60_000 });
  assert.equal(a.id, b.id);
  assert.equal(a.planKey, b.planKey);
  assert.deepEqual(a.callRef, {
    entityId: "3be141f2-eb54-4a9e-8729-15e21bf73c4d",
    entityType: "Enrollment",
    phone: "*******3678",
    customerName: "Волчонок"
  });
});

test("неподтверждённая и ближайшая запись получает высокий приоритет", () => {
  const unconfirmed = makeEnrollmentTask(enrollment(), { serviceCenterId: SC, now: NOW });
  const confirmed = makeEnrollmentTask(enrollment({ Confirmed: true }), { serviceCenterId: SC, now: NOW });
  assert.equal(unconfirmed.priority, "high"); // неподтвержденная
  assert.equal(confirmed.priority, "normal"); // подтверждена и дальше 24 ч

  const later = makeEnrollmentTask(
    enrollment({ Confirmed: true, DateBegin: "2026-12-10T13:00:00Z", DateEnd: "2026-12-10T13:30:00Z" }),
    { serviceCenterId: SC, now: NOW }
  );
  assert.equal(later.priority, "normal");
});

test("несколько записей — несколько задач, без дублей", () => {
  const rows = [
    enrollment(),
    enrollment({ Id: "b376f2a4-4c5b-4521-b1e5-6e759dfe6046", CustomerName: "Илья" }),
    enrollment() // дубль
  ];
  const tasks = makeEnrollmentTasks(rows, { serviceCenterId: SC, now: NOW });
  assert.equal(tasks.length, 2);
  assert.notEqual(tasks[0].id, tasks[1].id);
  assert.equal(tasks[1].title.startsWith("Илья"), true);
});

test("запись без Id пропускается", () => {
  assert.equal(makeEnrollmentTask({}, { now: NOW }), null);
  assert.deepEqual(makeEnrollmentTasks([{}, null], { now: NOW }), []);
});

test("старая aggregate-задача опознаётся для удаления", () => {
  assert.equal(isLegacyPlanTask({
    source: "plan-graph", title: "Прозвонить план-график", id: `plan-graph-${hashString(SC)}`
  }), true);
  assert.equal(isLegacyPlanTask({
    source: "plan-graph", title: "Волчонок · iPhone 15", id: "enroll-abc"
  }), false);
});
