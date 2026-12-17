// Узкий тест: поставщик с 0 предложений без ошибки помечается как bad в summary поиска.
// Запуск: node --test tests/search-summary-zero.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const cartSource = readFileSync(
  fileURLToPath(new URL("../content/cart.js", import.meta.url)),
  "utf8"
);

const summaryStart = cartSource.indexOf('node("div", "supplier-summary")');
const summaryBlock = summaryStart >= 0
  ? cartSource.slice(summaryStart, cartSource.indexOf("searchView.appendChild(summary)", summaryStart))
  : "";

test("supplier-summary: ветка bad при count === 0", () => {
  assert.ok(summaryBlock, "не найден блок supplier-summary в cart.js");
  assert.match(summaryBlock, /count === 0/);
  // Значение `empty` включается в класс чипа и означает бэд-состояние.
  assert.match(summaryBlock, /s\.error \|\| empty \? "bad" : "good"/);
});

test("supplier-summary: текст «нет выдачи» присутствует и не ломает ошибки/успех", () => {
  assert.ok(summaryBlock.includes("нет выдачи"));
  assert.match(summaryBlock, /недоступен/);
  assert.match(summaryBlock, /\$\{s\.label\}: \$\{count\}/);
});
