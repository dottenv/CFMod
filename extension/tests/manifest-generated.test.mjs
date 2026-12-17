// manifest.json собирается из CONTENT_SCRIPTS (scripts/build-content.mjs),
// а не поддерживается двумя ручными копиями одного списка.
// Запуск: node --test tests/manifest-generated.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const manifest = JSON.parse(readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
const { CONTENT_SCRIPTS, buildManifest } = await import(
  pathToFileURL(path.join(ROOT, "..", "scripts", "build-content.mjs")).href
);

test("оба блока content_scripts совпадают с единым списком", () => {
  assert.deepEqual(manifest.content_scripts.map((entry) => entry.js), [
    CONTENT_SCRIPTS.main,
    CONTENT_SCRIPTS.orders
  ]);
});

test("buildManifest идемпотентен и не трогает остальные поля", () => {
  assert.deepEqual(buildManifest(manifest), manifest);
  const next = buildManifest({ ...manifest, name: "CFMod" });
  assert.equal(next.name, "CFMod");
  assert.deepEqual(next.content_scripts, manifest.content_scripts);
});

test("общие UI-хелперы подключены раньше потребителей", () => {
  for (const entry of manifest.content_scripts) {
    const js = entry.js;
    const dom = js.indexOf("content/generated/ui-dom.js");
    const bridge = js.indexOf("content/generated/ui-bridge.js");
    assert.ok(dom >= 0 && bridge >= 0, `${entry.matches[0]}: нет ui-dom/ui-bridge`);
    for (const consumer of ["content/cart.js", "content/todo.js", "content/orders.js", "content/cfmod-settings.js"]) {
      const index = js.indexOf(consumer);
      if (index < 0) continue;
      assert.ok(dom < index, `${consumer}: ui-dom должен идти раньше`);
      assert.ok(bridge < index, `${consumer}: ui-bridge должен идти раньше`);
    }
  }
});
