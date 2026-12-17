// Слой хранения модулей: namespace, наследование старых ключей и задачи.
// Запуск: node --test tests/storage-layer.test.mjs

import test from "node:test";
import assert from "node:assert/strict";

import {
  createMemoryBackend,
  createStorageLayer,
  createChromeBackend
} from "../core/storage.js";

const layer = (initial = {}) => createStorageLayer({ backend: createMemoryBackend(initial) });

test("namespace модуля изолирован: сосед не видит и не перезаписывает чужие ключи", async () => {
  const storage = layer();
  const one = storage.scope("one");
  const two = storage.scope("two");

  await one.set("settings", { theme: "dark" });
  await two.set("settings", { theme: "light" });

  assert.deepEqual(await one.get("settings"), { theme: "dark" });
  assert.deepEqual(await two.get("settings"), { theme: "light" });
  assert.deepEqual(await one.keys(), ["settings"]);
  assert.deepEqual(await two.keys(), ["settings"]);
  assert.deepEqual(await storage.namespaces().then((rows) => rows.sort()), ["one", "two"]);

  await one.clear();
  assert.deepEqual(await one.snapshot(), {});
  assert.deepEqual(await two.get("settings"), { theme: "light" });
});

test("старый плоский ключ подхватывается один раз и переносится в namespace", async () => {
  const backend = createMemoryBackend({ todoState: { tasks: [{ id: "t1" }] } });
  const storage = createStorageLayer({ backend });
  const todo = storage.scope("todo", { legacyKeys: { state: "todoState" } });
  const other = storage.scope("other", { legacyKeys: { state: "todoState" } });

  assert.deepEqual(await todo.get("state"), { tasks: [{ id: "t1" }] });
  assert.deepEqual(await todo.keys(), ["state"]);

  // Первое чтение переносит значение в namespace, плоский ключ остаётся на месте.
  assert.deepEqual(backend.dump().todoState, { tasks: [{ id: "t1" }] });
  assert.deepEqual(backend.dump()["cfmod.todo.state"], { tasks: [{ id: "t1" }] });

  await todo.set("state", { tasks: [] });
  assert.deepEqual(await todo.get("state"), { tasks: [] });
  // Сосед с тем же legacy-ключом читает свою копию, а не значение чужого модуля.
  assert.deepEqual(await other.get("state"), { tasks: [{ id: "t1" }] });
});

test("get с fallback не пишет в хранилище", async () => {
  const backend = createMemoryBackend();
  const storage = createStorageLayer({ backend });
  const scope = storage.scope("mod");

  assert.deepEqual(await scope.get("missing", { a: 1 }), { a: 1 });
  assert.deepEqual(backend.dump(), {});
});

test("задачи: upsert по id, ревизия растёт, remove и clear работают", async () => {
  const storage = layer();
  const scope = storage.scope("todo");

  assert.deepEqual(await scope.tasks.list(), []);
  assert.equal(await scope.tasks.revision(), 0);

  const first = await scope.tasks.upsert({ id: "a", title: "Первая" });
  assert.equal(first.revision, 1);
  assert.deepEqual(first.task, { id: "a", title: "Первая" });

  const generated = await scope.tasks.upsert({ title: "Без id" });
  assert.equal(generated.revision, 2);
  assert.ok(generated.task.id);

  const updated = await scope.tasks.upsert({ id: "a", title: "Вторая" });
  assert.equal(updated.revision, 3);
  assert.deepEqual(await scope.tasks.list(), [
    { id: "a", title: "Вторая" },
    { id: generated.task.id, title: "Без id" }
  ]);

  assert.deepEqual(await scope.tasks.remove("missing"), { removed: false, revision: 3 });
  assert.deepEqual(await scope.tasks.remove("a"), { removed: true, revision: 4 });

  const replaced = await scope.tasks.replace([{ id: "x" }]);
  assert.equal(replaced.revision, 5);
  assert.deepEqual(await scope.tasks.list(), [{ id: "x" }]);

  const cleared = await scope.tasks.clear();
  assert.equal(cleared.revision, 6);
  assert.deepEqual(await scope.tasks.list(), []);
});

test("задачи хранятся в namespace и не смешиваются между модулями", async () => {
  const storage = layer();
  const one = storage.scope("one");
  const two = storage.scope("two");

  await one.tasks.upsert({ id: "1", title: "Модуль один" });
  assert.deepEqual(await two.tasks.list(), []);
  assert.equal(await two.tasks.revision(), 0);
});

test("недопустимые ключи и не-JSON значения отклоняются до записи", async () => {
  const backend = createMemoryBackend();
  const storage = createStorageLayer({ backend });
  const scope = storage.scope("mod");

  await assert.rejects(() => scope.set("bad key", 1), /Недопустимый ключ/);
  await assert.rejects(() => scope.set("ok", undefined), /недопустимый тип/);
  await assert.rejects(() => scope.set("ok", () => {}), /недопустимый тип/);
  await assert.rejects(() => scope.set("ok", Number.NaN), /конечным/);
  await assert.rejects(() => scope.tasks.replace("нет"), /ожидается массив/);
  await assert.rejects(() => scope.tasks.upsert("нет"), /ожидается объект/);
  assert.deepEqual(backend.dump(), {});
});

test("подписка отдаёт только изменения своего namespace и отписывается", async () => {
  const storage = layer();
  const one = storage.scope("one");
  const two = storage.scope("two");
  const seen = [];

  const off = one.subscribe((changes) => seen.push(changes));
  await two.set("other", 1);
  await one.set("own", 2);
  off();
  await one.set("late", 3);

  assert.deepEqual(seen, [{ own: { oldValue: undefined, newValue: 2 } }]);
});

test("память модуля эфемерна и не попадает в backend", async () => {
  const backend = createMemoryBackend();
  const storage = createStorageLayer({ backend });
  const scope = storage.scope("mod");

  scope.memory.set("cursor", 10);
  assert.equal(scope.memory.get("cursor"), 10);
  assert.equal(scope.memory.has("cursor"), true);
  assert.deepEqual(backend.dump(), {});

  scope.memory.delete("cursor");
  assert.equal(scope.memory.get("cursor"), undefined);
});

test("снимок и keys не отдают ключи соседних namespace", async () => {
  const storage = layer({
    "cfmod.one.a": 1,
    "cfmod.one.b": 2,
    "cfmod.two.c": 3,
    plain: 4
  });
  assert.deepEqual(await storage.scope("one").snapshot(), { a: 1, b: 2 });
  assert.deepEqual(await storage.scope("one").keys(), ["a", "b"]);
  assert.deepEqual(await storage.scope("two").snapshot(), { c: 3 });
});

test("createChromeBackend работает с chrome.storage.local без глобала chrome", async () => {
  const memory = createMemoryBackend({ settings: { a: 1 } });
  const backend = createChromeBackend(memory);
  assert.deepEqual(await backend.get(["settings"]), { settings: { a: 1 } });
  await backend.set({ b: 2 });
  assert.deepEqual(await backend.get(null), { settings: { a: 1 }, b: 2 });
});
