// Contract tests for cart refresh/reconcile fixes (source-level, no DOM).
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

test("cartRevision coalesces through scheduleCartSync (no immediate refreshCartTargeted)", () => {
  const block = slice("chrome.storage.onChanged.addListener", "window.addEventListener(\"cf-suppliers-changed\"");
  assert.match(block, /scheduleCartSync\(parser, origin\)/);
  assert.doesNotMatch(block, /void refreshCartTargeted\(parser, origin\)/);
  assert.doesNotMatch(block, /refreshCartSilently\(true\);/);
});

test("batched targeted reconcile uses CART_ALL parsers[] and merges per parser|origin", () => {
  const q = slice("function queueCartRefresh(", "async function refreshCartSilently(");
  assert.match(q, /cartRefreshRun\s*=\s*cartRefreshRun\.then/);
  assert.match(q, /flushCartRefreshQueue/);
  assert.match(q, /cartRefreshQueued\.set\(cartTargetKey/);
  const targets = slice("async function doCartRefreshTargets(", "async function flushCartRefreshQueue(");
  assert.match(targets, /type:\s*"CART_ALL",\s*parsers/);
  assert.match(targets, /mergeCartParts\(updated, requested\)/);
  const merge = slice("function mergeCartParts(", "async function doCartRefreshFull(");
  assert.match(merge, /cartHasPendingQty\(part\.parser/);
  assert.match(merge, /filterPendingRemovedItems/);
});

test("queued refresh does not drop targets while in-flight/loading and clears busy flag safely", () => {
  const flush = slice("async function flushCartRefreshQueue()", "async function refreshCartSilently(");
  assert.match(flush, /if \(cartRefreshInFlight\) return;/);
  assert.match(flush, /while \(cartRefreshQueuedFull \|\| cartRefreshQueued\.size\)/);
  assert.match(flush, /if \(state\.cartLoading\)/);
  assert.match(flush, /idleAttempts/); // bounded fallback
  assert.match(flush, /state\.cartRefreshing = false;\n\s*markCartUpdated\(\);/);
  assert.doesNotMatch(flush, /return;\s*\n\s*state\.cartRefreshing = true/); // no silent drop
});

test("addOffer does not await cart reload; uses debounced scheduleCartSync and keeps optimistic state", () => {
  const fn = slice("async function addOffer(", "// ---------- коммерческое предложение ----------");
  assert.match(fn, /if \(res && res\.ok\) \{[\s\S]*?state\.addedOffers\.set\(index, qty\);/);
  assert.match(fn, /state\.cartBadge \+= qty;/);
  assert.match(fn, /scheduleCartSync\(offer\.supplier, offer\.origin\);/);
  assert.doesNotMatch(fn, /await refreshCartTargeted\(offer\.supplier, offer\.origin\)/);
  assert.doesNotMatch(fn, /state\.cartParts = null;/);
  assert.match(fn, /clearBusy\(button, \"✓ В корзине\", true\);/);
});

test("kp bulk add keeps sequential CART_ADD but reconciles once via scheduleCartSync", () => {
  const fn = slice("async function kpAddToCart()", "  /** Обновить галочки правой колонки");
  assert.match(fn, /for \(const rec of parts\) \{[\s\S]*?await kpAddOfferToCart\(rec\)/);
  assert.match(fn, /scheduleCartSync\(\[\.\.\.touched\.values\(\)\]\)/);
  assert.doesNotMatch(fn, /for \(const \{ parser, origin \} of touched\.values\(\)\) \{ await refreshCartTargeted/);
  assert.match(fn, /Параллельный CART_ADD потенциально опасен/);
});

test("optimistic remove rollback restores only removed row and reconcile uses pending-remove guard", () => {
  const fn = slice("function cartOptimisticRemove(", "  /** Реальное удаление у поставщика");
  assert.match(fn, /const \[removed\] = items\.splice\(idx, 1\);/);
  assert.match(fn, /markCartRemovePending\(parser, o, rawOffer, 1\);/);
  assert.match(fn, /curItems\.splice\(Math\.min\(idx, curItems\.length\), 0, removed\);/);
  assert.doesNotMatch(fn, /state\.cartParts = snapshot; renderCart\(\);/);
  const merge = slice("function mergeCartParts(", "async function doCartRefreshFull(");
  assert.match(merge, /filterPendingRemovedItems/);
});

test("refreshCartSilently/full refresh keeps full mode for periodic/manual and guards active inputs", () => {
  const silent = slice("async function refreshCartSilently(", "function startCartPolling(");
  assert.match(silent, /if \(state\.qtyPending\.size\) return;/);
  assert.match(silent, /active\.matches\(\"input, select\"\)/);
  assert.match(silent, /queueCartRefresh\(\[\], \{ full: true \}\)/);
  // periodic/focus paths still force full refresh
  assert.match(source, /refreshCartSilently\(true\)/);
  // manual refresh still reloads cart fully
  const load = slice("async function loadCart(", "// Единый набор идентификаторов");
  assert.match(load, /type:\s*"CART_ALL"/);
  const refreshAct = slice('if (act === "refresh") {', 'if (act === "side-section")');
  assert.match(refreshAct, /loadCart\(null\)/);
});
