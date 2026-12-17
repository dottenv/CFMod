import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const CART = readFileSync(fileURLToPath(new URL("../content/cart.js", import.meta.url)), "utf8");
const CALC = readFileSync(fileURLToPath(new URL("../content/generated/price-calculator.js", import.meta.url)), "utf8");

function makeRepricer(rulesBox) {
  // Numeric test of the actual CFMod repricing function, not just source matching.
  const calcSandbox = { window: {} };
  vm.createContext(calcSandbox);
  vm.runInContext(CALC, calcSandbox);
  const api = calcSandbox.window.__cfPriceCalculator;
  assert.ok(api, "generated price calculator API");

  const start = CART.indexOf("function kpRecomputeLinePrice");
  assert.ok(start >= 0);
  const end = CART.indexOf("/** Доступные услуги", start);
  assert.ok(end > start);
  const sandbox = {
    kpApi: () => api,
    kpLineRules: () => rulesBox.rules,
    kpPricingMode: () => "smart",
    kpLinePriceLocked: () => false
  };
  vm.createContext(sandbox);
  vm.runInContext(`${CART.slice(start, end)}\nglobalThis.kpRecomputeLinePrice = kpRecomputeLinePrice;`, sandbox);
  return function reprice({ flag = "", flagMultipliers = {}, flags = {} } = {}) {
    rulesBox.rules = { flagMultipliers };
    const line = {
      type: "Дисплей",
      cost: 8000,
      kind: "module",
      flags: {
        complexity: Boolean(flags.complexity || flag === "complexity"),
        risks: Boolean(flags.risks || flag === "risks"),
        original: Boolean(flags.original || flag === "original")
      }
    };
    sandbox.kpRecomputeLinePrice(line);
    assert.equal(typeof line.price, "number");
    return line.price;
  };
}

test("CFMod actual kpRecomputeLinePrice numeric output increases for complexity/risks/original and flagMultipliers", () => {
  const reprice = makeRepricer({ rules: {} });
  const baseline = reprice();

  for (const flag of ["complexity", "risks", "original"]) {
    const enabled = reprice({ flag });
    assert.ok(enabled > baseline, `${flag}: ${enabled} must be > baseline ${baseline}`);

    const custom15 = reprice({ flag, flagMultipliers: { [flag]: 1.5 } });
    const custom3 = reprice({ flag, flagMultipliers: { [flag]: 3 } });
    assert.ok(custom15 > enabled || custom15 > baseline, `${flag}: custom 1.5 ${custom15}`); // enabled uses default 1.x
    assert.ok(custom3 > custom15, `${flag}: custom 3 ${custom3} must be > custom 1.5 ${custom15}`);
    assert.ok(custom15 > baseline, `${flag}: custom 1.5 ${custom15} must be > baseline ${baseline}`);
  }
});
