import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const FILE = fileURLToPath(new URL("../content/cfmod-settings.js", import.meta.url));
const source = readFileSync(FILE, "utf8");

function slice(from, to) {
  const start = source.indexOf(from);
  assert.ok(start >= 0, `не найден блок: ${from}`);
  const end = source.indexOf(to, start);
  assert.ok(end > start, `не найден конец блока: ${to}`);
  return source.slice(start, end);
}

test("pricingSectionHtml conditions editor: matchType + valueTo + between + per-type suggestions + cost-range action", () => {
  // pricingSectionHtml renders kpRenderRuleEditor; check both rendered section + editor
  const section = slice("function pricingSectionHtml", "// ---------- монтирование");
  assert.match(section, /kpRenderRuleEditor\(p, selectedScope\)/);
  const editor = slice("function kpRenderRuleEditor", "function pricingSectionHtml");
  assert.match(editor, /data-key="matchType"/);
  assert.match(editor, /data-key="valueTo"/);
  assert.match(editor, /KP_COND_OPS\.map/);
  assert.match(source, /const KP_COND_OPS = \[[^\]]*"between"/);
  assert.match(source, /KP_ROUNDING = \[[\s\S]*value: "end-90", label: "вверх до …90"/);
  assert.match(editor, /list="kp-cond-type-suggestions"/);
  assert.match(editor, /<datalist id="kp-cond-type-suggestions">/);
  for (const typeName of ["Дисплей", "Аккумулятор", "Шлейф плата"]) {
    assert.match(source, new RegExp(`"${typeName}"`), `нет подсказки ${typeName}`);
  }
  assert.match(editor, /data-act="kp-cond-add-range"/);
  assert.match(editor, /Добавить диапазон по цене/);
  assert.match(source, /function kpAddCostRangeCondition/);
  assert.match(source, /if \(act === "kp-cond-add-range"\) \{ kpAddCostRangeCondition\(actEl\.dataset\.scope\); return; \}/);

  const addRange = slice("function kpAddCostRangeCondition", "function kpRemoveCondition");
  // общее правило не должно ограничивать диапазон одним типом работ
  assert.doesNotMatch(addRange, /matchType\s*:/);
  assert.match(addRange, /field: "cost"/);
  assert.match(addRange, /op: "between"/);
  assert.match(addRange, /value: 0/);
  assert.match(addRange, /valueTo:/);
  assert.match(addRange, /then: \{ multiplier:/);

  const setField = slice("function kpSetConditionField", "function kpResetPricing");
  assert.match(setField, /key === "matchType"/);
  assert.match(setField, /key === "valueTo"/);
  // advanced values on condition + then are spread/copied, not rebuilt away
  assert.match(setField, /\{ \.\.\.\(c \|\| \{\}\), then: \{ \.\.\.\(\(c && c\.then\) \|\| \{\}\) \} \}/);
});

test("add can be removed/zero; blank add _default→0 not 590; other scope blank add/markup inherit + labels", () => {
  const setRule = slice("function kpSetLineRule", "function kpSetFlagMultiplier");
  assert.doesNotMatch(setRule, /key === "multiplier" \|\| key === "add" \|\| key === "min".*Math\.max\(0/);
  assert.match(setRule, /key === "add" \|\| key === "markup"\) rule\[key\] = parsed/); // no Math.max(0,...) on add
  assert.match(setRule, /scope !== "_default"[\s\S]*delete rule\[key\]/);
  assert.match(setRule, /key === "add"[\s\S]*rule\.add = 0/);
  assert.doesNotMatch(setRule, /key === "add".*Math\.max\(0, parsed\).*add/);
  const blankBranch = setRule.slice(setRule.indexOf('if (raw === "")'), setRule.indexOf("} else {", setRule.indexOf('if (raw === "")')));
  assert.doesNotMatch(blankBranch, /590/);
  assert.doesNotMatch(blankBranch, /KP_LINE_DEFAULT\[key\].*add/);

  const editor = slice("function kpRenderRuleEditor", "function pricingSectionHtml");
  assert.match(editor, /Надбавка \+, ₽ \(можно убрать \/ 0\)/);
  assert.match(editor, /Пусто = add 0/);
  assert.match(editor, /0 = без надбавки/);
  assert.match(editor, /Пусто = наследовать общий; 0 = убрать надбавку/); // add other scope
  assert.match(editor, /Наценка markup, ₽ \(можно убрать \/ 0\)/);
  assert.match(editor, /Пусто = наследовать общий; 0 = убрать наценку/);   // markup other scope
});
