/**
 * kpPricing — настройки ценообразования модуля КП (коммерческое предложение).
 * Хранится на сервере (state.json), выставляется в веб-клиенте с учётом ролей,
 * АВТОМАТИЧЕСКИ подтягивается расширением CFMod в свои настройки (kpLoadPricing).
 *
 * Форма совместима с расширением (kpPricing):
 *   { minMargin, discountTiers: [{minItems, discount}], pricingMode: 'smart'|'legacy', lineRules }
 */
export const KP_PRICING_DEFAULT = Object.freeze({
  minMargin: 0.25,
  discountTiers: [
    { minItems: 2, discount: 0.03 },
    { minItems: 3, discount: 0.05 },
    { minItems: 4, discount: 0.08 },
    { minItems: 5, discount: 0.1 }
  ],
  pricingMode: "smart",
  lineRules: { _default: { multiplier: 2, markup: 0, add: 590, rounding: "hundred-up", min: 0, max: null }, workRules: {} }
});

const ROUNDING = new Set(["hundred-up", "hundred", "ten", "integer", "none", "end-90"]);
const COND_FIELDS = new Set(["type", "cost", "kind", "partCost", "price", "part_cost"]);
const COND_OPS = new Set([">", ">=", "<", "<=", "=", "!=", "contains", "starts", "between"]);
const FLAG_KEYS = new Set(["complexity", "risks", "original"]);

function normalizeRoundingMode(value) {
  return value === "ending-90" ? "end-90" : value; // alias; canonical: end-90
}

function num(value, fallback) { const n = Number(value); return Number.isFinite(n) ? n : fallback; }
function clamp(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}
function nonNeg(value, fallback) { return clamp(value, 0, 1000000, fallback); }
function finiteOrNull(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeConditionScalar(raw) {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0;
  if (typeof raw === "string") return raw.trim();
  if (typeof raw === "boolean") return raw;
  if (raw == null) return "";
  return String(raw);
}

function normalizeConditionValueTo(raw) {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed !== "") {
      const asNumber = Number(trimmed);
      if (Number.isFinite(asNumber)) return asNumber;
    }
    return trimmed;
  }
  if (typeof raw === "boolean") return raw;
  if (raw == null) return "";
  return String(raw);
}

function normalizeKpCondition(c) {
  if (!c || typeof c !== "object") return null;
  const field = COND_FIELDS.has(c.field) ? c.field : "cost";
  let rawOp = String(c.op || "=").trim().toLowerCase();
  if (rawOp === "range") rawOp = "between"; // alias range→between; canonical: between
  const op = COND_OPS.has(rawOp) ? rawOp : "=";
  const thenIn = c.then && typeof c.then === "object" && !Array.isArray(c.then) ? c.then : null;
  const then = {};
  if (thenIn) {
    if (thenIn.multiplier != null && thenIn.multiplier !== "") then.multiplier = clamp(thenIn.multiplier, 0, 100, 0);
    if (thenIn.markup != null && thenIn.markup !== "") then.markup = clamp(thenIn.markup, -1000000, 1000000, 0);
    // add=0 и отрицательные значения допустимы; ничего не приводит add к положительному.
    if (thenIn.add != null && thenIn.add !== "") then.add = clamp(thenIn.add, -1000000, 1000000, 0);
    if (thenIn.min != null && thenIn.min !== "") then.min = clamp(thenIn.min, 0, 100000000, 0);
    if (thenIn.max != null && thenIn.max !== "") then.max = clamp(thenIn.max, 0, 100000000, 0);
    if (thenIn.rounding != null) {
      const rounding = normalizeRoundingMode(thenIn.rounding);
      if (ROUNDING.has(rounding)) then.rounding = rounding;
    }
    const flagMultipliers = normalizeFlagMultipliers(thenIn.flagMultipliers);
    if (flagMultipliers) then.flagMultipliers = flagMultipliers;
  }
  const value = normalizeConditionScalar(c.value);
  const matchType = c.matchType == null ? "" : String(c.matchType).trim();
  const cond = { field, op, value, then };
  if (matchType) cond.matchType = matchType; // per-type; matching is case-insensitive + trimmed
  if (c.valueTo != null && c.valueTo !== "") {
    const valueTo = normalizeConditionValueTo(c.valueTo);
    if (valueTo !== "") cond.valueTo = valueTo; // inclusive max for op="between"; preserve ranges
  }
  return cond;
}

function normalizeFlagMultipliers(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const fm = {};
  for (const [k, fv] of Object.entries(value)) {
    if (!FLAG_KEYS.has(k)) continue;
    const n = Number(fv);
    if (Number.isFinite(n) && n >= 0 && n <= 100) fm[k] = n;
  }
  return Object.keys(fm).length ? fm : undefined;
}

function normalizeRule(rule, defaults, allowUndefined) {
  const src = rule && typeof rule === "object" && !Array.isArray(rule) ? rule : {};
  const out = {};
  // multiplier
  if (src.multiplier != null && src.multiplier !== "") out.multiplier = clamp(src.multiplier, 0, 100, defaults.multiplier ?? 0);
  else if (!allowUndefined) out.multiplier = clamp(defaults.multiplier, 0, 100, 0);
  // markup
  if (src.markup != null && src.markup !== "") out.markup = clamp(src.markup, -1000000, 1000000, defaults.markup ?? 0);
  else if (!allowUndefined) out.markup = clamp(defaults.markup, -1000000, 1000000, 0);
  // add
  if (src.add != null && src.add !== "") out.add = clamp(src.add, -1000000, 1000000, defaults.add ?? 0);
  else if (src.add === "" && !allowUndefined) out.add = 0; // blank add для _default = add removed
  else if (!allowUndefined) out.add = clamp(defaults.add, -1000000, 1000000, 0);
  // rounding
  if (src.rounding != null) {
    const rounding = normalizeRoundingMode(src.rounding);
    if (ROUNDING.has(rounding)) out.rounding = rounding;
    else if (!allowUndefined) out.rounding = normalizeRoundingMode(defaults.rounding) || "hundred-up";
  } else if (!allowUndefined) out.rounding = normalizeRoundingMode(defaults.rounding) || "hundred-up";
  // min/max
  if (src.min != null && src.min !== "") out.min = clamp(src.min, 0, 100000000, defaults.min ?? 0);
  else if (!allowUndefined) out.min = clamp(defaults.min, 0, 100000000, 0);
  if (src.max == null || src.max === "") {
    if (!allowUndefined) out.max = defaults.max ?? null;
  } else {
    const mx = finiteOrNull(src.max);
    out.max = mx == null ? (allowUndefined ? undefined : null) : clamp(mx, 0, 100000000, mx);
  }
  // flagMultipliers
  const fm = normalizeFlagMultipliers(src.flagMultipliers);
  if (fm) out.flagMultipliers = fm;
  // conditions
  if (Array.isArray(src.conditions)) {
    const conds = src.conditions.map(normalizeKpCondition).filter(Boolean);
    if (conds.length) out.conditions = conds;
    else if (!allowUndefined) out.conditions = [];
  }
  // preserve unknown fields on rule (non-destructive) except known ones handled
  for (const [k, v] of Object.entries(src)) {
    if (["multiplier","markup","add","rounding","min","max","flagMultipliers","conditions"].includes(k)) continue;
    if (!(k in out)) out[k] = v;
  }
  if (allowUndefined) {
    for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  }
  return out;
}

function normalizeKpLineRules(value) {
  const baseDefault = KP_PRICING_DEFAULT.lineRules._default;
  const src = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const _default = normalizeRule(src._default && typeof src._default === "object" ? src._default : {}, baseDefault, false);
  // ensure defaults exist
  if (typeof _default.multiplier !== "number") _default.multiplier = baseDefault.multiplier;
  if (typeof _default.markup !== "number") _default.markup = baseDefault.markup;
  if (typeof _default.add !== "number") _default.add = baseDefault.add;
  if (typeof _default.rounding !== "string") _default.rounding = baseDefault.rounding;
  if (typeof _default.min !== "number") _default.min = baseDefault.min;
  if (!("max" in _default)) _default.max = baseDefault.max;

  const workRules = {};
  const wr = src.workRules && typeof src.workRules === "object" && !Array.isArray(src.workRules) ? src.workRules : {};
  for (const [key, rule] of Object.entries(wr)) {
    if (!key || key === "_default" || !rule || typeof rule !== "object" || Array.isArray(rule)) continue;
    const normalized = normalizeRule(rule, _default, true);
    if (Object.keys(normalized).length) workRules[key] = normalized;
  }

  const out = { _default, workRules };
  // preserve unrelated top-level lineRules fields (custom keys) by sanitizing if they look like rules
  for (const [key, val] of Object.entries(src)) {
    if (key === "_default" || key === "workRules") continue;
    if (val && typeof val === "object" && !Array.isArray(val)) {
      out[key] = normalizeRule(val, _default, true);
      // keep object even if empty? no - but preserve unknown structure by falling back
      if (!Object.keys(out[key]).length) out[key] = { ...val };
    } else {
      out[key] = val;
    }
  }
  return out;
}

export function normalizeKpPricing(value) {
  const base = KP_PRICING_DEFAULT;
  const v = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const minMargin = clamp(v.minMargin, 0, 0.95, base.minMargin);
  let discountTiers = Array.isArray(v.discountTiers)
    ? v.discountTiers.map((t) => ({
        minItems: Math.max(1, Math.floor(num(t && t.minItems, 0))),
        discount: clamp(t && t.discount, 0, 0.95, 0)
      })).filter((t) => t.minItems >= 1).sort((a, b) => a.minItems - b.minItems)
    : base.discountTiers.map((x) => ({ ...x }));
  // один порог на minItems; монотонность
  const seen = new Set();
  discountTiers = discountTiers.filter((t) => { if (seen.has(t.minItems)) return false; seen.add(t.minItems); return true; });
  let max = 0; for (const t of discountTiers) { if (t.discount < max) t.discount = max; max = t.discount; }
  if (!discountTiers.length) discountTiers = base.discountTiers.map((x) => ({ ...x }));
  const pricingMode = v.pricingMode === "legacy" ? "legacy" : "smart";
  const lineRules = normalizeKpLineRules(v.lineRules);
  return { minMargin, discountTiers, pricingMode, lineRules };
}
