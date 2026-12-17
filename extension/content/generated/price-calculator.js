// СГЕНЕРИРОВАНО scripts/build-content.mjs. Не редактировать вручную.
(() => {
  "use strict";
  const GLOBAL = typeof window !== "undefined" && window ? window : globalThis;
  if (GLOBAL.__cfPriceCalculator) return;

  // shared/price-calculator.js
  // Калькулятор цен CFMod: Android-модули, аутсорсинг и пакетное предложение.
  //
  // Числа и правила взяты из таблицы «Калькулятор» (Android). Формула модуля:
  //   база = стоимость ЗЧ + фикс  ИЛИ  стоимость ЗЧ * коэффициент
  //   сложность ×1.2, риски ×1.15, оригинальная ЗЧ ×1.25
  //   ROUNDUP(цена, -2) + 590
  // Аутсорсинг: ROUNDUP(база * 1.1 - 10, -2) + 590.
  //
  // Для Apple потолок цены берётся из прайса CRM: выше него поднимать нельзя,
  // скидка только уменьшает цену. Пакетное предложение суммирует услуги,
  // даёт скидку за комплекс и не опускает итог ниже минимальной маржи.

  const ANDROID_MODULE_TABLE = Object.freeze([
    { type: "Дисплей", from: 0, to: 1500, markup: 4300, mode: "fix" },
    { type: "Дисплей", from: 1500, to: 3200, markup: 4500, mode: "fix" },
    { type: "Дисплей", from: 3200, to: 7000, markup: 2.4, mode: "coef" },
    { type: "Дисплей", from: 7000, to: 8500, markup: 2.3, mode: "coef" },
    { type: "Дисплей", from: 8500, to: 9500, markup: 2.0, mode: "coef" },
    { type: "Дисплей", from: 9500, to: 15000, markup: 1.9, mode: "coef" },
    { type: "Дисплей", from: 15000, to: 999999, markup: 1.8, mode: "coef" },
    { type: "Аккумулятор", from: 0, to: 2000, markup: 3800, mode: "fix" },
    { type: "Аккумулятор", from: 2000, to: 2300, markup: 2.6, mode: "coef" },
    { type: "Аккумулятор", from: 2300, to: 2700, markup: 2.5, mode: "coef" },
    { type: "Аккумулятор", from: 2700, to: 3200, markup: 2.4, mode: "coef" },
    { type: "Аккумулятор", from: 3200, to: 5000, markup: 2.3, mode: "coef" },
    { type: "Аккумулятор", from: 5000, to: 7000, markup: 2.2, mode: "coef" },
    { type: "Аккумулятор", from: 7000, to: 8500, markup: 2.1, mode: "coef" },
    { type: "Аккумулятор", from: 8500, to: 9500, markup: 2.0, mode: "coef" },
    { type: "Аккумулятор", from: 9500, to: 15000, markup: 1.9, mode: "coef" },
    { type: "Аккумулятор", from: 15000, to: 999999, markup: 1.8, mode: "coef" },
    { type: "Шлейф плата", from: 0, to: 2000, markup: 3000, mode: "fix" },
    { type: "Шлейф плата", from: 2000, to: 2300, markup: 2.5, mode: "coef" },
    { type: "Шлейф плата", from: 2300, to: 2700, markup: 2.4, mode: "coef" },
    { type: "Шлейф плата", from: 2700, to: 3200, markup: 2.3, mode: "coef" },
    { type: "Шлейф плата", from: 3200, to: 5000, markup: 2.2, mode: "coef" },
    { type: "Шлейф плата", from: 5000, to: 7000, markup: 2.1, mode: "coef" },
    { type: "Шлейф плата", from: 7000, to: 8500, markup: 2.0, mode: "coef" },
    { type: "Шлейф плата", from: 8500, to: 9500, markup: 1.9, mode: "coef" },
    { type: "Шлейф плата", from: 9500, to: 15000, markup: 1.8, mode: "coef" },
    { type: "Шлейф плата", from: 15000, to: 999999, markup: 1.8, mode: "coef" }
  ]);

  const ANDROID_OUTSOURCE_TABLE = Object.freeze([
    { from: 0, to: 2000, markup: 2000, mode: "fix" },
    { from: 2000, to: 2300, markup: 2.4, mode: "coef" },
    { from: 2300, to: 2700, markup: 2.3, mode: "coef" },
    { from: 2700, to: 3200, markup: 2.2, mode: "coef" },
    { from: 3200, to: 5000, markup: 2.1, mode: "coef" },
    { from: 5000, to: 7000, markup: 2.0, mode: "coef" },
    { from: 7000, to: 8500, markup: 1.9, mode: "coef" },
    { from: 8500, to: 9500, markup: 1.75, mode: "coef" },
    { from: 9500, to: 15000, markup: 1.65, mode: "coef" },
    { from: 15000, to: 999999, markup: 1.45, mode: "coef" }
  ]);

  const PACKAGE_DISCOUNT_TIERS = Object.freeze([
    { minItems: 2, discount: 0.03 },
    { minItems: 3, discount: 0.05 },
    { minItems: 4, discount: 0.08 },
    { minItems: 5, discount: 0.1 }
  ]);

  /** Минимальная маржа пакета: ниже неё скидку не отдаём. */
  const MIN_PACKAGE_MARGIN = 0.25;

  function money(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }

  function findTier(table, cost) {
    const value = money(cost);
    return table.find((tier) => value >= tier.from && value <= tier.to) || table[table.length - 1];
  }

  /** Excel ROUNDUP(x, -2): вверх до сотни. */
  function roundUpHundred(value) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return 0;
    return Math.ceil(parsed / 100) * 100;
  }

  /** Цена модульного ремонта Android. */
  function androidModulePrice({
    type,
    cost,
    complexity = false,
    risks = false,
    original = false
  } = {}) {
    const rows = ANDROID_MODULE_TABLE.filter((tier) => tier.type === String(type || ""));
    if (!rows.length) return 0;
    const tier = findTier(rows, cost);
    const base = tier.mode === "fix" ? money(cost) + tier.markup : money(cost) * tier.markup;
    let price = base;
    if (complexity) price *= 1.2;
    if (risks) price *= 1.15;
    if (original) price *= 1.25;
    return roundUpHundred(price) + 590;
  }

  /** Цена аутсорсинга Android. */
  function androidOutsourcePrice(cost) {
    const tier = findTier(ANDROID_OUTSOURCE_TABLE, cost);
    const base = tier.mode === "fix" ? money(cost) + tier.markup : money(cost) * tier.markup;
    return roundUpHundred(base * 1.1 - 10) + 590;
  }

  /**
   * Потолок цены Apple из строки прайса CRM. Берём минимальную положительную
   * цену среди «Цена», «Цена (мой город)» и «Цена (города моей категории)»:
   * дороже прайса продавать нельзя.
   */
  function applePriceCap(service = {}) {
    const values = [service.price, service.cityPrice, service.categoryPrice]
      .map(money)
      .filter((value) => value > 0);
    return values.length ? Math.min(...values) : 0;
  }

  /** Скидка за количество услуг в пакете. */
  function packageDiscount(count) {
    const items = Math.max(0, Math.floor(Number(count) || 0));
    let discount = 0;
    for (const tier of PACKAGE_DISCOUNT_TIERS) {
      if (items >= tier.minItems) discount = tier.discount;
    }
    return discount;
  }

  /**
   * Пакетное предложение: сумма услуг, скидка за комплекс и защита маржи.
   * items: [{ price, cost }]; cost может быть 0 у Apple, если себестоимость
   * неизвестна. Итог никогда не выше суммы и не ниже minMargin.
   */
  function packageQuote(items, {
    minMargin = MIN_PACKAGE_MARGIN,
    discountTiers = PACKAGE_DISCOUNT_TIERS
  } = {}) {
    const list = (Array.isArray(items) ? items : []).map((item) => ({
      price: money(item && item.price),
      cost: money(item && item.cost)
    })).filter((item) => item.price > 0);
    const sum = list.reduce((total, item) => total + item.price, 0);
    const cost = list.reduce((total, item) => total + item.cost, 0);
    if (!sum) return { items: 0, sum: 0, cost: 0, discount: 0, final: 0, margin: 1, minFinal: 0, feasible: true };

    let discount = 0;
    for (const tier of discountTiers) {
      if (list.length >= tier.minItems) discount = Math.max(discount, Number(tier.discount) || 0);
    }
    const margin = Math.min(Math.max(Number(minMargin) || 0, 0), 0.95);
    const minFinal = margin > 0 ? cost / (1 - margin) : cost;
    // Если даже полная сумма не даёт нужную маржу, пакет невыгоден: помечаем
    // это флагом, но не продаём дороже суммы услуг.
    const feasible = minFinal <= sum;
    let final = Math.round(sum * (1 - discount));
    // Скидка не должна уводить пакет в минус или ниже минимальной маржи.
    final = Math.max(final, Math.ceil(minFinal));
    final = Math.min(final, sum);
    const effectiveDiscount = sum > 0 ? 1 - final / sum : 0;
    return {
      items: list.length,
      sum,
      cost,
      discount: Math.max(0, effectiveDiscount),
      final,
      margin: final > 0 ? (final - cost) / final : 0,
      minFinal,
      feasible
    };
  }

  // =========================================================================
  // Мощный гибкий движок формирования цены КП (kpLinePrice).
  //
  // Отличие от legacy `androidModulePrice` (зашитая таблица ANDROID_MODULE_TABLE):
  // здесь цена строится ПРОЗРАЧНО и полностью настраивается (`kpPricing.lineRules`).
  //
  //   цена_единицы =
  //       round( (себестоимость + markup_fixed) * multiplier * flagMultipliers )
  //       + add                       // фикс. надбавка на операцию (как +590)
  //     затем clamp(min,max), затем Apple-cap (не выше прайса CRM), затем floor.
  //
  // multiplier / markup / add / rounding / min / max — задаются НА КАЖДУЮ РАБОТУ
  // (тип запчасти/услуги `type`, `kind` module|outsource|service) с глобальным
  // `_default`. Аутсорсинг — отдельное правило `outsource`. Apple — `apple`.
  //
  // Legacy-режим (`kpPricing.pricingMode === "legacy"`) в KP по-прежнему вызывает
  // `androidModulePrice`/`androidOutsourcePrice`; движок ниже его не заменяет.
  // =========================================================================

  /** Адекватные множители по умолчанию (вместо агрессивных 1.8–2.4 + флаги). */
  const KP_DEFAULT_MULTIPLIER = 2; // ×2 себестоимости, как «нормальный прайс»
  const KP_DEFAULT_ADD = 590;      // операционная надбавка (как +590)
  const KP_DEFAULT_ROUNDING = "hundred-up"; // hundred-up|hundred|ten|none|integer|end-90 (alias ending-90)

  /** Рекомендованные правила на каждую работу (переопределяются в настройках). */
  const KP_WORK_DEFAULTS = Object.freeze({
    _default: Object.freeze({ multiplier: KP_DEFAULT_MULTIPLIER, markup: 0, add: KP_DEFAULT_ADD, rounding: KP_DEFAULT_ROUNDING, min: 0, max: null }),
    "Дисплей": Object.freeze({ multiplier: 2 }),
    "Аккумулятор": Object.freeze({ multiplier: 2 }),
    "Шлейф плата": Object.freeze({ multiplier: 2 }),
    // аутсорсинг: работу делает другой мастер + свои детали; отдельное правило
    "outsource": Object.freeze({ multiplier: 1.5, add: KP_DEFAULT_ADD, rounding: KP_DEFAULT_ROUNDING }),
    // Apple: выше прайса CRM не поднимаем (cap применяется отдельно); здесь наценка не нужна
    "apple": Object.freeze({ multiplier: 1, markup: 0, add: 0, rounding: "none", min: 0, max: null })
  });

  /** Множители флагов (сложность/риски/оригинальная ЗЧ) — настраиваемы. */
  const KP_FLAG_DEFAULTS = Object.freeze({ complexity: 1.2, risks: 1.15, original: 1.25 });

  /** Режим формирования цены КП: "smart" (движок ниже) | "legacy" (androidModulePrice). */
  const KP_PRICING_MODE_DEFAULT = "smart";

  function kpNum(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }

  /**
   * Вверх до ближайшего числа, оканчивающегося на 90 (…90):
   * наименьшее N >= value, где N % 100 == 90. Примеры: 1→90, 90→90,
   * 91→190, 190→190, 191→290, 590→590, 600→690, 11190→11190.
   */
  function kpRoundUpEnding90(value) {
    const v = Number(value);
    if (!Number.isFinite(v)) return 0;
    return Math.ceil((v - 90) / 100) * 100 + 90;
  }

  /** Округление цены. */
  function kpRound(value, mode) {
    const v = Number(value) || 0;
    const rounding = kpCanonicalRounding(mode);
    switch (rounding) {
      case "none": return v;
      case "integer": return Math.round(v);
      case "ten": return Math.round(v / 10) * 10;
      case "hundred": return Math.round(v / 100) * 100;
      case "end-90": return kpRoundUpEnding90(v);
      case "hundred-up":
      default: return Math.ceil(v / 100) * 100;
    }
  }

  function kpIsEnd90Rounding(rounding) {
    return rounding === "end-90" || rounding === "ending-90";
  }

  function kpCanonicalRounding(rounding) {
    return rounding === "ending-90" ? "end-90" : rounding; // alias; canonical: end-90
  }

  function kpIsObject(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
  }

  /**
   * Наложить `patch` на правило. `undefined` не затирает значения (это важно
   * для нормализованных настроек), а `flagMultipliers` сливается по ключам,
   * чтобы условие могло переопределить только complexity/risks/original.
   */
  function kpOverlay(rule, patch) {
    if (!kpIsObject(patch)) return rule || {};
    const out = { ...(rule || {}) };
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      if (key === "flagMultipliers" && kpIsObject(value)) {
        out.flagMultipliers = { ...(kpIsObject(out.flagMultipliers) ? out.flagMultipliers : {}), ...value };
      } else {
        out[key] = value;
      }
    }
    return out;
  }

  function kpRulesTable(rules) {
    return rules && kpIsObject(rules.workRules) ? rules.workRules : {};
  }

  /** Общая база: встроенный `_default` < пользовательский workRules._default < lineRules._default. */
  function kpGenericRule(rules) {
    const table = kpRulesTable(rules);
    return kpOverlay(kpOverlay(KP_WORK_DEFAULTS._default, table._default), rules && rules._default);
  }

  /** Поля, которые можно переопределить прямо в строке КП (line-specific override). */
  const KP_LINE_RULE_FIELDS = ["multiplier", "markup", "add", "rounding", "min", "max"];

  /**
   * Line-specific overrides: объект `input.ruleOverrides` (синонимы:
   * ruleOverride/lineRule/rule/overrides) и/или те же поля прямо в `input`.
   * Они применяются последними и потому перекрывают workRules.
   */
  function kpLineOverrides(input) {
    if (!kpIsObject(input)) return {};
    let out = {};
    for (const source of [input.ruleOverrides, input.ruleOverride, input.lineRule, input.rule, input.overrides]) {
      out = kpOverlay(out, source);
    }
    const direct = {};
    for (const key of KP_LINE_RULE_FIELDS) {
      if (input[key] !== undefined) direct[key] = input[key];
    }
    if (kpIsObject(input.flagMultipliers)) direct.flagMultipliers = input.flagMultipliers;
    return kpOverlay(out, direct);
  }

  function kpApplyLineOverrides(rule, input, ctx) {
    const overrides = kpLineOverrides(input);
    if (!Object.keys(overrides).length) return rule;
    const lineConditions = Array.isArray(overrides.conditions) ? overrides.conditions : [];
    const fields = { ...overrides };
    delete fields.conditions;
    let out = kpOverlay(rule, fields);
    for (const cond of lineConditions) {
      if (kpConditionMatch(cond, ctx)) out = kpOverlay(out, cond && cond.then);
    }
    return out;
  }

  /**
   * Правило для работы `type`+`kind`.
   * Приоритет: KP_WORK_DEFAULTS._default < workRules._default < rules._default
   *            < KP_WORK_DEFAULTS[key] < rules.workRules[key] < условия правила
   *            < line-specific overrides (input.ruleOverrides / поля input).
   * Условия применяются один раз, в порядке массива; сработавшие оверлеи
   * накладываются поверх правила.
   */
  /**
   * Контекст условий: тип/вид + все cost-поля из input (cost/price/partCost/
   * part_cost). Так условие с field:"partCost" сравнивается с ценой запчасти,
   * а не с общей себестоимостью строки.
   */
  function kpConditionCtx(input, type, kind, cost) {
    const ctx = { type, kind, cost };
    if (!kpIsObject(input)) return ctx;
    for (const key of KP_COST_FIELDS) {
      const value = input[key];
      if (value == null || value === "") continue;
      const n = kpFiniteNumber(value);
      if (Number.isFinite(n)) ctx[key] = n;
    }
    return ctx;
  }

  function kpWorkRule(type, kind, rules = {}, cost = 0, extraCtx = null) {
    const table = kpRulesTable(rules);
    const key = kind === "outsource" ? "outsource" : String(type || "");
    const builtIn = key && KP_WORK_DEFAULTS[key] ? KP_WORK_DEFAULTS[key] : {};
    const custom = key && kpIsObject(table[key]) ? table[key] : {};
    const merged = kpOverlay(kpOverlay(kpGenericRule(rules), builtIn), custom);
    const ctx = { type, kind, cost, ...(kpIsObject(extraCtx) ? extraCtx : {}) };
    return kpApplyConditions(merged, ctx, rules);
  }

  /**
   * Apple-правило. Отдельная функция, потому что Apple не должен случайно
   * наследовать type-правило (Дисплей/Аккумулятор) и не должен вычисляться дважды.
   * Приоритет: KP_WORK_DEFAULTS.apple < rules.workRules.apple (включая условия)
   *            < line-specific overrides. `_default` лежит ниже apple-дефолтов,
   *            поэтому его add/rounding не ломают Apple.
   */
  function kpAppleRule(type, kind, rules, cost, input) {
    const table = kpRulesTable(rules);
    const custom = kpIsObject(table.apple) ? table.apple : {};
    let rule = kpOverlay(kpOverlay(kpGenericRule(rules), KP_WORK_DEFAULTS.apple), custom);
    rule = kpApplyConditions(rule, kpConditionCtx(input, type, kind, cost), rules);
    return kpApplyLineOverrides(rule, input, kpConditionCtx(input, type, kind, cost));
  }

  /**
   * Дополнительные условия правила: массив.
   * Каждое условие: { field:"type"|"cost"|"kind"|..., op:">"|">="|"<"|"<="|"="|"!="|
   *   "contains"|"starts"|"between"|"range", value, valueTo?, matchType?, then }.
   * `matchType` (необязательный) ограничивает условие типом работы `ctx.type`
   * (регистронезависимо, пробелы обрезаются). `op:"between"` (alias `"range"`)
   * для числовых полей: `value`=min, `valueTo`=max, границы включительные.
   * Условия обрабатываются в порядке массива: сработавшее условие накладывает
   * свой `then` (multiplier/markup/add/rounding/min/max/flagMultipliers).
   * Так, правило типа «Дисплей» может содержать порог по себестоимости:
   *   {field:"cost",op:">=",value:5000,then:{multiplier:1.5}}.
   * Или по типу + цене:
   *   {matchType:"Дисплей",field:"cost",op:"between",value:500,valueTo:5000,then:{multiplier:1.5}}.
   */
  function kpApplyConditions(rule, ctx, rules) {
    const conds = rule && Array.isArray(rule.conditions) ? rule.conditions : [];
    if (!conds.length) return rule || {};
    let out = rule || {};
    for (const cond of conds) {
      if (kpConditionMatch(cond, ctx)) out = kpOverlay(out, cond && cond.then);
    }
    return out;
  }

  const KP_COST_FIELDS = ["cost", "price", "partCost", "part_cost"];

  function kpText(value) {
    return String(value == null ? "" : value).trim().toLowerCase();
  }

  /** Number без опасного `|| 0`: нечисловое значение превращается в NaN. */
  function kpFiniteNumber(value) {
    if (value == null || value === "") return NaN;
    const n = Number(value);
    return Number.isFinite(n) ? n : NaN;
  }

  function kpCostFromCtx(ctx) {
    if (!ctx || typeof ctx !== "object") return 0;
    for (const key of KP_COST_FIELDS) {
      if (ctx[key] != null) return ctx[key];
    }
    return 0;
  }

  /** Проверка одного условия (тип/вид + числовой порог / диапазон / строковое совпадение). */
  function kpConditionMatch(cond, ctx = {}) {
    if (!kpIsObject(cond)) return false;
    const field = String(cond.field || "cost").trim();
    const rawOp = String(cond.op || "=").trim().toLowerCase();
    const op = rawOp === "range" ? "between" : rawOp; // alias range→between; canonical: between
    const expected = cond.value;
    const isCost = KP_COST_FIELDS.includes(field);
    // Для cost-полей сначала берём именно запрошенное поле (partCost/price/
    // part_cost), и только если его нет в контексте — первое доступное значение
    // себестоимости. Иначе «цена ЗЧ» молча сравнивалась бы с общей себестоимостью.
    const actual = isCost
      ? (ctx && ctx[field] != null ? ctx[field] : kpCostFromCtx(ctx))
      : (ctx ? ctx[field] : undefined);
    const isText = field === "type" || field === "kind";
    const contains = op === "contains" || op === "includes";
    const starts = op === "starts" || op === "startswith" || op === "starts_with";

    // Необязательный per-type фильтр: matchType сверяется с ctx.type
    // регистронезависимо и с обрезкой пробелов. Пусто = не фильтровать.
    const matchType = kpText(cond.matchType);
    if (matchType && matchType !== kpText(ctx ? ctx.type : "")) return false;
    // Диапазоны (`between`/`range`) определены только для числовых полей.
    if (op === "between" && isText) return false;

    // Строковые операции регистронезависимы; для числовых полей они тоже
    // работают над строковым представлением (например, поиск подстроки в цене).
    if (isText || contains || starts) {
      const a = kpText(actual);
      const b = kpText(expected);
      if (contains) return b ? a.includes(b) : false;
      if (starts) return b ? a.startsWith(b) : false;
      switch (op) {
        case ">": return a > b;
        case ">=": return a >= b;
        case "<": return a < b;
        case "<=": return a <= b;
        case "!=":
        case "<>": return a !== b;
        case "=":
        case "==":
        case "===":
        default: return a === b;
      }
    }

    // Числовые сравнения NaN-safe: если фактическое или ожидаемое значение
    // не число, условие не срабатывает (никаких `Number(x) || 0`).
    const n = kpFiniteNumber(actual);
    const v = kpFiniteNumber(expected);
    if (!Number.isFinite(n) || !Number.isFinite(v)) return false;
    if (op === "between") {
      // `value`=min, `valueTo`=max, границы включительные. Отсутствующий/
      // некорректный valueTo безопасно сужает диапазон до value==value.
      const parsedValueTo = kpFiniteNumber(cond.valueTo);
      const valueTo = Number.isFinite(parsedValueTo) ? parsedValueTo : v;
      return n >= v && n <= valueTo;
    }
    switch (op) {
      case ">": return n > v;
      case ">=": return n >= v;
      case "<": return n < v;
      case "<=": return n <= v;
      case "!=":
      case "<>": return n !== v;
      case "=":
      case "==":
      case "===":
      default: return n === v;
    }
  }

  /**
   * Флаги + множители. Приоритет множителей:
   * KP_FLAG_DEFAULTS < rules.flagMultipliers < rule.flagMultipliers
   * (последнее позволяет условию переопределить только нужный флаг).
   */
  function kpFlagMultipliers(input, rules, rule) {
    const f = {
      ...KP_FLAG_DEFAULTS,
      ...(rules && kpIsObject(rules.flagMultipliers) ? rules.flagMultipliers : {}),
      ...(rule && kpIsObject(rule.flagMultipliers) ? rule.flagMultipliers : {})
    };
    const src = { ...(input || {}), ...(input && kpIsObject(input.flags) ? input.flags : {}) };
    return {
      complexity: src.complexity ? kpNum(f.complexity, KP_FLAG_DEFAULTS.complexity) : 1,
      risks: src.risks ? kpNum(f.risks, KP_FLAG_DEFAULTS.risks) : 1,
      original: src.original ? kpNum(f.original, KP_FLAG_DEFAULTS.original) : 1
    };
  }

  /**
   * Разобрать цену единицы в КП. Возвращает число.
   * @param {object} input { cost|partCost|price, type, kind, complexity, risks, original, flags, appleCap, listPrice }
   * @param {object} rules { workRules, flagMultipliers, rounding, add, appleCap } (из kpPricing.lineRules)
   */
  function kpLinePrice(input = {}, rules = {}) {
    return kpLinePriceInfo(input, rules).price;
  }

  /**
   * Полная прозрачная разбивка цены единицы.
   *
   * Публичная форма сохранена (price/base/markup/multiplier/flagFactor/added/
   * rounding/cap/ruleKey/flags/cost), добавлены только additive-поля для UI:
   * beforeRounding, afterRounding, beforeCap, afterCap, capApplied, minApplied,
   * maxApplied, beforeMinMax (и afterAdd/beforeFlags для Apple-порядка).
   */
  function kpLinePriceInfo(input = {}, rules = {}) {
    const cost = money(input.cost != null ? input.cost : (input.partCost != null ? input.partCost : input.price));
    const type = String(input.type || "");
    const kind = input.kind === "outsource" ? "outsource" : (input.kind === "service" ? "service" : "module");
    const isApple = Boolean(input.apple) || input.platform === "apple";
    const ruleKey = kind === "outsource" ? "outsource" : (isApple ? "apple" : type);

    // Apple: цена прайса/запчасти как есть, Apple-правило + условия; cap — жёсткий
    // потолок (применяется последним, выше прайса CRM поднимать нельзя).
    if (isApple) {
      const appleRule = kpAppleRule(type, kind, rules, cost, input);
      const listed = money(input.listPrice != null ? input.listPrice : cost);
      const baseList = listed > 0 ? listed : cost;
      const multiplier = kpNum(appleRule.multiplier, 1);
      const markup = kpNum(appleRule.markup, 0);
      const added = kpNum(appleRule.add, 0);
      const rounding = kpCanonicalRounding(appleRule.rounding || "none");
      const fl = kpFlagMultipliers(input, rules, appleRule);
      const flagFactor = fl.complexity * fl.risks * fl.original;
      const beforeRounding = baseList * multiplier + markup;
      const afterRounding = kpRound(beforeRounding, rounding);
      const beforeFlags = afterRounding + added;
      let price = beforeFlags * flagFactor;
      // Canonical end-90: финальная пере-калибровка до мин/макс и Apple-cap.
      // Если min/max или Apple-cap заданы, они применяются последними и могут
      // сдвинуть цену (тогда итог не обязан оканчиваться на 90; Apple-cap —
      // жёсткий потолок прайса CRM, его значение не округляется вверх до 90).
      if (kpIsEnd90Rounding(rounding)) price = kpRoundUpEnding90(Math.max(0, price));
      const beforeMinMax = price;
      let minApplied = false;
      let maxApplied = false;
      if (appleRule.min != null) {
        const min = kpNum(appleRule.min, 0);
        if (price < min) { price = min; minApplied = true; }
      }
      if (appleRule.max != null) {
        const max = kpNum(appleRule.max, Infinity);
        if (price > max) { price = max; maxApplied = true; }
      }
      const cap = money(input.appleCap != null ? input.appleCap : (rules.appleCap != null ? rules.appleCap : 0));
      const beforeCap = price;
      let capApplied = false;
      if (cap > 0 && price > cap) { price = cap; capApplied = true; }
      price = Math.max(0, price);
      return {
        price,
        base: baseList,
        markup,
        multiplier,
        flagFactor,
        added,
        rounding,
        cap: cap || null,
        ruleKey,
        flags: fl,
        cost,
        // additive: прозрачная разбивка
        beforeRounding,
        afterRounding,
        beforeFlags,
        afterAdd: beforeFlags,
        beforeMinMax,
        beforeCap,
        afterCap: price,
        capApplied,
        minApplied,
        maxApplied
      };
    }

    const rule = kpApplyLineOverrides(kpWorkRule(type, kind, rules, cost, kpConditionCtx(input, type, kind, cost)), input, kpConditionCtx(input, type, kind, cost));
    const markupFixed = kpNum(rule.markup, 0);       // фикс. надбавка к себестоимости
    const multiplier = kpNum(rule.multiplier, KP_DEFAULT_MULTIPLIER);
    const base = cost + markupFixed;
    const fl = kpFlagMultipliers(input, rules, rule);
    const flagFactor = fl.complexity * fl.risks * fl.original;
    const added = kpNum(rule.add != null ? rule.add : (rules.add != null ? rules.add : KP_DEFAULT_ADD), KP_DEFAULT_ADD);
    const rounding = kpCanonicalRounding(rule.rounding || rules.rounding || KP_DEFAULT_ROUNDING);
    const beforeRounding = base * multiplier * flagFactor;
    const afterRounding = kpRound(beforeRounding, rounding);
    const afterAdd = afterRounding + added;
    let price = afterAdd;
    // Canonical end-90: сначала учитываем `add`, затем пере-округляем итог
    // вверх до …90 ещё раз (add=0/markup=0 тоже оставляют цену на …90).
    // Опциональные min/max и Apple-cap применяются после этого и могут сдвинуть
    // итог, если явно заданы; иначе финальная цена оканчивается на 90.
    if (kpIsEnd90Rounding(rounding)) price = kpRoundUpEnding90(Math.max(0, price));
    const beforeMinMax = price;
    let minApplied = false;
    let maxApplied = false;
    if (rule.min != null) {
      const min = kpNum(rule.min, 0);
      if (price < min) { price = min; minApplied = true; }
    }
    if (rule.max != null) {
      const max = kpNum(rule.max, Infinity);
      if (price > max) { price = max; maxApplied = true; }
    }
    const cap = money(input.appleCap != null ? input.appleCap : (rules.appleCap != null ? rules.appleCap : 0));
    const beforeCap = price;
    let capApplied = false;
    if (cap > 0 && price > cap) { price = cap; capApplied = true; }
    price = Math.max(0, price);
    return {
      price,
      base,
      markup: markupFixed,
      multiplier,
      flagFactor,
      added,
      rounding,
      cap: cap || null,
      ruleKey,
      flags: fl,
      cost,
      // additive: прозрачная разбивка
      beforeRounding,
      afterRounding,
      beforeFlags: beforeRounding,
      afterAdd,
      beforeMinMax,
      beforeCap,
      afterCap: price,
      capApplied,
      minApplied,
      maxApplied
    };
  }

  GLOBAL.__cfPriceCalculator = Object.freeze({
    ANDROID_MODULE_TABLE,
    ANDROID_OUTSOURCE_TABLE,
    PACKAGE_DISCOUNT_TIERS,
    MIN_PACKAGE_MARGIN,
    money,
    findTier,
    roundUpHundred,
    androidModulePrice,
    androidOutsourcePrice,
    applePriceCap,
    packageDiscount,
    packageQuote,
    KP_DEFAULT_MULTIPLIER,
    KP_DEFAULT_ADD,
    KP_DEFAULT_ROUNDING,
    KP_WORK_DEFAULTS,
    KP_FLAG_DEFAULTS,
    KP_PRICING_MODE_DEFAULT,
    kpNum,
    kpRoundUpEnding90,
    kpRound,
    kpIsEnd90Rounding,
    kpCanonicalRounding,
    kpIsObject,
    kpOverlay,
    kpRulesTable,
    kpGenericRule,
    KP_LINE_RULE_FIELDS,
    kpLineOverrides,
    kpApplyLineOverrides,
    kpConditionCtx,
    kpWorkRule,
    kpAppleRule,
    kpApplyConditions,
    KP_COST_FIELDS,
    kpText,
    kpFiniteNumber,
    kpCostFromCtx,
    kpConditionMatch,
    kpFlagMultipliers,
    kpLinePrice,
    kpLinePriceInfo
  });
})();
