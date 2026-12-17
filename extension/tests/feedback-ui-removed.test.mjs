// Регрессия: UI обратной связи полностью удалён из расширения.
// Протокол FEEDBACK_SUBMIT оставлен в background/shared только для совместимости
// с бэкендом; кнопка/панель больше не монтируется и не подключается.
// Запуск: node --test tests/feedback-ui-removed.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const read = (rel) => readFileSync(resolve(ROOT, rel), "utf8");

test("content/feedback.js удалён из проекта", () => {
  assert.equal(
    existsSync(resolve(ROOT, "content/feedback.js")),
    false,
    "файл плавающей кнопки обратной связи должен быть удалён"
  );
});

test("manifest не подключает feedback.js и не обещает обратную связь", () => {
  const raw = read("manifest.json");
  const manifest = JSON.parse(raw);
  assert.doesNotMatch(raw, /content\/feedback\.js/);
  assert.doesNotMatch(manifest.description, /обратн/i, "описание должно соответствовать удалённому UI");
  for (const [index, entry] of manifest.content_scripts.entries()) {
    assert.ok(Array.isArray(entry.js), `запись ${index}: нет массива js`);
    assert.doesNotMatch(
      entry.js.join("\n"),
      /feedback/i,
      `запись ${index}: в content_scripts остался feedback`
    );
  }
});

test("контент-скрипты не монтируют виджет и не отправляют FEEDBACK_SUBMIT", () => {
  const files = readdirSync(resolve(ROOT, "content")).filter((name) => name.endsWith(".js"));
  assert.ok(files.length > 0, "не найдены контент-скрипты");
  const forbidden = [
    "crmfix-feedback-widget",
    "__crmfixFeedbackMounted",
    "cf-feedback-",
    "FEEDBACK_SUBMIT"
  ];
  for (const file of files) {
    const source = read(`content/${file}`);
    for (const marker of forbidden) {
      assert.equal(
        source.includes(marker),
        false,
        `content/${file}: найдено "${marker}" — UI обратной связи не удалён`
      );
    }
  }
});

test("сдвиг плавающих виджетов больше не упоминает feedback-widget", () => {
  for (const rel of ["content/orders.js", "content/todo.js"]) {
    const source = read(rel);
    assert.doesNotMatch(source, /crmfix-feedback-widget/);
    assert.match(source, /crmfix-suppliers-widget/);
    assert.match(source, /crmfix-settings-widget/);
  }
});

test("FEEDBACK_SUBMIT сохранён только как протокол совместимости с бэкендом", () => {
  assert.match(read("background/messages.js"), /case\s+"FEEDBACK_SUBMIT"/);
  assert.match(read("shared/backend-client.js"), /export async function sendFeedback/);
  assert.match(read("background/messages.js"), /UI \(плавающая кнопка\/панель\) удалён/);
});
