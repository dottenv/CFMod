// CFMod Todo — «резиновый» поиск. Чистая функция: последовательное совпадение
// символов с оценкой за подряд идущие символы/начало строки.

function fuzzyNorm(value) {
  return String(value === null || value === undefined ? "" : value)
    .toLowerCase()
    .replace(/[\s\u00a0\u200b]+/g, "");
}

function fuzzyScore(query, text) {
  const q = fuzzyNorm(query);
  const t = fuzzyNorm(text);
  if (!q) return 0;
  if (!t) return -1;

  const direct = t.indexOf(q);
  if (direct >= 0) {
    return Math.max(1, Math.round(1000 - direct * 2 - Math.max(0, t.length - q.length) * 0.5));
  }

  let qi = 0;
  let score = 0;
  let streak = 0;
  let first = -1;
  let last = -1;
  let gaps = 0;
  for (let i = 0; i < t.length && qi < q.length; i += 1) {
    if (t[i] === q[qi]) {
      if (first < 0) first = i;
      if (last >= 0 && i - last > 1) gaps += i - last - 1;
      streak += 1;
      score += 12 + Math.min(streak, 5) * 3;
      last = i;
      qi += 1;
    } else {
      streak = 0;
    }
  }
  if (qi < q.length) return -1;
  if (first === 0) score += 40;
  score -= gaps * 2;
  score -= Math.max(0, t.length - q.length) * 0.2;
  return Math.max(1, Math.round(score));
}

function fuzzySearch(items, query, getText) {
  const list = Array.isArray(items) ? items : [];
  const q = String(query || "").trim();
  if (!q) return list.slice();
  return list
    .map((item, index) => ({
      item,
      index,
      score: fuzzyScore(q, typeof getText === "function" ? getText(item) : item)
    }))
    .filter((entry) => entry.score >= 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.item);
}

export { fuzzyNorm, fuzzyScore, fuzzySearch };
