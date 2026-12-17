import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { createStore } from "../src/storage.js";
import { createTodoService } from "../src/todo.js";
import { tempDir } from "./helpers.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const START = Date.parse("2026-01-01T00:00:00.000Z");

async function setup(t) {
  const dir = await tempDir(t);
  const store = await createStore({ file: path.join(dir, "state.json") });
  const clock = { ms: START };
  const todo = createTodoService({ store, now: () => clock.ms });
  return { store, todo, clock };
}

test("готовые и отменённые задачи удаляются через сутки", async (t) => {
  const { todo, clock } = await setup(t);
  const done = await todo.createTask({ title: "Готово", status: "done" });
  const cancelled = await todo.createTask({ title: "Отменено", status: "cancelled" });
  const active = await todo.createTask({ title: "В работе", status: "in_progress" });

  clock.ms += DAY_MS - 1;
  const beforeTtl = await todo.listTasks();
  assert.equal(beforeTtl.tasks.length, 3);

  clock.ms += 1;
  const afterTtl = await todo.listTasks();
  assert.deepEqual(
    afterTtl.tasks.map((task) => task.id),
    [active.task.id]
  );

  // Удаление уходит в sync tombstone: клиент тоже убирает задачу.
  const sync = await todo.getSync({ since: 0 });
  const tombstones = sync.tasks
    .filter((task) => task.deleted)
    .map((task) => task.id)
    .sort();
  assert.deepEqual(tombstones, [done.task.id, cancelled.task.id].sort());
});

test("свежая готовая задача остаётся, срок считается от updatedAt", async (t) => {
  const { todo, clock } = await setup(t);
  clock.ms += 10 * DAY_MS;
  const task = await todo.createTask({ title: "Только что готово", status: "done" });

  clock.ms += DAY_MS - 1000;
  const listed = await todo.listTasks();
  assert.deepEqual(
    listed.tasks.map((item) => item.id),
    [task.task.id]
  );
});

test("POST /api/sync тоже запускает автоочистку", async (t) => {
  const { todo, clock } = await setup(t);
  const done = await todo.createTask({ title: "Готово", status: "done" });

  clock.ms += DAY_MS + 1;
  const response = await todo.postSync({ changes: [], since: 0 });
  const tombstone = response.tasks.find((task) => task.id === done.task.id);
  assert.equal(tombstone.deleted, true);
});
