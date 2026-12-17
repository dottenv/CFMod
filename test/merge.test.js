import assert from "node:assert/strict";
import test from "node:test";
import { decideMerge, mergeChanges, normalizeChange } from "../src/merge.js";
import { listActiveTasks, listChangedTasks } from "../src/merge.js";
import { emptyDraft, makeChange, makeTask } from "./helpers.js";

test("больший updatedAt побеждает, старый изменение игнорируется", () => {
  const draft = emptyDraft();
  const first = makeChange();
  const result = mergeChanges(draft, [first]);
  assert.equal(result.applied, 1);
  assert.equal(draft.revision, 1);

  const older = makeChange({
    clientId: "client-b",
    clientUpdatedAt: "2026-01-01T00:00:02.000Z",
    task: makeTask({ title: "Устаревшая", updatedAt: "2025-01-01T00:00:00.000Z" })
  });
  const second = mergeChanges(draft, [older]);
  assert.equal(second.applied, 0);
  assert.equal(draft.revision, 1);
  assert.equal(draft.tasks["task-a"].task.title, "Проверка");
});

test("идентичное эхо и равный updatedAt с другим payload не меняют revision", () => {
  const draft = emptyDraft();
  mergeChanges(draft, [makeChange()]);

  const echo = makeChange({ clientId: "client-b" });
  assert.equal(decideMerge({
    change: normalizeChange(echo),
    current: draft.tasks["task-a"]
  }).reason, "echo");
  assert.equal(mergeChanges(draft, [echo]).applied, 0);

  const conflict = makeChange({
    clientId: "client-c",
    task: makeTask({ title: "Конкурирующая", updatedAt: "2026-01-01T00:00:00.000Z" })
  });
  assert.equal(decideMerge({
    change: normalizeChange(conflict),
    current: draft.tasks["task-a"]
  }).reason, "server-wins");
  assert.equal(mergeChanges(draft, [conflict]).applied, 0);
  assert.equal(draft.revision, 1);
});

test("идемпотентность по clientId сохраняется после чужих мутаций", () => {
  const draft = emptyDraft();
  const change = makeChange();
  assert.equal(mergeChanges(draft, [change]).applied, 1);
  mergeChanges(draft, [
    makeChange({
      clientId: "client-other",
      clientUpdatedAt: "2026-01-02T00:00:00.000Z",
      task: makeTask({ id: "task-b", updatedAt: "2026-01-02T00:00:00.000Z" })
    })
  ]);
  assert.equal(mergeChanges(draft, [change]).applied, 0);
  assert.equal(draft.revision, 2);
});

test("tombstone хранится, отдаётся в sync и скрывается в /api/tasks", () => {
  const draft = emptyDraft();
  mergeChanges(draft, [makeChange()]);
  mergeChanges(draft, [
    makeChange({
      op: "delete",
      clientId: "client-delete",
      clientUpdatedAt: "2026-01-03T00:00:00.000Z",
      task: makeTask({ updatedAt: "2026-01-03T00:00:00.000Z" })
    })
  ]);

  assert.equal(draft.tasks["task-a"].task.deleted, true);
  assert.equal(listActiveTasks(draft).length, 0);
  // Одна запись задачи перезаписывается tombstone, обновив revision.
  assert.equal(listChangedTasks(draft, 1).length, 1);
  assert.equal(listChangedTasks(draft, 0).length, 1);
  assert.equal(listChangedTasks(draft, 0)[0].deleted, true);
});

test("список изменений ограничен и отсортирован по revision", () => {
  const draft = emptyDraft();
  for (let index = 0; index < 5; index += 1) {
    mergeChanges(draft, [
      makeChange({
        clientId: `client-${index}`,
        clientUpdatedAt: `2026-01-0${index + 1}T00:00:00.000Z`,
        task: makeTask({
          id: `task-${index}`,
          updatedAt: `2026-01-0${index + 1}T00:00:00.000Z`
        })
      })
    ]);
  }
  assert.equal(draft.revision, 5);
  assert.equal(listChangedTasks(draft, 0, 2).length, 2);
  assert.equal(listChangedTasks(draft, 0, 2)[1].id, "task-1");
  assert.equal(listChangedTasks(draft, 4, 10).length, 1);
});
