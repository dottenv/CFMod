// Регрессия после отказа от синтетической колонки: метки заказа снова
// живут иконками у номера, а их счётчики не склеиваются с номером.
// Запуск: node --test tests/orders-chips.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const source = readFileSync(fileURLToPath(new URL("../content/orders.js", import.meta.url)), "utf8");

function section(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, `не найдено: ${startMarker}`);
  const end = source.indexOf(endMarker, start);
  assert.ok(end > start, `не найден конец: ${endMarker}`);
  return source.slice(start, end);
}

test("синтетической колонки и чипов больше нет", () => {
  assert.doesNotMatch(source, /cf-chip|cf-chips|cf-conducted|CHIPS_PREFS_KEY|chipsPrefs/i);
  assert.doesNotMatch(source, /decorateConductedChips|findConductedColId|cellIsConducted|chipData|toggleChipType/);
  assert.doesNotMatch(source, /col-id="cf-chips"|Метки CF/i);
});

test("метки снова декорируются иконками у номера", () => {
  const inner = section("  function decorateAllInner() {", "\n  async function refresh(");
  assert.match(inner, /crmfix-comment-icon/);
  assert.match(inner, /setCommentCount\(commentIcon, info\)/);
  assert.match(inner, /decorateTaskIcon\(numberCell, num, commentIcon\)/);
  assert.match(inner, /decorateTransferBadge\(numberCell, num, info\)/);
  assert.match(inner, /orderIcons\(numberCell/);
  assert.match(source, /function setCommentCount\(icon, info\)/);
  assert.match(source, /function setTaskCount\(icon, count\)/);
  assert.match(source, /function orderIcons\(numberCell, commentIcon, taskIcon, transferIcon\)/);
});

test("чтение номера исключает служебные бейджи", () => {
  const block = section("  function normNum(text) {", "  // После нажатия");
  assert.match(block, /const OWN_NUMBER_SKIP = "[^"]*crmfix-orders-icon[^"]*crmfix-task-icon[^"]*crmfix-transfer-badge[^"]*\.cnt/);
  assert.match(block, /function ownNumberText\(cell\)/);
  assert.match(block, /normNum\(ownNumberText\(cell\)\)/);
});

test("CSS иконок построен только на cf-токенах", () => {
  const css = section("      .crmfix-orders-icon {", "      /* Правый offcanvas");
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|rgba?\(|url\(/);
  assert.match(css, /var\(--cf-/);
});
