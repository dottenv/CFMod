// Агрегация корзин поставщиков. Чистый модуль: адаптеры только отдают
// строки вида { name, qty, price, sku, href }, всё остальное здесь.

import { normName } from "./reconcile.js";
import { parsePrice, parseQty } from "./format.js";

export function normalizeCartLine(raw, supplier) {
  if (!raw || typeof raw !== "object") return null;
  const name = String(raw.name || raw.title || raw.product_name || raw.partName || "").trim();
  const key = normName(name);
  if (!key) return null;

  const price = parsePrice(raw.price ?? raw.unitPrice ?? raw.unit_price ?? raw.amount);
  return {
    key,
    name,
    supplier: String(raw.supplier || raw.supplierKey || supplier || "").trim(),
    qty: parseQty(raw.qty ?? raw.quantity ?? raw.count ?? 1),
    price: Number.isFinite(price) ? price : 0,
    sku: String(raw.sku || raw.code || raw.article || raw.variant_name || "").trim(),
    url: String(raw.href || raw.url || "").trim()
  };
}

/** Схлопываем одинаковые позиции одного поставщика, суммируя количество. */
export function mergeCartLines(lines) {
  const map = new Map();
  for (const raw of lines || []) {
    const line = normalizeCartLine(raw);
    if (!line) continue;
    const id = `${line.supplier}\u0001${line.key}\u0001${line.sku}`;
    const found = map.get(id);
    if (found) {
      found.qty += line.qty;
      if (!found.price && line.price) found.price = line.price;
    } else {
      map.set(id, { ...line });
    }
  }
  return [...map.values()].sort(
    (a, b) => a.supplier.localeCompare(b.supplier, "ru") || a.name.localeCompare(b.name, "ru")
  );
}

export function cartBySupplier(lines) {
  const map = new Map();
  for (const line of mergeCartLines(lines)) {
    if (!map.has(line.supplier)) map.set(line.supplier, []);
    map.get(line.supplier).push(line);
  }
  return map;
}

export function cartTotals(lines) {
  const list = mergeCartLines(lines);
  const amount = list.reduce((s, l) => s + l.qty * l.price, 0);
  return {
    positions: list.length,
    qty: list.reduce((s, l) => s + l.qty, 0),
    amount: Math.round(amount * 100) / 100,
    suppliers: new Set(list.map((l) => l.supplier)).size
  };
}
