// Калькулятор цен: контрольные примеры из Android-таблицы и защита маржи.
import test from "node:test";
import assert from "node:assert/strict";
import {
  androidModulePrice,
  androidOutsourcePrice,
  applePriceCap,
  packageQuote,
  packageDiscount,
  roundUpHundred
} from "../shared/price-calculator.js";

test("ROUNDUP до сотни как в таблице", () => {
  assert.equal(roundUpHundred(29188.75), 29200);
  assert.equal(roundUpHundred(10470), 10500);
  assert.equal(roundUpHundred(6315), 6400);
  assert.equal(roundUpHundred(0), 0);
});

test("Android-модули совпадают с контрольными значениями таблицы", () => {
  // Дисплей 12 290, оригинальная ЗЧ.
  assert.equal(androidModulePrice({ type: "Дисплей", cost: 12290, original: true }), 29790);
  // Дисплей 3 490, оригинальная ЗЧ.
  assert.equal(androidModulePrice({ type: "Дисплей", cost: 3490, original: true }), 11090);
  // Аккумулятор 290, сложность.
  assert.equal(androidModulePrice({ type: "Аккумулятор", cost: 290, complexity: true }), 5590);
  assert.equal(androidModulePrice({ type: "Неизвестно", cost: 1000 }), 0);
});

test("аутсорсинг совпадает с формулой таблицы", () => {
  assert.equal(androidOutsourcePrice(2500), 6990);
});

test("потолок Apple — минимальная положительная цена прайса", () => {
  assert.equal(applePriceCap({ price: 12590, cityPrice: 12190, categoryPrice: 12200 }), 12190);
  assert.equal(applePriceCap({ price: 8990, cityPrice: null, categoryPrice: 0 }), 8990);
  assert.equal(applePriceCap({}), 0);
});

test("скидка пакета растёт с количеством услуг", () => {
  assert.equal(packageDiscount(1), 0);
  assert.equal(packageDiscount(2), 0.03);
  assert.equal(packageDiscount(3), 0.05);
  assert.equal(packageDiscount(5), 0.1);
});

test("пакет не уходит ниже минимальной маржи и не дороже суммы", () => {
  const quote = packageQuote([
    { price: 29790, cost: 12290 },
    { price: 11090, cost: 3490 },
    { price: 5590, cost: 290 }
  ]);
  assert.equal(quote.items, 3);
  assert.equal(quote.sum, 46470);
  assert.ok(quote.final <= quote.sum);
  assert.ok(quote.margin >= 0.25 - 1e-9, `маржа ${quote.margin}`);
  assert.ok(quote.discount > 0);

  // Если скидка съедает маржу, итог поднимается до minFinal.
  const guarded = packageQuote([
    { price: 5000, cost: 2000 },
    { price: 5000, cost: 2000 }
  ], { minMargin: 0.5 });
  assert.equal(guarded.feasible, true);
  assert.ok(guarded.final >= guarded.minFinal);
  assert.ok(guarded.margin >= 0.5 - 1e-9);

  // А если даже полная сумма не даёт маржу, пакет помечается невыгодным.
  const tight = packageQuote([
    { price: 1000, cost: 900 },
    { price: 1000, cost: 900 }
  ], { minMargin: 0.5 });
  assert.equal(tight.feasible, false);
  assert.equal(tight.final, 2000);
});

test("пустой пакет безопасен", () => {
  assert.deepEqual(packageQuote([]), {
    items: 0, sum: 0, cost: 0, discount: 0, final: 0, margin: 1, minFinal: 0, feasible: true
  });
});

// --- Мощный гибкий движок КП kpLinePrice (прозрачно, настраиваемо) ---
test("kpLinePrice: адекватный множитель (×2 + 590 + ROUNDUP), а не 20500", async () => {
  const { kpLinePrice, kpLinePriceInfo, androidModulePrice } = await import("../shared/price-calculator.js");
  // legacy было 18990 (8000×2.3+590); smart ×2+590 → 16590 (~16-17k)
  assert.equal(androidModulePrice({ type: "Дисплей", cost: 8000 }), 18990);
  assert.equal(kpLinePrice({ type: "Дисплей", cost: 8000, kind: "module" }), 16590);
  const info = kpLinePriceInfo({ type: "Дисплей", cost: 8000, kind: "module" });
  assert.equal(info.price, 16590);
  assert.equal(info.multiplier, 2);
  assert.equal(info.added, 590);
  assert.equal(info.rounding, "hundred-up");
  assert.equal(info.cost, 8000);
});

test("kpLinePrice: множители на каждую работу + флаги настраиваемы", async () => {
  const { kpLinePrice } = await import("../shared/price-calculator.js");
  // per-work переопределение
  assert.equal(kpLinePrice({ type: "Дисплей", cost: 8000, kind: "module" }, { workRules: { "Дисплей": { multiplier: 1.5 } } }), 12590);
  // _default переопределение + надбавка
  assert.equal(kpLinePrice({ type: "X", cost: 1000, kind: "module" }, { _default: { multiplier: 1, add: 0, rounding: "none" } }), 1000);
  // флаги
  assert.equal(kpLinePrice({ type: "Дисплей", cost: 8000, kind: "module", complexity: true }), 19790); // 16000*1.2+590→19790
  // множители флагов настраиваемы
  const noFlag = kpLinePrice({ type: "Дисплей", cost: 8000, kind: "module", complexity: true }, { flagMultipliers: { complexity: 1 } });
  assert.equal(noFlag, 16590);
  // аутсорсинг отдельное правило
  assert.ok(kpLinePrice({ cost: 8000, kind: "outsource" }) < kpLinePrice({ type: "Дисплей", cost: 8000, kind: "module" }));
});

test("kpLinePrice: Apple-cap + rounding + min/max", async () => {
  const { kpLinePrice } = await import("../shared/price-calculator.js");
  assert.equal(kpLinePrice({ apple: true, cost: 20000, listPrice: 20000, appleCap: 12000 }), 12000); // cap
  assert.equal(kpLinePrice({ type: "Дисплей", cost: 8000, kind: "module" }, { workRules: { "Дисплей": { rounding: "none", add: 0, multiplier: 2 } } }), 16000);
  assert.equal(kpLinePrice({ type: "Дисплей", cost: 8000, kind: "module" }, { workRules: { "Дисплей": { min: 50000, rounding: "none", add: 0 } } }), 50000); // min
  assert.equal(kpLinePrice({ type: "Дисплей", cost: 8000, kind: "module" }, { workRules: { "Дисплей": { max: 1000, rounding: "none", add: 0 } } }), 1000); // max
});

// --- КП: Apple-приоритет, условия, флаги, прозрачность ---

test("kpLinePrice: Apple учитывает свой workRule и условия (приоритет)", async () => {
  const { kpLinePrice, kpLinePriceInfo } = await import("../shared/price-calculator.js");
  const rules = {
    workRules: {
      apple: {
        multiplier: 2,
        markup: 0,
        add: 0,
        rounding: "none",
        min: 0,
        max: null,
        conditions: [
          { field: "cost", op: ">=", value: 5000, then: { multiplier: 1.5 } }
        ]
      }
    }
  };

  // кастомное apple-правило переопределяет KP_WORK_DEFAULTS.apple
  assert.equal(kpLinePrice({ apple: true, cost: 1000, listPrice: 1000 }, rules), 2000);
  // условие по себестоимости применяется и перекрывает прямой multiplier правила
  assert.equal(kpLinePrice({ apple: true, cost: 10000, listPrice: 10000 }, rules), 15000);
  // line-specific override перекрывает и правило, и условие
  assert.equal(kpLinePrice({ apple: true, cost: 10000, listPrice: 10000, ruleOverrides: { multiplier: 3 } }, rules), 30000);
  // Apple cap остаётся жёстким потолком
  assert.equal(kpLinePrice({ apple: true, cost: 10000, listPrice: 10000, appleCap: 12000 }, rules), 12000);

  const info = kpLinePriceInfo({ apple: true, cost: 10000, listPrice: 10000 }, rules);
  assert.equal(info.price, 15000);
  assert.equal(info.ruleKey, "apple");
  assert.equal(info.multiplier, 1.5);
  assert.equal(info.beforeRounding, 15000);
  assert.equal(info.afterRounding, 15000);
  assert.equal(info.beforeCap, 15000);
  assert.equal(info.afterCap, 15000);
  // публичная форма не сломана, additive-поля присутствуют
  for (const key of ["price", "base", "markup", "multiplier", "flagFactor", "added", "rounding", "cap", "ruleKey", "flags", "cost", "beforeRounding", "afterRounding", "beforeCap", "afterCap"]) {
    assert.ok(key in info, `нет поля ${key}`);
  }
});

test("kpLinePrice: порог по себестоимости внутри типа меняет множитель", async () => {
  const { kpLinePrice, kpLinePriceInfo } = await import("../shared/price-calculator.js");
  const rules = {
    workRules: {
      "Дисплей": {
        multiplier: 2,
        conditions: [
          { field: "cost", op: ">=", value: 5000, then: { multiplier: 1.5 } }
        ]
      }
    }
  };

  assert.equal(kpLinePrice({ type: "Дисплей", cost: 8000, kind: "module" }, rules), 12590); // 8000×1.5+590
  assert.equal(kpLinePrice({ type: "Дисплей", cost: 3000, kind: "module" }, rules), 6590);  // 3000×2+590
  // условие типа не протекает в другое правило
  assert.equal(kpLinePrice({ type: "Аккумулятор", cost: 8000, kind: "module" }, rules), 16590);

  const info = kpLinePriceInfo({ type: "Дисплей", cost: 8000, kind: "module" }, rules);
  assert.equal(info.multiplier, 1.5);
  assert.equal(info.beforeRounding, 12000);
  assert.equal(info.afterRounding, 12000);
  assert.equal(info.added, 590);
});

test("kpLinePrice: порог по себестоимости для аутсорсинга", async () => {
  const { kpLinePrice, kpConditionMatch } = await import("../shared/price-calculator.js");
  const rules = {
    workRules: {
      outsource: {
        multiplier: 1.5,
        conditions: [
          { field: "cost", op: ">=", value: 5000, then: { multiplier: 2 } }
        ]
      }
    }
  };

  assert.equal(kpLinePrice({ kind: "outsource", cost: 8000 }, rules), 16590); // 8000×2+590
  assert.equal(kpLinePrice({ kind: "outsource", cost: 2000 }, rules), 3590);  // 2000×1.5+590
  assert.equal(kpConditionMatch({ field: "kind", op: "=", value: "OUTSOURCE" }, { kind: "outsource" }), true);
});

test("kpConditionMatch: операторы > >= < <= = != contains starts", async () => {
  const { kpConditionMatch } = await import("../shared/price-calculator.js");
  const ctx = { type: "Дисплей OLED", cost: 5000, kind: "module", price: 5000, partCost: 5000, part_cost: 5000 };

  assert.equal(kpConditionMatch({ field: "cost", op: ">", value: 4999 }, ctx), true);
  assert.equal(kpConditionMatch({ field: "cost", op: ">", value: 5000 }, ctx), false);
  assert.equal(kpConditionMatch({ field: "cost", op: ">=", value: 5000 }, ctx), true);
  assert.equal(kpConditionMatch({ field: "cost", op: "<", value: 5001 }, ctx), true);
  assert.equal(kpConditionMatch({ field: "cost", op: "<", value: 5000 }, ctx), false);
  assert.equal(kpConditionMatch({ field: "cost", op: "<=", value: 5000 }, ctx), true);
  assert.equal(kpConditionMatch({ field: "cost", op: "=", value: 5000 }, ctx), true);
  assert.equal(kpConditionMatch({ field: "cost", op: "!=", value: 4999 }, ctx), true);
  assert.equal(kpConditionMatch({ field: "cost", op: "!=", value: 5000 }, ctx), false);

  // строки регистронезависимы
  assert.equal(kpConditionMatch({ field: "type", op: "=", value: "дисплей oled" }, ctx), true);
  assert.equal(kpConditionMatch({ field: "type", op: "contains", value: "дисплей" }, ctx), true);
  assert.equal(kpConditionMatch({ field: "type", op: "contains", value: "аккум" }, ctx), false);
  assert.equal(kpConditionMatch({ field: "type", op: "starts", value: "ДИС" }, ctx), true);
  assert.equal(kpConditionMatch({ field: "type", op: "starts", value: "OLED" }, ctx), false);
  assert.equal(kpConditionMatch({ field: "kind", op: "=", value: "MODULE" }, ctx), true);

  // алиасы себестоимости
  for (const field of ["cost", "price", "partCost", "part_cost"]) {
    assert.equal(kpConditionMatch({ field, op: ">=", value: "5000" }, ctx), true, field);
  }

  // NaN-safe: нечисловые значения не срабатывают и не превращаются в 0
  assert.equal(kpConditionMatch({ field: "cost", op: "!=", value: "abc" }, ctx), false);
  assert.equal(kpConditionMatch({ field: "cost", op: ">", value: undefined }, ctx), false);
  assert.equal(kpConditionMatch({ field: "cost", op: "!=", value: 5000 }, { cost: "oops" }), false);
});

test("kpApplyConditions: порядок массива и частичный flagMultipliers", async () => {
  const { kpLinePrice } = await import("../shared/price-calculator.js");
  const rules = {
    _default: { multiplier: 1, add: 0, rounding: "none" },
    workRules: {
      X: {
        conditions: [
          { field: "cost", op: ">", value: 0, then: { multiplier: 2, flagMultipliers: { complexity: 1.5 } } },
          { field: "cost", op: ">", value: 0, then: { multiplier: 3 } }
        ]
      }
    }
  };

  // условия применяются в порядке массива: последнее сработавшее перекрывает
  assert.equal(kpLinePrice({ type: "X", cost: 1000, kind: "module" }, rules), 3000);
  // then.flagMultipliers частично перекрывает глобальные множители
  assert.equal(kpLinePrice({ type: "X", cost: 1000, kind: "module", complexity: true }, rules), 4500); // 1000×3×1.5
});

test("kpLinePrice: флаги complexity/risks/original и их настройка", async () => {
  const { kpLinePrice, kpFlagMultipliers } = await import("../shared/price-calculator.js");

  // 8000×2×1.2×1.15×1.25 = 27600, ROUNDUP + 590 = 28190
  assert.equal(kpLinePrice({ type: "Дисплей", cost: 8000, kind: "module", complexity: true, risks: true, original: true }), 28190);
  assert.equal(
    kpLinePrice(
      { type: "Дисплей", cost: 8000, kind: "module", complexity: true, risks: true, original: true },
      { flagMultipliers: { complexity: 1, risks: 1, original: 1 } }
    ),
    16590
  );
  assert.deepEqual(
    kpFlagMultipliers({ complexity: true, risks: true, original: true }, { flagMultipliers: { risks: 2 } }),
    { complexity: 1.2, risks: 2, original: 1.25 }
  );
});

test("kpLinePrice: rounding/min/max/cap и прозрачная разбивка", async () => {
  const { kpLinePrice, kpLinePriceInfo } = await import("../shared/price-calculator.js");
  const display = (extra) => ({ workRules: { "Дисплей": { multiplier: 2, add: 0, rounding: "none", ...extra } } });

  assert.equal(kpLinePrice({ type: "Дисплей", cost: 1234, kind: "module" }, { workRules: { "Дисплей": { multiplier: 1, add: 0, rounding: "ten" } } }), 1230);
  assert.equal(kpLinePrice({ type: "Дисплей", cost: 1234, kind: "module" }, { workRules: { "Дисплей": { multiplier: 1, add: 0, rounding: "hundred" } } }), 1200);
  assert.equal(kpLinePrice({ type: "Дисплей", cost: 1234.6, kind: "module" }, { workRules: { "Дисплей": { multiplier: 1, add: 0, rounding: "integer" } } }), 1235);

  assert.equal(kpLinePrice({ type: "Дисплей", cost: 7000, kind: "module" }, display({ min: 15000 })), 15000);
  assert.equal(kpLinePrice({ type: "Дисплей", cost: 9000, kind: "module" }, display({ max: 16000 })), 16000);
  assert.equal(kpLinePrice({ type: "Дисплей", cost: 8000, kind: "module" }, { appleCap: 5000 }), 5000);

  const info = kpLinePriceInfo({ type: "Дисплей", cost: 7000, kind: "module" }, display({ min: 15000 }));
  assert.equal(info.price, 15000);
  assert.equal(info.beforeRounding, 14000);
  assert.equal(info.afterRounding, 14000);
  assert.equal(info.beforeCap, 15000);
  assert.equal(info.afterCap, 15000);
  assert.equal(info.minApplied, true);
  assert.equal(info.capApplied, false);

  // Apple: custom min/max и жёсткий cap
  const appleRules = { workRules: { apple: { multiplier: 1, markup: 0, add: 0, rounding: "none", min: 9000, max: 9500 } } };
  assert.equal(kpLinePrice({ apple: true, cost: 10000, listPrice: 10000 }, appleRules), 9500);
  assert.equal(kpLinePrice({ apple: true, cost: 10000, listPrice: 10000, appleCap: 8000 }, appleRules), 8000);

  // Apple custom markup/add не затираются apple-дефолтами
  const appleMarkup = { workRules: { apple: { multiplier: 2, markup: 1000, add: 500, rounding: "none", min: 0, max: null } } };
  assert.equal(kpLinePrice({ apple: true, cost: 10000, listPrice: 10000 }, appleMarkup), 21500); // 10000×2+1000+500
});

test("legacy Android/package остаются неизменными на контрольном входе", async () => {
  const { androidModulePrice, androidOutsourcePrice, packageQuote } = await import("../shared/price-calculator.js");

  assert.equal(androidModulePrice({ type: "Дисплей", cost: 12290, original: true }), 29790);
  assert.equal(androidModulePrice({ type: "Аккумулятор", cost: 290, complexity: true }), 5590);
  assert.equal(androidOutsourcePrice(2500), 6990);

  const quote = packageQuote([
    { price: 29790, cost: 12290 },
    { price: 11090, cost: 3490 },
    { price: 5590, cost: 290 }
  ]);
  assert.equal(quote.items, 3);
  assert.equal(quote.sum, 46470);
  assert.equal(quote.cost, 16070);
  assert.equal(quote.final, 44147); // round(46470×0.95)
  assert.equal(quote.feasible, true);
  assert.ok(Math.abs(quote.discount - 2323 / 46470) < 1e-12);
  assert.ok(Math.abs(quote.margin - 28077 / 44147) < 1e-12);
});

// --- CFMod КП additions: numeric flags, per-type ranges, end-90 rounding ---

test("kpLinePrice numeric: complexity/risks/original raise price; flagMultipliers 1.5 vs 3 raise output", async () => {
  const { kpLinePrice } = await import("../shared/price-calculator.js");
  const baseInput = { type: "Дисплей", cost: 8000, kind: "module" };
  const baseline = kpLinePrice(baseInput, {});

  for (const flag of ["complexity", "risks", "original"]) {
    const enabled = kpLinePrice({ ...baseInput, [flag]: true }, {});
    assert.equal(typeof enabled, "number");
    assert.ok(enabled > baseline, `${flag}: enabled ${enabled} must be > baseline ${baseline}`);

    const withFlag = { ...baseInput, [flag]: true };
    const custom15 = kpLinePrice(withFlag, { flagMultipliers: { [flag]: 1.5 } });
    const custom3 = kpLinePrice(withFlag, { flagMultipliers: { [flag]: 3 } });
    assert.ok(custom15 > baseline, `${flag}: custom 1.5 ${custom15} must be > baseline ${baseline}`);
    assert.ok(custom3 > custom15, `${flag}: custom 3 ${custom3} must be > custom 1.5 ${custom15}`);
  }

  // per-rule flagMultipliers тоже меняют фактор, не только глобальные
  const rule15 = kpLinePrice({ ...baseInput, complexity: true }, { workRules: { "Дисплей": { flagMultipliers: { complexity: 1.5 } } } });
  const rule3 = kpLinePrice({ ...baseInput, complexity: true }, { workRules: { "Дисплей": { flagMultipliers: { complexity: 3 } } } });
  assert.ok(rule3 > rule15 && rule15 > baseline);
});

test("kpConditionMatch per-type matchType + cost between inclusive range", async () => {
  const { kpConditionMatch } = await import("../shared/price-calculator.js");
  const ctx = { type: "  дисплей  ", cost: 1000, kind: "module" };
  const cond = { matchType: " Дисплей ", field: "cost", op: "between", value: 500, valueTo: 5000, then: { multiplier: 3 } };

  assert.equal(kpConditionMatch(cond, ctx), true);
  assert.equal(kpConditionMatch(cond, { ...ctx, type: "Аккумулятор" }), false); // other type
  assert.equal(kpConditionMatch(cond, { ...ctx, type: "ДИСПЛЕЙ" }), true);      // case-insensitive
  assert.equal(kpConditionMatch(cond, { ...ctx, cost: 500 }), true);            // inclusive min
  assert.equal(kpConditionMatch(cond, { ...ctx, cost: 5000 }), true);           // inclusive max
  assert.equal(kpConditionMatch(cond, { ...ctx, cost: 499 }), false);
  assert.equal(kpConditionMatch(cond, { ...ctx, cost: 5001 }), false);
  assert.equal(kpConditionMatch({ ...cond, op: "range" }, ctx), true);          // alias range→between
  // valueTo preserved; no accidental `value ||` handling
  assert.equal(kpConditionMatch({ field: "cost", op: "between", value: 0, valueTo: 0 }, { cost: 0 }), true);
});

test("kpLinePrice per-type matchType + cost bracket multiplier applies only inside range/type", async () => {
  const { kpLinePrice } = await import("../shared/price-calculator.js");
  const multiplier = 3;
  const rules = {
    _default: { multiplier: 1, markup: 0, add: 0, rounding: "none" },
    workRules: {
      "Дисплей": {
        multiplier: 1,
        conditions: [
          { matchType: "Дисплей", field: "cost", op: "between", value: 500, valueTo: 5000, then: { multiplier } }
        ]
      }
    }
  };

  assert.equal(kpLinePrice({ type: "Дисплей", cost: 1000, kind: "module" }, rules), 3000);   // applies
  // matchType trimmed/case проверяется в kpConditionMatch; per-type ключ правила здесь остаётся точным
  assert.equal(kpLinePrice({ type: "Дисплей", cost: 500, kind: "module" }, rules), 1500);     // inclusive min
  assert.equal(kpLinePrice({ type: "Дисплей", cost: 5000, kind: "module" }, rules), 15000);   // inclusive max
  assert.equal(kpLinePrice({ type: "Дисплей", cost: 499, kind: "module" }, rules), 499);      // outside cost
  assert.equal(kpLinePrice({ type: "Дисплей", cost: 5001, kind: "module" }, rules), 5001);    // outside cost
  assert.equal(kpLinePrice({ type: "Аккумулятор", cost: 1000, kind: "module" }, rules), 2000);// other type: own multiplier, no Дисплей condition
});

test("cost range из общего правила работает для всех типов; field partCost берёт цену ЗЧ", async () => {
  const { kpLinePrice, kpLinePriceInfo } = await import("../shared/price-calculator.js");
  // Так диапазон создаёт «Добавить диапазон по цене»: без matchType.
  const rangeRules = {
    _default: {
      multiplier: 2,
      markup: 0,
      add: 0,
      rounding: "none",
      conditions: [{ field: "cost", op: "between", value: 0, valueTo: 5000, then: { multiplier: 1.5 } }]
    },
    workRules: {}
  };
  assert.equal(kpLinePrice({ type: "Аккумулятор", cost: 4000, kind: "module" }, rangeRules), 6000);
  assert.equal(kpLinePrice({ type: "Дисплей", cost: 4000, kind: "module" }, rangeRules), 6000);
  assert.equal(kpLinePrice({ type: "Аккумулятор", cost: 8000, kind: "module" }, rangeRules), 16000); // вне диапазона

  // «цена ЗЧ» (partCost) сравнивается именно со своей величиной, а не с общей себестоимостью.
  const partCostRules = {
    _default: {
      multiplier: 2,
      markup: 0,
      add: 0,
      rounding: "none",
      conditions: [{ field: "partCost", op: "between", value: 0, valueTo: 5000, then: { multiplier: 1.5 } }]
    },
    workRules: {}
  };
  const info = kpLinePriceInfo({ type: "Дисплей", cost: 9000, partCost: 3000, kind: "service" }, partCostRules);
  assert.equal(info.multiplier, 1.5); // диапазон по цене ЗЧ сработал
  assert.equal(info.cost, 9000);
  const outside = kpLinePriceInfo({ type: "Дисплей", cost: 9000, partCost: 9000, kind: "service" }, partCostRules);
  assert.equal(outside.multiplier, 2); // цена ЗЧ вне диапазона
});

test("kpConditionMatch per-type thresholds for Дисплей / Аккумулятор", async () => {
  const { kpConditionMatch, kpLinePrice } = await import("../shared/price-calculator.js");
  for (const type of ["Дисплей", "Аккумулятор"]) {
    const cond = { field: "type", op: "=", value: `  ${type.toLowerCase()}  `, then: { multiplier: 4 } };
    assert.equal(kpConditionMatch(cond, { type: ` ${type} ` }), true, type);
    assert.equal(kpConditionMatch(cond, { type: type === "Дисплей" ? "Аккумулятор" : "Дисплей" }), false, type);

    const rules = { _default: { multiplier: 1, add: 0, rounding: "none" }, workRules: { [type]: { conditions: [cond] } } };
    assert.equal(kpLinePrice({ type, cost: 100, kind: "module" }, rules), 400, type);
    const other = type === "Дисплей" ? "Аккумулятор" : "Дисплей";
    const otherBaselineRules = { _default: { multiplier: 1, add: 0, rounding: "none" }, workRules: { [type]: { conditions: [] } } };
    const expectedOther = kpLinePrice({ type: other, cost: 100, kind: "module" }, otherBaselineRules);
    assert.equal(kpLinePrice({ type: other, cost: 100, kind: "module" }, rules), expectedOther, type); // condition не протекает в другой тип
  }
});

test("kpConditionMatch condition then can carry multiplier/add/markup/min/max/rounding/flagMultipliers", async () => {
  const { kpLinePrice } = await import("../shared/price-calculator.js");
  const rules = {
    _default: { multiplier: 1, add: 0, markup: 0, rounding: "none" },
    workRules: {
      X: {
        conditions: [
          {
            field: "cost",
            op: "between",
            value: 0,
            valueTo: 10000,
            then: {
              multiplier: 2,
              add: 10,
              markup: 20,
              min: 1000,
              max: 2000,
              rounding: "end-90",
              flagMultipliers: { complexity: 1.5 }
            }
          }
        ]
      }
    }
  };
  // max wins over rounding/min inside range; construction itself is preserved
  assert.equal(kpLinePrice({ type: "X", cost: 900, kind: "module", complexity: true }, rules), 2000);
});

test("kpRound + kpRoundUpEnding90 canonical end-90: smallest N >= input with N % 100 == 90", async () => {
  const { kpRound, kpRoundUpEnding90 } = await import("../shared/price-calculator.js");
  const cases = [
    [1, 90],
    [90, 90],
    [91, 190],
    [190, 190],
    [191, 290],
    [590, 590],
    [600, 690],
    [11190, 11190]
  ];
  for (const [input, expected] of cases) {
    assert.equal(kpRoundUpEnding90(input), expected, `kpRoundUpEnding90(${input})`);
    assert.equal(kpRound(input, "end-90"), expected, `kpRound(${input}, end-90)`);
    assert.equal(kpRound(input, "ending-90"), expected, `alias ending-90(${input})`);
    assert.ok(expected % 100 === 90);
    assert.ok(expected >= input);
    if (expected > 90) assert.ok((expected - 100) < input, `previous candidate ${expected - 100} must be < ${input}`);
  }
  assert.equal(kpRoundUpEnding90(1), 90); // documented rule: round UP, not nearest-90; 90 itself unchanged
  assert.equal(kpRoundUpEnding90(190), 190);
});

test("kpLinePrice end-90 add=0 markup=0; outputs 190/590/11190; add removed final re-round before min/max/cap", async () => {
  const { kpLinePrice } = await import("../shared/price-calculator.js");
  const rulesFor = (extra = {}) => ({ _default: { multiplier: 1, markup: 0, add: 0, rounding: "end-90", ...extra } });

  assert.equal(kpLinePrice({ type: "X", cost: 100, kind: "module" }, rulesFor()), 190);
  assert.equal(kpLinePrice({ type: "X", cost: 500, kind: "module" }, rulesFor()), 590);
  assert.equal(kpLinePrice({ type: "X", cost: 11100, kind: "module" }, rulesFor()), 11190);

  // add removed/zero + markup removed/zero
  assert.equal(kpLinePrice({ type: "X", cost: 500, kind: "module" }, rulesFor({ markup: 0, add: 0 })), 590);
  // multiplier as entered
  assert.equal(kpLinePrice({ type: "X", cost: 100, kind: "module" }, rulesFor({ multiplier: 1.5 })), 190); // 150→190
  assert.equal(kpLinePrice({ type: "X", cost: 100, kind: "module" }, rulesFor({ multiplier: 3 })), 390);   // 300→390

  // nonzero add cannot leave a non-…90 final before min/max
  const withAdd = kpLinePrice({ type: "X", cost: 1000, kind: "module" }, rulesFor({ add: 1 }));
  assert.equal(withAdd % 100, 90);
  assert.equal(withAdd, 1190); // kpRound(1000,end90)=1090 +1 → re-round→1190

  // min/max explicitly override; applied before Apple-cap / hard max last
  assert.equal(kpLinePrice({ type: "X", cost: 100, kind: "module" }, rulesFor({ min: 191 })), 191);
  assert.equal(kpLinePrice({ type: "X", cost: 100, kind: "module" }, rulesFor({ max: 189 })), 189);
  // max does not itself get re-rounded after explicit override; it only caps values above it
  assert.equal(kpLinePrice({ type: "X", cost: 100, kind: "module" }, rulesFor({ max: 600 })), 190);
});

test("end-90 Apple cap can override; cap need not itself end in 90; other rounding modes unchanged", async () => {
  const { kpLinePrice, kpRound } = await import("../shared/price-calculator.js");
  const appleRules = { workRules: { apple: { multiplier: 1, markup: 0, add: 0, rounding: "end-90" } } };
  // Apple cap applies last; cap value itself is not rounded up to …90
  assert.equal(kpLinePrice({ apple: true, cost: 1000, listPrice: 1000, appleCap: 500 }, appleRules), 500);
  assert.equal(kpLinePrice({ apple: true, cost: 1000, listPrice: 1000, appleCap: 5000 }, appleRules), 1090);

  // byte-for-byte existing modes on representative values
  assert.equal(kpRound(1234, "none"), 1234);
  assert.equal(kpRound(1234, "integer"), 1234);
  assert.equal(kpRound(1234.6, "integer"), 1235);
  assert.equal(kpRound(1234, "ten"), 1230);
  assert.equal(kpRound(1234, "hundred"), 1200);
  assert.equal(kpRound(1234, "hundred-up"), 1300);
  assert.equal(kpRound(1234, undefined), 1300);
});
