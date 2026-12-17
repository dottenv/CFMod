// EXT-BRIDGE: безопасный статус обновления (Q3: confirm-before-unpack).
// Запуск: node --test tests/ext-bridge-update.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  UPDATE_MODE,
  UPDATE_STATUS_KEY,
  compareVersions,
  errorStatus,
  isReleaseApplicable,
  newPermissions,
  normalizeRelease,
  normalizeUpdateStatus,
  verifiedStatus
} from "../shared/updates/index.js";

const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const updates = read("../background/updates.js");
const settings = read("../content/cfmod-settings.js");

const release = {
  version: "1.0.6.0",
  version_name: "CFMod 1.0.6",
  sha256: "12e1d600d68820dab6adca42d699ede9f90ef53e3a0a573477177393382e71f3",
  size: 1024,
  files: ["manifest.json", "background.js", "shared/endpoints.js"],
  notes: "Исправления EXT-BRIDGE",
  minUpgradeFrom: "1.0.0.0",
  publishedAt: "2026-01-01T00:00:00.000Z",
  active: true
};

test("update: версии 4 сегмента и сравнение без наращивания register", () => {
  assert.equal(compareVersions("1.0.6.0", "1.0.5.0"), 1);
  assert.equal(compareVersions("1.0.5.0", "1.0.5.0"), 0);
  assert.equal(compareVersions("1.0.4.9", "1.0.5.0"), -1);
  assert.equal(normalizeRelease({ ...release, version: "1.2.3" }), null);
  assert.equal(normalizeRelease({ ...release, version: "1.2.3.99999" }), null);
});

test("update: Release проходит whitelist, пути и sha256 обязательны", () => {
  assert.ok(normalizeRelease(release, "1.0.5.0"));
  assert.equal(normalizeRelease({ ...release, sha256: "bad" }), null);
  assert.equal(normalizeRelease({ ...release, files: ["../manifest.json"] }), null);
  assert.equal(normalizeRelease({ ...release, files: ["/etc/passwd"] }), null);
  assert.equal(normalizeRelease({ ...release, files: [] }), null);
  assert.equal(normalizeRelease({ ...release, minUpgradeFrom: "нет" }), null);
});

test("update: новые разрешения блокируются, downgrade не применяется", () => {
  const parsed = normalizeRelease(release, "1.0.5.0");
  assert.deepEqual(newPermissions(parsed, { permissions: [], host_permissions: [] }), []);
  const greedy = normalizeRelease({
    ...release,
    permissions: ["tabs"],
    host_permissions: ["https://example.test/*"]
  }, "1.0.5.0");
  assert.deepEqual(newPermissions(greedy, { permissions: [], host_permissions: [] }), [
    "permission:tabs",
    "host:https://example.test/*"
  ]);
  assert.equal(isReleaseApplicable(parsed, "1.0.5.0"), true);
  assert.equal(isReleaseApplicable(parsed, "1.0.6.0"), false);
  assert.equal(isReleaseApplicable({ ...parsed, active: false }, "1.0.5.0"), false);
});

test("update: статус после SHA требует явного подтверждения", () => {
  assert.equal(UPDATE_MODE, "confirm-before-unpack");
  assert.equal(UPDATE_STATUS_KEY, "cfUpdateStatus");
  const status = verifiedStatus(normalizeRelease(release, "1.0.5.0"), "1.0.5.0", new Date("2026-01-01T00:00:00.000Z"));
  assert.equal(status.phase, "verified");
  assert.equal(status.sha256Verified, true);
  assert.equal(status.pendingConfirm, true);
  assert.equal(status.confirmationRequired, true);
  assert.equal(status.availableVersion, "1.0.6.0");

  // Подделкой pendingConfirm без SHA нельзя открыть распаковку.
  assert.equal(normalizeUpdateStatus({ pendingConfirm: true, sha256Verified: false }).pendingConfirm, false);
  assert.equal(errorStatus(status, "ошибка", "1.0.5.0").pendingConfirm, false);
});

test("background: обновление идёт через локальный API и только по confirm", () => {
  assert.match(updates, /updateApiUrl\(path\)/);
  assert.match(updates, /ENDPOINTS\.localApi\.replace/);
  assert.match(updates, /crypto\.subtle\.digest\("SHA-256"/);
  assert.match(updates, /archive\.arrayBuffer\(\)/);
  assert.match(updates, /digest !== release\.sha256/);
  assert.match(updates, /options\.confirm !== true/);
  assert.match(updates, /current\.pendingConfirm \|\| !current\.sha256Verified/);
  assert.match(updates, /JSON\.stringify\(\{ confirmed: true, version: current\.availableVersion \}\)/);
  assert.match(updates, /phase: "applied"/);
});

test("модалка: UPDATE_* использует конверт и не делает сетевых вызовов", () => {
  assert.match(settings, /send\(\{ type: "UPDATE_STATUS" \}\)/);
  assert.match(settings, /send\(\{ type: "UPDATE_CHECK" \}\)/);
  assert.match(settings, /send\(\{ type: "UPDATE_APPLY", confirm: true \}\)/);
  assert.match(settings, /if \(!res \|\| !res\.ok \|\| !res\.data\)/);
  assert.match(settings, /data-act="update-check"/);
  assert.match(settings, /data-act="update-apply"/);
  assert.doesNotMatch(settings, /\bfetch\s*\(/);
});
