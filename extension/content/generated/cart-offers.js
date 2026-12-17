// СГЕНЕРИРОВАНО scripts/build-content.mjs. Не редактировать вручную.
(() => {
  "use strict";
  const GLOBAL = typeof window !== "undefined" && window ? window : globalThis;
  if (GLOBAL.__cfCartOffers) return;

  // shared/cart-offers.js
  /**
   * Чистая логика выдачи «Запчастей»: категория, фильтры, сортировка.
   *
   * Раньше это жило внутри замыкания content/cart.js и не покрывалось тестами:
   * чтобы проверить фильтр, приходилось собирать весь виджет. Теперь правила
   * принимают фильтры явным объектом, а cart.js передаёт туда `state`.
   * Собирается в `content/generated/cart-offers.js` (`window.__cfCartOffers`).
   */

  /**
   * У поставщиков нет справочника категорий: категория — префикс артикула или
   * названия (LCD, TP, FPC …). Принимает и объект предложения, и имя+артикул.
   */
  function categoryOf(nameOrOffer, article) {
    const offer = nameOrOffer && typeof nameOrOffer === "object" ? nameOrOffer : null;
    const name = offer ? offer.name : nameOrOffer;
    const art = offer ? offer.article : article;
    const s = String(art || name || "").toUpperCase().replace(/\s+/g, " ").trim();
    const m = s.match(/^([A-ZА-ЯЁ0-9]{2,})[\s\-_/]/);
    if (m) return m[1];
    const m2 = s.match(/^([A-ZА-ЯЁ]{2,})/);
    return m2 ? m2[1] : "Прочее";
  }

  /** Единый фильтр для результатов поиска и позиций корзины. */
  function matchesFilters(item, price, filters = {}, { ignoreCategory = false } = {}) {
    const f = filters || {};
    const p = Number(price ?? item.price) || 0;
    if (f.parser && item.supplier && item.supplier !== f.parser) return false;
    if (!ignoreCategory && f.category && categoryOf(item.name, item.article) !== f.category) return false;
    if (f.minPrice !== "" && f.minPrice != null && p < Number(f.minPrice)) return false;
    if (f.maxPrice !== "" && f.maxPrice != null && p > Number(f.maxPrice)) return false;
    if (f.onlyAvailable && item.available === false) return false;
    if (f.warehouseFilter) {
      const wf = f.warehouseFilter;
      // У предложений склады неизвестны — фильтруем только позиции корзины.
      const hasWarehouse = item.warehouseId != null || item.warehouseName;
      if (hasWarehouse) {
        if (wf.parser && item.supplier && item.supplier !== wf.parser) return false;
        const id = String(item.warehouseId ?? "");
        if (wf.id && id !== wf.id && item.warehouseName !== wf.name) return false;
      }
    }
    return true;
  }

  /** Сортировка копии списка по выбранному режиму. */
  function sortOffers(list, sort) {
    const out = Array.isArray(list) ? list.slice() : [];
    if (sort === "price-asc") out.sort((a, b) => (Number(a.price) || 0) - (Number(b.price) || 0));
    else if (sort === "price-desc") out.sort((a, b) => (Number(b.price) || 0) - (Number(a.price) || 0));
    else if (sort === "name") out.sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
    return out;
  }

  GLOBAL.__cfCartOffers = Object.freeze({
    categoryOf,
    matchesFilters,
    sortOffers
  });
})();
