// Единая стилистика: ключевые токены расширения совпадают с веб-клиентом.
// Если поменяли палитру в web/src/tokens.css — её нужно повторить здесь.
// Запуск: node --test tests/design-tokens.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const web = readFileSync(new URL("../../web/src/tokens.css", import.meta.url), "utf8");
const extension = readFileSync(new URL("../shared/ui/tokens.css", import.meta.url), "utf8");
const components = readFileSync(new URL("../shared/ui/components.css", import.meta.url), "utf8");
const runtime = readFileSync(new URL("../content/generated/ui-runtime.js", import.meta.url), "utf8");

function token(css, name) {
  const match = css.match(new RegExp(`\\${name}\\s*:\\s*([^;]+);`));
  return match ? match[1].trim() : null;
}

test("палитра и геометрия расширения совпадают с веб-клиентом", () => {
  for (const name of [
    "--cf-text",
    "--cf-text-2",
    "--cf-muted",
    "--cf-bg",
    "--cf-card",
    "--cf-border",
    "--cf-border-soft",
    "--cf-input-border",
    "--cf-primary",
    "--cf-primary-hover",
    "--cf-primary-press",
    "--cf-primary-soft",
    "--cf-ok",
    "--cf-warn",
    "--cf-err",
    "--cf-radius",
    "--cf-radius-sm",
    "--cf-radius-lg",
    "--cf-radius-pill",
    "--cf-shadow-1",
    "--cf-font-size",
    "--cf-font",
    "--cf-motion-fast"
  ]) {
    const expected = token(web, name);
    assert.ok(expected, `${name} нет в web/src/tokens.css`);
    assert.equal(token(extension, name), expected, `${name} разошёлся с веб-клиентом`);
  }
});

test("радиусы и тени веб-стиля: без пилюль и тяжёлых теней", () => {
  assert.equal(token(extension, "--cf-radius-pill"), "6px");
  assert.match(token(extension, "--cf-shadow-3"), /0 1px 2px/);
  assert.equal(token(extension, "--cf-shadow-badge"), "none");
});

test("базовые компоненты без градиентов и стекла", () => {
  assert.doesNotMatch(components, /linear-gradient/);
  assert.doesNotMatch(components, /backdrop-filter/);
  assert.match(components, /\.cf-btn--primary[^}]*background: var\(--cf-primary\)/);
});

test("сгенерированный ui-runtime.js содержит новые токены", () => {
  assert.match(runtime, /--cf-primary:\s*#315f9e/);
  assert.match(runtime, /--cf-radius-pill:\s*6px/);
});
