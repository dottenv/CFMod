// Настройки движка КП в модалке CFMod: правки копятся в черновике и уходят
// на сервер только по кнопке «Сохранить».
// Запуск: node --test tests/kp-settings-draft.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../content/cfmod-settings.js", import.meta.url), "utf8");

function bodyOf(name) {
  const match = source.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n  \\}`));
  assert.ok(match, `функция ${name} не найдена`);
  return match[0];
}

test("черновик КП: правки не сохраняются на каждый change", () => {
  assert.match(source, /kpDraft: null/, "нет состояния черновика");
  for (const name of ["kpSetMargin", "kpSetTierField", "kpSetLineRule", "kpSetConditionField", "kpAddCondition"]) {
    assert.doesNotMatch(bodyOf(name), /saveKpPricing\(/, `${name} сохраняет мимо кнопки`);
    assert.match(bodyOf(name), /kpEdit\(/, `${name} не пишет в черновик`);
  }
});

test("черновик показывается в редакторе и перекрывает сохранённые значения", () => {
  const pricing = bodyOf("kpPricing");
  assert.match(pricing, /state\.kpDraft/);
  assert.match(pricing, /state\.settings && state\.settings\.kpPricing/);
});

test("кнопка «Сохранить» есть в секции и сохраняет черновик на сервер", () => {
  assert.match(source, /data-act="kp-save"/, "нет кнопки сохранения");
  assert.match(source, /data-act="kp-discard"/, "нет кнопки отмены");
  assert.match(source, /if \(act === "kp-save"\) \{ void kpSaveDraft\(\); return; \}/);
  const save = bodyOf("kpSaveDraft");
  assert.match(save, /await saveKpPricing\(draft/, "сохранение не идёт через сервер");
  assert.match(save, /state\.kpDraft = null/, "черновик не очищается после сохранения");
  assert.match(bodyOf("kpDiscardDraft"), /state\.kpDraft = null/);
});

test("сброс по умолчанию тоже проходит через кнопку сохранения", () => {
  assert.match(bodyOf("kpResetPricing"), /kpEdit\(/);
  assert.doesNotMatch(bodyOf("kpResetPricing"), /saveKpPricing\(/);
});
