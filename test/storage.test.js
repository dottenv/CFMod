import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import test from "node:test";
import { createStore } from "../src/storage.js";
import { hashValue } from "../src/util.js";
import { tempDir } from "./helpers.js";

test("mutex сериализует мутации, состояние пишется atomically и переживает рестарт", async (t) => {
  const dir = await tempDir(t);
  const file = path.join(dir, "state.json");
  const store = await createStore({ file });

  await Promise.all(
    Array.from({ length: 25 }, () =>
      store.update((draft) => {
        draft.revision += 1;
      })
    )
  );

  const state = await store.read();
  assert.equal(state.revision, 25);
  const raw = await fs.readFile(file, "utf8");
  assert.equal(JSON.parse(raw).revision, 25);
  const files = await fs.readdir(dir);
  assert.deepEqual(files, ["state.json"]);

  const restarted = await createStore({ file });
  assert.equal((await restarted.read()).revision, 25);
});

test("в файле состояния нет исходных clientId и sessionId, только хеши", async (t) => {
  const dir = await tempDir(t);
  const file = path.join(dir, "state.json");
  const store = await createStore({ file });
  const marker = "标记-клиент-42";
  const sessionMarker = "标记-сессия-42";

  await store.update((draft) => {
    draft.appliedClients[hashValue("sync-client", marker)] = {
      clientUpdatedAt: "2026-01-01T00:00:00.000Z",
      fingerprint: "fingerprint"
    };
    draft.qrSessions[hashValue("qr-session", sessionMarker)] = {
      status: "pending",
      expiresAt: Date.now() + 1000
    };
  });

  const raw = await fs.readFile(file, "utf8");
  assert.equal(raw.includes(marker), false);
  assert.equal(raw.includes(sessionMarker), false);
  assert.equal(raw.includes(hashValue("sync-client", marker)), true);
});

test("повреждённый файл не ломает старт", async (t) => {
  const dir = await tempDir(t);
  const file = path.join(dir, "state.json");
  await fs.writeFile(file, "{не-json");
  const store = await createStore({ file });
  assert.equal((await store.read()).revision, 0);
});
