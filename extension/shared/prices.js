// Компактное представление «цена → поставщик» для позиций прайс-листа CrmFix.
// Парсинг конкретного DOM живёт в адаптерах; здесь только нормализация,
// дедупликация, сопоставление и сортировка. Чистый модуль.

import { normName } from "./reconcile.js";
import { parsePrice, money } from "./format.js";

/** Одна цена одного поставщика. Возвращает null для мусорных строк. */
export function normalizePriceOffer(raw) {
  if (!raw || typeof raw !== "object") return null;
  const name = String(raw.name || raw.title || raw.partName || "").trim();
  const price = parsePrice(raw.price ?? raw.value ?? raw.purchasePrice);
  if (!name || !Number.isFinite(price) || price < 0) return null;

  return {
    key: normName(name),
    name,
    price: Math.round(price * 100) / 100,
    supplier: String(raw.supplier || raw.supplierKey || raw.label || "").trim(),
    unit: String(raw.unit || raw.measure || "").trim(),
    url: String(raw.href || raw.url || "").trim(),
    article: String(raw.article || raw.sku || raw.code || "").trim(),
    productId: raw.productId ?? raw.id ?? null,
    basketItemId: raw.basketItemId ?? null
  };
}

/**
 * Сгруппировать предложения по нормализованному названию.
 * Одинаковые «поставщик + цена» схлопываются, предложения сортируются
 * по возрастанию цены — первой идёт лучшая.
 */
export function groupPriceOffers(rows) {
  const groups = new Map();

  for (const raw of rows || []) {
    const offer = normalizePriceOffer(raw);
    if (!offer) continue;
    if (!groups.has(offer.key)) {
      groups.set(offer.key, { key: offer.key, name: offer.name, offers: [], best: null });
    }
    const group = groups.get(offer.key);
    const dup = group.offers.some((o) => o.supplier === offer.supplier && o.price === offer.price);
    if (!dup) group.offers.push(offer);
  }

  for (const group of groups.values()) {
    group.offers.sort((a, b) => a.price - b.price || a.supplier.localeCompare(b.supplier, "ru"));
    group.best = group.offers[0] || null;
  }
  return groups;
}

/** «1 250 ₽ · Моба» — то, что показывается в мини-дропдауне. */
export function offerLabel(offer) {
  if (!offer) return "—";
  return `${money(offer.price)} ₽${offer.unit ? ` / ${offer.unit}` : ""} · ${offer.supplier || "поставщик"}`;
}

/** Плоский список для UI: лучшая цена + все варианты строками. */
export function compactPriceView(groups) {
  return [...(groups || new Map()).values()]
    .map((g) => ({
      key: g.key,
      name: g.name,
      best: g.best ? offerLabel(g.best) : "—",
      bestPrice: g.best ? g.best.price : null,
      offers: g.offers.map(offerLabel)
    }))
    .sort((a, b) => (a.bestPrice ?? Infinity) - (b.bestPrice ?? Infinity) || a.name.localeCompare(b.name, "ru"));
}

/** Найти предложения по названию позиции (по нормализованному ключу). */
export function offersForName(groups, name) {
  const group = (groups || new Map()).get(normName(name));
  return group ? group.offers : [];
}

const STOP_WORDS = new Set([
  "для", "в", "с", "на", "и", "или", "the", "het", "de", "van", "mit", "fur", "for",
  "мобильных", "устройств", "телефона", "телефонов", "смартфона", "оригинал", "original"
]);

function tokens(text) {
  return normName(text)
    .split(/[^a-z0-9а-я]+/i)
    .filter((t) => t.length >= 3 && !STOP_WORDS.has(t));
}

/**
 * Нечёткое сопоставление строки прайс-листа CrmFix с предложениями поставщиков.
 * Названия почти никогда не совпадают дословно: у поставщика длиннее модель,
 * у CrmFix — «Замена дисплея в сборе». Поэтому считаем долю общих слов от
 * короткой строки и требуем минимум два совпадения (или одно очень редкое,
 * например артикул). Возвращаем предложения, отсортированные по цене.
 */
export function findOffersForText(groups, text, { minScore = 0.5, limit = 5 } = {}) {
  const want = tokens(text);
  if (!want.length) return [];
  const wantSet = new Set(want);
  const scored = [];

  for (const group of (groups || new Map()).values()) {
    const have = tokens(group.name);
    if (!have.length) continue;
    const haveSet = new Set(have);
    let shared = 0;
    for (const t of wantSet) if (haveSet.has(t)) shared += 1;
    const score = shared / Math.min(wantSet.size, haveSet.size || 1);
    if (shared >= 2 && score >= minScore) {
      scored.push({ group, score });
    }
  }

  scored.sort((a, b) => b.score - a.score || (a.group.best?.price ?? Infinity) - (b.group.best?.price ?? Infinity));
  return scored.slice(0, limit).flatMap((x) => x.group.offers);
}
