// Регрессия удаления из корзины: мгновенный UI, фоновое удаление, отдельная
// реконсиляция, спиннер всегда гаснет. Проверки контракта исходника.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const FILE = fileURLToPath(new URL("../content/cart.js", import.meta.url));
const source = readFileSync(FILE, "utf8");

function slice(from, to) {
  const start = source.indexOf(from);
  assert.ok(start >= 0, `не найден блок: ${from}`);
  const end = source.indexOf(to, start);
  assert.ok(end > start, `не найден конец блока: ${to}`);
  return source.slice(start, end);
}

test("act==='remove': optimistic локальное удаление + renderCart + фоновое удаление", () => {
  const block = slice('if (act === "remove") {', 'if (act === "checkout")');
  assert.match(block, /cartOptimisticRemove\(parser, origin \|\| "", raw\)/);
  assert.match(block, /renderCart\(\);/);
  // Реальное удаление не блокирует UI: не await send(CART_REMOVE), а void фоновая функция.
  assert.match(block, /void cartRemoveInBackground\(parser, origin \|\| "", offer, raw, rollback\)/);
  assert.doesNotMatch(block, /await send\(\{ type: "CART_REMOVE"/);
  assert.doesNotMatch(block, /setBusy\(button, "Удаляю…"\)/);
});

test("cartRemoveInBackground: CART_REMOVE в фоне + scheduleCartSync; откат при ошибке", () => {
  const fn = slice("async function cartRemoveInBackground(", "// --- Отдельная реконсиляция");
  assert.match(fn, /send\(\{ type: "CART_REMOVE", parser, origin, offer \}\)/);
  assert.match(fn, /scheduleCartSync\(parser, origin\)/);
  assert.match(fn, /rollback\(\)/);
});

test("scheduleCartSync + cartSync: одна отдельная сверка на несколько удалений", () => {
  assert.match(source, /function scheduleCartSync\(/);
  assert.match(source, /cartSyncPending\.set\(/);
  assert.match(source, /clearTimeout\(cartSyncTimer\)/);
  const sync = slice("async function cartSync() {", "function cartOfferFor(");
  // Батч-цели уходят в очередь refresh, а финальная сверка — полный refresh.
  assert.match(sync, /queueCartRefresh\(targets\)/);
  assert.match(sync, /queueCartRefresh\(\[\], \{ full: true \}\)/);
  assert.doesNotMatch(sync, /for \(const t of targets\) \{[\s\S]*?refreshCartTargeted/);
});

test("cartOptimisticRemove: удаляет позицию локально и откатывает только эту строку", () => {
  const fn = slice("function cartOptimisticRemove(", "  /** Реальное удаление у поставщика");
  assert.match(fn, /items\.splice\(idx, 1\)/);
  assert.match(fn, /JSON\.stringify\(cartOfferPayload\(it\)\) === rawOffer/);
  // Откат точечный (reinsert removed row), не whole-snapshot restore.
  assert.match(fn, /const \[removed\] = items\.splice\(idx, 1\);/);
  assert.match(fn, /curItems\.splice\(Math\.min\(idx, curItems\.length\), 0, removed\);/);
  assert.match(fn, /markCartRemovePending/);
  assert.doesNotMatch(fn, /state\.cartParts = snapshot; renderCart\(\);/);
});

test("refreshCartSilently / refresh queue / loadCart: флаги и спиннер гасятся безопасно", () => {
  const flush = slice("async function flushCartRefreshQueue()", "  /**\n   * Тихая перезагрузка корзины");
  // Индикатор busy сбрасывается при завершении очереди/пустой очереди и защищён token/idle fallback.
  assert.match(flush, /state\.cartRefreshing = false;\n\s*markCartUpdated\(\);/);
  assert.match(flush, /if \(cartRefreshInFlight\) return;/);
  assert.match(flush, /idleAttempts \+= 1/);
  const silent = slice("async function refreshCartSilently(", "function startCartPolling(");
  assert.match(silent, /return queueCartRefresh\(\[\], \{ full: true \}\);/);
  const load = slice("async function loadCart(", "// Единый набор идентификаторов");
  assert.match(load, /finally \{[\s\S]*?state\.cartLoading = false;[\s\S]*?clearBusy\(button\);/);
});

test("act==='refresh': setBusy + try/finally clearBusy — ↻ не крутится бесконечно", () => {
  const block = slice('if (act === "refresh") {', 'if (act === "side-section")');
  assert.match(block, /setBusy\(button, "Обновляю…"\)/);
  assert.match(block, /try \{[\s\S]*?\} finally \{[\s\S]*?clearBusy\(button\);[\s\S]*?\}/);
});

test("setBusy/clearBusy: безопасны для перерисованных/удалённых кнопок", () => {
  const setFn = slice("function setBusy(", "function clearBusy(");
  assert.match(setFn, /try \{/);
  assert.match(setFn, /catch \(_\)/);
  const clearFn = slice("function clearBusy(", "// --- Фильтры и сайдбар");
  assert.match(clearFn, /button\.disabled = false/);
  assert.match(clearFn, /delete button\.dataset\.busyLabel/);
  assert.match(clearFn, /catch \(_\)/);
});
