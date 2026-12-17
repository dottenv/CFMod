// Регрессия гонки offscreen после перезагрузки расширения:
// hasDocument() может вернуть true раньше, чем module-скрипт повесит слушатель.
// Проверяем ping-подтверждение готовности и пересоздание документа при таймауте.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

function source(relativePath) {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

test("offscreen отвечает на OFFSCREEN_PING сразу после регистрации слушателя", () => {
  const offscreen = source("../offscreen.js");
  assert.match(offscreen, /msg\.type === "OFFSCREEN_PING"/);
  assert.match(offscreen, /sendResponse\(\{ ok: true \}\)/);
  assert.match(offscreen, /chrome\.runtime\.onMessage\.addListener\(handleOffscreenMessage\)/);
});

test("background ждёт готовности offscreen и пересоздаёт документ при таймауте", () => {
  const offscreenCode = source("../background/offscreen.js");
  assert.match(offscreenCode, /type: "OFFSCREEN_PING"/);
  assert.match(offscreenCode, /async function waitOffscreenReady/);
  assert.match(offscreenCode, /await closeOffscreenDocument\(\)/);
  assert.match(offscreenCode, /await createOffscreenDocument\(\)/);
  assert.match(offscreenCode, /if \(noReceiver\) offscreenReady = false/);
});
