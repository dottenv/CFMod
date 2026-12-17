// Тесты анимации и контракта broadcast-уведомлений (content/panel.js).
// Модалка обратной связи удалена из UI, её тесты вынесены в
// tests/feedback-ui-removed.test.mjs.
// Запуск: node --test tests/panel-motion-broadcast.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PANEL_FILE = fileURLToPath(new URL("../content/panel.js", import.meta.url));
const panelSource = readFileSync(PANEL_FILE, "utf8");

// --- panel.js: единые токены и reduced-motion ------------------------------

test("panel: анимации slide-in/slide-out используют токены движения", () => {
  assert.match(panelSource, /var\(--cf-motion-slow\b/);
  assert.match(panelSource, /var\(--cf-motion-base\b/);
  assert.match(panelSource, /var\(--cf-ease-out\b/);
  assert.match(panelSource, /@keyframes cf-panel-slide-in/);
  assert.match(panelSource, /@keyframes cf-panel-slide-out/);
  assert.doesNotMatch(panelSource, /animation:\s*'slideIn 0\.3s ease-out'/);
  assert.doesNotMatch(panelSource, /animation = 'slideOut 0\.3s ease-in'/);
});

test("panel: prefers-reduced-motion отключает анимации и переходы", () => {
  assert.match(panelSource, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(panelSource, /animation:\s*none\s*!important/);
  assert.match(panelSource, /transition:\s*none\s*!important/);
  assert.match(panelSource, /\.crmfix-broadcast-notification\s*\{/);
});

// --- panel.js: сохранённое поведение ---------------------------------------

test("panel: таймаут 10с, удаление через 300мс и z-index 9999 сохранены", () => {
  assert.match(panelSource, /container\.style\.zIndex = '9999'/);
  assert.match(panelSource, /\},\s*10000\)/);
  assert.match(panelSource, /notification\.remove\(\)/);
  assert.match(panelSource, /\},\s*300\)/);
});

test("panel: контракт broadcast-уведомлений и chrome API сохранены", () => {
  assert.match(panelSource, /message\.type === 'SHOW_BROADCAST_NOTIFICATION'/);
  assert.match(panelSource, /chrome\.runtime\.onMessage\.addListener/);
  assert.match(panelSource, /function showBroadcastNotification\(broadcast\)/);
  assert.match(panelSource, /function closeNotification\(notification\)/);
  assert.match(panelSource, /broadcast\.title/);
  assert.match(panelSource, /broadcast\.message/);
  assert.match(panelSource, /chrome\.tabs\.create\(\{ url: broadcast\.url \}\)/);
});

test("panel: без диалогов, внешних URL и секретов", () => {
  assert.doesNotMatch(panelSource, /\balert\s*\(/);
  assert.doesNotMatch(panelSource, /\bconfirm\s*\(/);
  assert.doesNotMatch(panelSource, /\bprompt\s*\(/);
  assert.doesNotMatch(panelSource, /window\.open\s*\(/);
  assert.doesNotMatch(panelSource, /https?:\/\//);
  assert.doesNotMatch(panelSource, /\b(?:api[_-]?key|secret|password|access_token|bearer)\b/i);
});
