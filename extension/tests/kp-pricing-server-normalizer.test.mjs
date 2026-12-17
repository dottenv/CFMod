import test from "node:test";
import assert from "node:assert/strict";

import { normalizeKpPricing, KP_PRICING_DEFAULT } from "../../src/kp-pricing.js";

test("normalizeKpPricing: clamps margin/tiers and sorts tiers monotonically", () => {
  const out = normalizeKpPricing({
    minMargin: 2,
    discountTiers: [
      { minItems: 3, discount: 0.1 },
      { minItems: 2, discount: 0.5 },
      { minItems: 2, discount: 0.2 },
      { minItems: 0, discount: 1 }
    ],
    pricingMode: "legacy"
  });
  assert.equal(out.minMargin, 0.95);
  assert.equal(out.pricingMode, "legacy");
  // minItems 0/invalid normalizes to 1, discount clamped to 0.95, duplicates removed, monotonic non-decreasing
  assert.deepEqual(out.discountTiers, [
    { minItems: 1, discount: 0.95 },
    { minItems: 2, discount: 0.95 },
    { minItems: 3, discount: 0.95 }
  ]);
});

test("normalizeKpPricing: malformed input falls back defensively", () => {
  const out = normalizeKpPricing({ minMargin: "x", discountTiers: "bad", lineRules: null, pricingMode: "wat" });
  assert.equal(out.minMargin, KP_PRICING_DEFAULT.minMargin);
  assert.equal(out.pricingMode, "smart");
  assert.deepEqual(out.discountTiers, KP_PRICING_DEFAULT.discountTiers);
  assert.deepEqual(out.lineRules._default, KP_PRICING_DEFAULT.lineRules._default);
});

test("normalizeKpPricing: sanitizes lineRules, conditions and preserves unrelated fields", () => {
  const out = normalizeKpPricing({
    lineRules: {
      _default: {
        multiplier: -5,
        add: 100,
        markup: 20,
        rounding: "ten",
        min: -1,
        max: 999999999999,
        flagMultipliers: { complexity: 1.2, risks: "1.15", original: 9e9, bad: 2 },
        customNote: "keep"
      },
      workRules: {
        "Дисплей": {
          multiplier: 3,
          rounding: "bad",
          conditions: [
            { field: "cost", op: ">", value: 5000, then: { multiplier: 2.5, add: 100, markup: -50, min: 0, max: 100000 } },
            { field: "evil", op: "nope", value: "  x  ", then: { multiplier: 9999 } },
            null,
            "bad"
          ],
          extra: { nested: true }
        },
        "": { multiplier: 1 },
        "_default": { multiplier: 999 }
      },
      customRule: { multiplier: 1.1, add: 10, conditions: [{ field: "type", op: "contains", value: "АКБ", then: { add: 200 } }] },
      meta: { source: "ui" }
    }
  });

  assert.equal(out.lineRules._default.multiplier, 0);
  assert.equal(out.lineRules._default.add, 100);
  assert.equal(out.lineRules._default.rounding, "ten");
  assert.equal(out.lineRules._default.min, 0);
  assert.equal(out.lineRules._default.max, 100000000);
  assert.deepEqual(out.lineRules._default.flagMultipliers, { complexity: 1.2, risks: 1.15 });
  assert.equal(out.lineRules._default.customNote, "keep");

  const disp = out.lineRules.workRules["Дисплей"];
  assert.equal(disp.multiplier, 3);
  assert.equal(disp.rounding, undefined); // invalid dropped from override
  assert.deepEqual(disp.extra, { nested: true });
  assert.equal(disp.conditions.length, 2);
  assert.deepEqual(disp.conditions[0], { field: "cost", op: ">", value: 5000, then: { multiplier: 2.5, add: 100, markup: -50, min: 0, max: 100000 } });
  // invalid field/op sanitized to defaults, value trimmed, multiplier clamped
  assert.equal(disp.conditions[1].field, "cost");
  assert.equal(disp.conditions[1].op, "=");
  assert.equal(disp.conditions[1].value, "x");
  assert.equal(disp.conditions[1].then.multiplier, 100);

  assert.equal(out.lineRules.workRules[""], undefined);
  assert.equal(out.lineRules.workRules._default, undefined);
  assert.equal(out.lineRules.customRule.multiplier, 1.1);
  assert.equal(out.lineRules.customRule.conditions[0].field, "type");
  assert.deepEqual(out.lineRules.meta, { source: "ui" });
});

test("normalizeKpPricing: conditions round-trip keeps supported shape", () => {
  const input = {
    minMargin: 0.3,
    discountTiers: [{ minItems: 2, discount: 0.05 }],
    pricingMode: "smart",
    lineRules: {
      _default: { multiplier: 2, markup: 0, add: 590, rounding: "hundred-up", min: 0, max: null, flagMultipliers: { complexity: 1.2, risks: 1.1, original: 1.25 } },
      workRules: {
        apple: {
          multiplier: 1,
          conditions: [
            { field: "kind", op: "contains", value: "модуль", then: { markup: 300, min: 1000 } }
          ]
        }
      }
    }
  };
  const out = normalizeKpPricing(input);
  assert.equal(out.lineRules._default.flagMultipliers.original, 1.25);
  assert.deepEqual(out.lineRules.workRules.apple.conditions, [
    { field: "kind", op: "contains", value: "модуль", then: { markup: 300, min: 1000 } }
  ]);
});

test("conditions: matchType/valueTo/between aliases + full then + rounding end-90 + add0 round-trip (server)", () => {
  const out = normalizeKpPricing({
    lineRules: {
      _default: { add: 0, markup: 0, multiplier: 1, rounding: "ending-90" },
      workRules: {
        "Дисплей": {
          conditions: [
            {
              matchType: "  Дисплей  ",
              field: "cost",
              op: "range",
              value: 500,
              valueTo: "5000",
              then: {
                multiplier: 1.5,
                add: 0,
                markup: 0,
                min: 0,
                max: 999999,
                rounding: "ending-90",
                flagMultipliers: { complexity: 1.5, risks: "1.15", original: 1.25, unknown: 9 }
              }
            },
            { matchType: "Аккумулятор", field: "cost", op: "between", value: 0, valueTo: 0, then: { multiplier: 2 } }
          ]
        }
      }
    }
  });

  assert.equal(out.lineRules._default.add, 0);
  assert.equal(out.lineRules._default.markup, 0);
  assert.equal(out.lineRules._default.rounding, "end-90");
  const conds = out.lineRules.workRules["Дисплей"].conditions;
  assert.equal(conds.length, 2);
  assert.deepEqual(conds[0], {
    matchType: "Дисплей",
    field: "cost",
    op: "between", // range→between canonical
    value: 500,
    valueTo: 5000, // numeric valueTo preserved/sanitized
    then: {
      multiplier: 1.5,
      add: 0,
      markup: 0,
      min: 0,
      max: 999999,
      rounding: "end-90", // ending-90→end-90
      flagMultipliers: { complexity: 1.5, risks: 1.15, original: 1.25 }
    }
  });
  assert.equal(conds[1].valueTo, 0); // valueTo=0 is not dropped
  // matchType normalization + server round-trip
  const roundTrip = normalizeKpPricing(out);
  assert.deepEqual(roundTrip, out);
});

test("blank add for _default + add:0 + markup:0; other-scope blanks inherit rather than forcing 590", () => {
  const blankDefault = normalizeKpPricing({ lineRules: { _default: { add: "", markup: "" } } });
  assert.equal(blankDefault.lineRules._default.add, 0);
  assert.equal(blankDefault.lineRules._default.markup, 0); // _default blank markup normalizes to its 0 default

  const zero = normalizeKpPricing({ lineRules: { _default: { add: 0, markup: 0 }, workRules: { X: { add: 0, markup: 0 } } } });
  assert.equal(zero.lineRules._default.add, 0);
  assert.equal(zero.lineRules.workRules.X.add, 0);
  assert.equal(zero.lineRules.workRules.X.markup, 0);

  const inherit = normalizeKpPricing({ lineRules: { workRules: { X: { add: "", markup: "", multiplier: 1 } } } });
  assert.equal(inherit.lineRules.workRules.X.add, undefined); // blank other scope = inherit _default
  assert.equal(inherit.lineRules.workRules.X.markup, undefined);
});
