/**
 * CFMod — чистые хелперы боковых фильтров поиска запчастей.
 *
 * Классический content-скрипт: без import/export, публикует объект
 * window.__cfPartsFilters с пятью методами. В среде без window (Node/vm)
 * тот же объект публикуется на globalThis. Chrome API, DOM и сеть не нужны.
 */
(() => {
  "use strict";

  const GLOBAL = typeof window !== "undefined" && window ? window : globalThis;
  const METHODS = [
    "supplierLabel",
    "categoryItems",
    "warehouseOptions",
    "supplierItems",
    "sectionState"
  ];

  // Повторное вычисление не должно перезаписывать уже выданный API.
  const previous = GLOBAL && GLOBAL.__cfPartsFilters;
  if (previous && METHODS.every((name) => typeof previous[name] === "function")) return;

  // Строка из поля записи: пустые, составные и нечисловые значения игнорируем.
  function toText(value) {
    if (value === null || value === undefined) return "";
    if (typeof value === "string") return value.trim();
    if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
    return "";
  }

  // Число счётчика: конечное неотрицательное целое без перехода через MAX_SAFE_INTEGER.
  function safeCount(value) {
    const num = Number(value);
    if (!Number.isFinite(num) || num <= 0) return 0;
    return Math.min(Math.floor(num), Number.MAX_SAFE_INTEGER);
  }

  /** Первое непустое поле поставщика в порядке приоритета. */
  function supplierLabel(supplier) {
    if (!supplier || typeof supplier !== "object") return toText(supplier);
    const fields = ["label", "name", "crmfixName", "parser", "key", "id"];
    for (const field of fields) {
      const value = toText(supplier[field]);
      if (value) return value;
    }
    return "";
  }

  /** Группировка категорий по точному имени: сначала частота, затем алфавит. */
  function categoryItems(offers, categoryOf) {
    if (typeof categoryOf !== "function") return [];
    const counts = new Map();

    for (const offer of Array.isArray(offers) ? offers : []) {
      const name = toText(categoryOf(offer));
      if (!name) continue;
      counts.set(name, (counts.get(name) || 0) + 1);
    }

    return Array.from(counts, ([name, count]) => ({ name, count })).sort((a, b) => {
      if (a.count !== b.count) return b.count - a.count;
      const byLocale = a.name.localeCompare(b.name, "ru");
      if (byLocale) return byLocale;
      // Редкий случай равной локализованной сортировки — стабильный резерв.
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    });
  }

  /** Плоский список складов всех парсеров с дедупликацией по parser|id. */
  function warehouseOptions(warehouses) {
    const result = [];
    const seen = new Set();

    for (const info of Array.isArray(warehouses) ? warehouses : []) {
      if (!info || typeof info !== "object") continue;
      const parser = toText(info.parser);
      if (!parser) continue;

      const supplier = supplierLabel(info);
      const list = Array.isArray(info.warehouses) ? info.warehouses : [];
      for (const item of list) {
        if (!item || typeof item !== "object") continue;
        const id = String(item.id || "");
        const value = `${parser}|${id}`;
        if (seen.has(value)) continue;
        seen.add(value);

        const name = toText(item.name);
        result.push({
          value,
          label: `${supplier}: ${name || "склад"}`,
          parser,
          id,
          name
        });
      }
    }
    return result;
  }

  /** Поставщики в порядке первого появления, с количеством предложений. */
  function supplierItems(suppliers, countByParser) {
    const result = [];
    const seen = new Set();

    for (const source of Array.isArray(suppliers) ? suppliers : []) {
      if (!source || typeof source !== "object") continue;
      const parser = toText(source.parser);
      if (!parser || seen.has(parser)) continue;
      seen.add(parser);

      const raw = typeof countByParser === "function" ? countByParser(parser) : 0;
      result.push({ parser, label: supplierLabel(source), count: safeCount(raw) });
    }
    return result;
  }

  /** Состояние секции: по умолчанию свёрнуты только категории. */
  function sectionState(sectionId, stored) {
    const id = toText(sectionId);
    const fallback = id === "categories";
    if (!stored || typeof stored !== "object") return { collapsed: fallback };
    if (!Object.prototype.hasOwnProperty.call(stored, id)) return { collapsed: fallback };

    // Явное логическое значение перекрывает значение по умолчанию.
    const value = stored[id];
    return { collapsed: typeof value === "boolean" ? value : fallback };
  }

  GLOBAL.__cfPartsFilters = {
    supplierLabel,
    categoryItems,
    warehouseOptions,
    supplierItems,
    sectionState
  };
})();
