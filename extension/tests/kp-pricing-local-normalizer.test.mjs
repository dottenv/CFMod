import test from "node:test";
import assert from "node:assert/strict";

import { normalizeKpPricing } from "../background/settings.js";

test("local normalizer preserves/sanitizes matchType/valueTo/op/then + end-90 + add0; round-trip", () => {
  const out = normalizeKpPricing({
    lineRules: {
      _default: { add: 0, markup: 0, multiplier: 1, rounding: "end-90" },
      workRules: {
        "Дисплей": {
          conditions: [
            {
              matchType: " Дисплей ",
              field: "cost",
              op: "range",
              value: 500,
              valueTo: "5000",
              then: {
                multiplier: 1.5,
                add: 0,
                markup: 0,
                min: 0,
                max: 5000,
                rounding: "ending-90",
                flagMultipliers: { complexity: 1.5, risks: 1.15, original: 1.25, bad: 100 }
              }
            }
          ]
        }
      }
    }
  });

  assert.equal(out.lineRules._default.add, 0);
  assert.equal(out.lineRules._default.markup, 0);
  assert.equal(out.lineRules._default.rounding, "end-90");
  const cond = out.lineRules.workRules["Дисплей"].conditions[0];
  assert.equal(cond.matchType, "Дисплей");
  assert.equal(cond.op, "between"); // alias range→between
  assert.equal(cond.valueTo, 5000);
  assert.equal(cond.then.add, 0);
  assert.equal(cond.then.markup, 0);
  assert.equal(cond.then.rounding, "end-90"); // alias ending-90→end-90
  assert.deepEqual(cond.then.flagMultipliers, { complexity: 1.5, risks: 1.15, original: 1.25 });
  assert.deepEqual(normalizeKpPricing(out), out); // matchType + ranges + advanced then round-trip
});

test("local normalizer accepts add=0 and does not force positive add; blanks inherit/remove as UI promises", () => {
  const zero = normalizeKpPricing({
    lineRules: {
      _default: { add: 0, markup: 0 },
      workRules: { X: { add: 0, markup: 0 } }
    }
  });
  assert.equal(zero.lineRules._default.add, 0);
  assert.equal(zero.lineRules.workRules.X.add, 0);

  const negative = normalizeKpPricing({ lineRules: { _default: { add: -100 } } });
  assert.equal(negative.lineRules._default.add, -100); // nothing forces positive add

  const blank = normalizeKpPricing({ lineRules: { _default: { add: "" }, workRules: { X: { add: "", markup: "" } } } });
  assert.equal(blank.lineRules._default.add, 0);
  assert.equal(blank.lineRules.workRules.X?.add, undefined);
  assert.equal(blank.lineRules.workRules.X?.markup, undefined);
});
