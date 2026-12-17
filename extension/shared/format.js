// Мелкие чистые утилиты форматирования, общие для цен и корзины.
// Без DOM/chrome.* — можно проверять в Node.

/** «1 234,56 ₽», «1.234,56», «1234.56», 1234.56 → число. */
export function parsePrice(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
  let s = String(value ?? "")
    .replace(/[\s\u00a0]/g, "")
    .replace(/[^\d.,-]/g, "");
  if (!s) return NaN;
  if (s.includes(",") && s.includes(".")) {
    // «1.234,56» — точка разделитель тысяч, запятая — дроби.
    s = s.replace(/\./g, "").replace(",", ".");
  } else if (s.includes(",")) {
    s = s.replace(",", ".");
  }
  return Number(s);
}

/** Целое неотрицательное количество; пустое/мусор → 1. */
export function parseQty(value) {
  const n = Number(String(value ?? "").replace(",", ".").replace(/[^\d.-]/g, ""));
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 1;
}

export function money(value) {
  return new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(value || 0);
}
