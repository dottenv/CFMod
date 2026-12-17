
import { normalizePartMappings } from "../shared/mappings.js";
import { DEFAULT_ORDER_DEFAULTS, normalizeOrderDefaults } from "../shared/order-options.js";
import { KEEPALIVE_ALARM, normalizeKeepAlive } from "../shared/supplier-tabs.js";
import { KP_PRICING_MODE_DEFAULT, KP_WORK_DEFAULTS, MIN_PACKAGE_MARGIN, PACKAGE_DISCOUNT_TIERS } from "../shared/price-calculator.js";
import { normalizeSupplierLinks } from "./supplier-links.js";

export const AUTO_CHECK_ALARM = "auto-check";
export const DEFAULT_SETTINGS = {
  daysBack: 14,
  windowBeforeDays: 1,
  windowAfterDays: 21,
  autoCheck: true,
  autoCheckMinutes: 10,
  // Режим сверки обязателен и выбирается явно:
  //   courier  — результат сверки только создаёт задания курьера,
  //              приход в склад делает курьер/приём;
  //   autonomous — сверка сама выполняет приход (runApply + команды курьера).
  checkMode: "courier",
  useSumMatch: true,
  // Допуск при сверке по сумме, % (закупка может отличаться от цены поставщика).
  sumTolerancePercent: 3,
  // Связки «поставщик CRM → парсер сайта». null = ещё не настраивали,
  // тогда используются разумные значения по умолчанию (совместимость).
  supplierLinks: null,
  // Удержание вкладок поставщиков: держим вкладки открытыми, закрепляем и
  // периодически перезагружаем неактивные, чтобы сессии не протухали.
  // Замена автологина — сайты с антиботом не дают логиниться программно.
  supplierKeepAlive: true,
  supplierKeepAliveMinutes: 10,
  // Основной склад CrmFix участвует в поиске «Маркета» как внутренний поставщик.
  mainWarehouse: true,
  // Правила для незнакомой номенклатуры: нормализованное название →
  // { folderId, folderName, typeId, deviceModel, deviceModelId, works }.
  // Заполняется пользователем в попапе, чтобы новые запчасти не попадали
  // в случайную группу и создавались с нужной моделью/работами.
  partMappings: {},
  // Оформление заказов у поставщиков: значения по умолчанию. Конкретная
  // связка может переопределить их своими fulfillment/payment (пусто = наследовать).
  orderDefaults: { ...DEFAULT_ORDER_DEFAULTS },
  // Коммерческое предложение (КП): конструктор скидок за комплекс + минимальная маржа.
  // discountTiers: [{minItems, discount}]; discount — доля 0..0.95. По умолчанию
  // 2→3%,3→5%,4→8%,5→10%; мин. маржа 25%. Используется движком packageQuote.
  kpPricing: defaultKpPricing()
};

/** Копия прайс-правил КП по умолчанию. */
export function defaultKpPricing() {
  return {
    minMargin: MIN_PACKAGE_MARGIN,
    discountTiers: PACKAGE_DISCOUNT_TIERS.map((tier) => ({ minItems: tier.minItems, discount: tier.discount })),
    pricingMode: KP_PRICING_MODE_DEFAULT,
    lineRules: { _default: { ...KP_WORK_DEFAULTS._default }, workRules: {} }
  };
}

/** Нормализация конструктора скидок/маржи КП. */
export function normalizeKpPricing(value) {
  const base = defaultKpPricing();
  const input = value && typeof value === "object" ? value : {};
  const minMarginRaw = Number(input.minMargin);
  const minMargin = Number.isFinite(minMarginRaw) ? Math.min(Math.max(minMarginRaw, 0), 0.95) : base.minMargin;
  let discountTiers = Array.isArray(input.discountTiers) ? input.discountTiers : base.discountTiers;
  discountTiers = discountTiers
    .map((tier) => {
      const minItems = Math.max(1, Math.floor(Number(tier && tier.minItems) || 0));
      const discountRaw = Number(tier && tier.discount);
      const discount = Number.isFinite(discountRaw) ? Math.min(Math.max(discountRaw, 0), 0.95) : 0;
      return { minItems, discount };
    })
    .filter((tier) => tier.minItems >= 1);
  // один порог на значение minItems; сортируем по возрастанию
  const seen = new Set();
  discountTiers = discountTiers
    .sort((a, b) => a.minItems - b.minItems)
    .filter((tier) => { if (seen.has(tier.minItems)) return false; seen.add(tier.minItems); return true; });
  // монотонность: скидка не уменьшается с ростом количества
  let max = 0;
  for (const tier of discountTiers) { if (tier.discount < max) tier.discount = max; max = tier.discount; }
  if (!discountTiers.length) discountTiers = base.discountTiers.map((tier) => ({ ...tier }));
  const pricingMode = input.pricingMode === "legacy" ? "legacy" : (input.pricingMode === "smart" ? "smart" : base.pricingMode);
  const lineRules = input.lineRules && typeof input.lineRules === "object" ? normalizeKpLineRules(input.lineRules) : base.lineRules;
  return { minMargin, discountTiers, pricingMode, lineRules };
}

/** Нормализация lineRules конструктора цены. */
const ROUNDING = new Set(["hundred-up", "hundred", "ten", "integer", "none", "end-90"]);
const COND_FIELDS = new Set(["type", "cost", "kind", "partCost", "price", "part_cost"]);
const COND_OPS = new Set([">", ">=", "<", "<=", "=", "!=", "contains", "starts", "between"]);
const FLAG_KEYS = new Set(["complexity", "risks", "original"]);

function normalizeRoundingMode(value) {
  return value === "ending-90" ? "end-90" : value; // alias; canonical: end-90
}

function clamp(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}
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
  if (src.multiplier != null && src.multiplier !== "") out.multiplier = clamp(src.multiplier, 0, 100, defaults.multiplier ?? 0);
  else if (!allowUndefined) out.multiplier = clamp(defaults.multiplier, 0, 100, 0);
  if (src.markup != null && src.markup !== "") out.markup = clamp(src.markup, -1000000, 1000000, defaults.markup ?? 0);
  else if (!allowUndefined) out.markup = clamp(defaults.markup, -1000000, 1000000, 0);
  if (src.add != null && src.add !== "") out.add = clamp(src.add, -1000000, 1000000, defaults.add ?? 0);
  else if (src.add === "" && !allowUndefined) out.add = 0; // blank add для _default = add removed
  else if (!allowUndefined) out.add = clamp(defaults.add, -1000000, 1000000, 0);
  if (src.rounding != null) {
    const rounding = normalizeRoundingMode(src.rounding);
    if (ROUNDING.has(rounding)) out.rounding = rounding;
    else if (!allowUndefined) out.rounding = normalizeRoundingMode(defaults.rounding) || "hundred-up";
  } else if (!allowUndefined) out.rounding = normalizeRoundingMode(defaults.rounding) || "hundred-up";
  if (src.min != null && src.min !== "") out.min = clamp(src.min, 0, 100000000, defaults.min ?? 0);
  else if (!allowUndefined) out.min = clamp(defaults.min, 0, 100000000, 0);
  if (src.max == null || src.max === "") {
    if (!allowUndefined) out.max = defaults.max ?? null;
  } else {
    const mx = finiteOrNull(src.max);
    out.max = mx == null ? (allowUndefined ? undefined : null) : clamp(mx, 0, 100000000, mx);
  }
  const fm = normalizeFlagMultipliers(src.flagMultipliers);
  if (fm) out.flagMultipliers = fm;
  if (Array.isArray(src.conditions)) {
    const conds = src.conditions.map(normalizeKpCondition).filter(Boolean);
    if (conds.length) out.conditions = conds;
    else if (!allowUndefined) out.conditions = [];
  }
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
  const base = { ...KP_WORK_DEFAULTS._default };
  const src = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const _default = normalizeRule(src._default && typeof src._default === "object" ? src._default : {}, base, false);
  if (typeof _default.multiplier !== "number") _default.multiplier = base.multiplier;
  if (typeof _default.markup !== "number") _default.markup = base.markup || 0;
  if (typeof _default.add !== "number") _default.add = base.add || 0;
  if (typeof _default.rounding !== "string") _default.rounding = base.rounding || "hundred-up";
  if (typeof _default.min !== "number") _default.min = base.min || 0;
  if (!("max" in _default)) _default.max = base.max ?? null;

  const workRules = {};
  const wr = src.workRules && typeof src.workRules === "object" && !Array.isArray(src.workRules) ? src.workRules : {};
  for (const [key, rule] of Object.entries(wr)) {
    if (!key || key === "_default" || !rule || typeof rule !== "object" || Array.isArray(rule)) continue;
    const normalized = normalizeRule(rule, _default, true);
    if (Object.keys(normalized).length) workRules[key] = normalized;
  }

  const out = { _default, workRules };
  // preserve unrelated top-level lineRules fields (custom keys) by sanitizing rule-like objects
  for (const [key, val] of Object.entries(src)) {
    if (key === "_default" || key === "workRules") continue;
    if (val && typeof val === "object" && !Array.isArray(val)) {
      out[key] = normalizeRule(val, _default, true);
      if (!Object.keys(out[key]).length) out[key] = { ...val };
    } else {
      out[key] = val;
    }
  }
  return out;
}

// ---------- chrome helpers ----------

export function matchesHost(url, kind) {
  if (!url) return false;
  try {
    const u = new URL(url);
    if (kind === "crmfix") {
      if (u.hostname === "crmfix.ru") return true;
      if (!/(^|\.)crmfix\.ru$/i.test(u.hostname)) return false;
      return !u.hostname.startsWith("training.") && !u.hostname.startsWith("api.");
    }
  } catch (_) {
    return false;
  }
  return false;
}

export async function findCrmfixTab() {
  const tabs = await chrome.tabs.query({});
  const candidates = tabs.filter((t) => matchesHost(t.url, "crmfix"));
  if (!candidates.length) return null;
  return candidates.find((t) => t.active) || candidates[0];
}

const FILES = { crmfix: "content/crmfix.js" };

export async function sendToTab(tabId, kind, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch (_) {
    await chrome.scripting.executeScript({ target: { tabId }, files: [FILES[kind]] });
    return await chrome.tabs.sendMessage(tabId, message);
  }
}

/**
 * Разослать сообщение всем открытым вкладкам CrmFix. Ошибки глушим: вкладки
 * может не быть, а контент-скрипт — не загрузиться. Отдельных окон расширения
 * больше нет — весь UI живёт внутри самой CRM.
 */
export async function notifyCrmfix(message) {
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({
      url: ["https://crmfix.ru/*", "https://*.crmfix.ru/*"]
    });
  } catch (_) {
    return;
  }
  for (const tab of tabs) {
    if (!tab || tab.id == null) continue;
    try {
      await chrome.tabs.sendMessage(tab.id, message);
    } catch (_) {
      /* вкладка без контент-скрипта — пропускаем */
    }
  }
}

export async function getSettings() {
  const stored = await chrome.storage.local.get({ settings: DEFAULT_SETTINGS });
  const settings = { ...DEFAULT_SETTINGS, ...(stored.settings || {}) };
  settings.supplierLinks = normalizeSupplierLinks(settings.supplierLinks);
  settings.partMappings = normalizePartMappings(settings.partMappings);
  settings.orderDefaults = normalizeOrderDefaults(settings.orderDefaults);
  settings.kpPricing = normalizeKpPricing(settings.kpPricing);
  return settings;
}

export async function saveSettings(patch) {
  const previous = await getSettings();
  const next = { ...previous, ...patch };
  next.supplierLinks = normalizeSupplierLinks(next.supplierLinks);
  next.partMappings = normalizePartMappings(next.partMappings);
  next.orderDefaults = normalizeOrderDefaults(next.orderDefaults);
  next.kpPricing = normalizeKpPricing(next.kpPricing);

  await chrome.storage.local.set({ settings: next });
  await syncAlarm(next);
  await syncKeepAliveAlarm(next);
  return next;
}
export async function syncAlarm(settings) {
  const current = await chrome.alarms.get(AUTO_CHECK_ALARM);
  if (!settings.autoCheck) {
    if (current) await chrome.alarms.clear(AUTO_CHECK_ALARM);
    return;
  }
  const minutes = Math.max(5, Number(settings.autoCheckMinutes) || 10);
  if (!current || current.periodInMinutes !== minutes) {
    await chrome.alarms.create(AUTO_CHECK_ALARM, { periodInMinutes: minutes, delayInMinutes: 1 });
  }
}

/** Будильник удержания сессий поставщиков (замена автологина). */
export async function syncKeepAliveAlarm(settings) {
  const { enabled, minutes } = normalizeKeepAlive(settings);
  const current = await chrome.alarms.get(KEEPALIVE_ALARM);
  if (!enabled) {
    if (current) await chrome.alarms.clear(KEEPALIVE_ALARM);
    return;
  }
  if (!current || current.periodInMinutes !== minutes) {
    await chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: minutes, delayInMinutes: 1 });
  }
}
