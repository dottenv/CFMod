// Первичная отправка локальных задач в remote-канал.
// Задачи, созданные до включения синхронизации, не имеют записей в outbox:
// без отдельного шага они навсегда оставались только в расширении.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../background/remote.js", import.meta.url), "utf8");

function ensureBlock() {
  const start = source.indexOf("async function ensureRemoteSync");
  const end = source.indexOf("function remoteChangeForTask", start);
  assert.ok(start > 0 && end > start, "не найден ensureRemoteSync");
  return source.slice(start, end);
}

test("после pull все локальные задачи отправляются один раз", () => {
  const block = ensureBlock();
  assert.match(source, /async function pushAllLocalTasks/);
  assert.match(source, /initialPushDone/);
  assert.ok(
    block.indexOf("await pullRemoteTasks()") < block.indexOf("pushAllLocalTasks()"),
    "push всех задач должен идти после pull"
  );
  assert.match(block, /if \(!current\.initialPushDone && pulled\.ok !== false\)/);
  assert.match(block, /initialPushDone: true/);
});

test("первичная отправка ставит задачи в outbox и дожимает все батчи", () => {
  const start = source.indexOf("async function pushAllLocalTasks");
  const end = source.indexOf("async function ensureRemoteSync", start);
  const block = source.slice(start, end);
  assert.match(block, /remoteChangeForTask\(task, "upsert"\)/);
  assert.match(block, /enqueueRemoteChanges/);
  assert.match(block, /await flushRemotePush\(\)/);
  assert.match(block, /!next\.changes\.length/);
});
