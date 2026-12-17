// ML Service / MOS-LCD (mlservice.pro, Next.js + JSON API).
// ВСЯ site-специфика этого поставщика здесь. Картина и склад живут в
// localStorage сайта — их читают/пишут host-методы (host.js) через вкладку.

import {
  getPage, getJson, getJson as jsonGet, jsonPost, parseHtml, absUrl, imgSrc,
  imageOf, money, orderStatus, isCancelled, mapLimit, jsonObject,
  warehouseOf, formatDmy, unwrapData, orderResult,
  checkApiAuth, loginWithApi, flagOf, numOrNull
} from "../helpers.js";

async function listOrders(ctx) {
  const { origin, label } = ctx;
  const api = `${origin}/api`;
  const list = await getJson(`${api}/users/me/orders`, label);
  const rawOrders = Array.isArray(list) ? list : (list && (list.items || list.data)) || [];

  const relevant = rawOrders.filter((o) => {
    const t = Date.parse(o && (o.created_at || o.createdAt || o.date));
    return Number.isNaN(t) || t >= ctx.cutoffMs;
  });

  return await mapLimit(relevant, 4, async (o) => {
    const id = String(o.number || o.id);
    const detail = (await getJson(`${api}/users/me/orders/${encodeURIComponent(id)}`, `${label} заказ ${id}`)) || o;
    const items = (detail.items || o.items || []).map((it) => ({
      name: [it.product_name, it.variant_name].filter(Boolean).join(" ").replace(/\s+/g, " ").trim(),
      qty: Number(it.quantity) || 1,
      price: Number(it.price) || 0
    }));

    const status = orderStatus(detail.status || o.status);
    return {
      num: String(detail.number || o.number || o.id),
      date: formatDmy(detail.created_at || o.created_at || o.createdAt || o.date),
      status,
      cancelled: isCancelled(status),
      href: `${origin}/orders/${encodeURIComponent(id)}`,
      items
    };
  });
}

const ML_LIST_KEYS = ["items", "products", "results", "data"];
const ML_PRICE_FIELDS = [
  "min_price", "price", "sale_price", "discount_price", "current_price"
];

/**
 * API ML Service в разные периоды отдавал массив напрямую, {items}, {products},
 * {results} и {data} (в том числе {data:{items}}). Разворачиваем любую из этих
 * обёрток, чтобы карточка не терялась из-за формы ответа.
 */
function mlApiProducts(payload, depth = 0) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== "object" || depth > 4) return [];
  for (const key of ML_LIST_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(payload, key)) continue;
    const found = mlApiProducts(payload[key], depth + 1);
    if (found.length) return found;
  }
  return [];
}

/** Число из поля цены: 1290, "1 290 ₽", "$1,290.50" и т.п. */
function mlPriceNumber(value) {
  if (value == null || typeof value === "boolean" || typeof value === "object") return null;
  let raw = String(value).trim().replace(/\u00a0/g, " ");
  if (!raw || !/\d/.test(raw)) return null;
  raw = raw.replace(/[^\d,.\s-]/g, "").trim(); // валюта, "руб.", текст вокруг
  const lastComma = raw.lastIndexOf(",");
  const lastDot = raw.lastIndexOf(".");
  if (lastComma >= 0 && lastDot >= 0) {
    const decimalAt = Math.max(lastComma, lastDot);
    raw = raw.replace(decimalAt === lastComma ? /\./g : /,/g, "").replace(",", ".");
  } else if (lastComma >= 0) {
    raw = raw.replace(/,/g, ".");
  }
  const n = Number(raw.replace(/\s/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Первая непустая цена среди известных полей + tier_prices. */
function mlOfferPrice(product, tierValues) {
  for (const key of ML_PRICE_FIELDS) {
    const price = mlPriceNumber(product[key]);
    if (price !== null) return price;
  }
  for (const value of tierValues || []) {
    const price = mlPriceNumber(value);
    if (price !== null) return price;
  }
  return 0;
}

function mlCardAttr(node, names) {
  if (!node || typeof node.getAttribute !== "function") return "";
  for (const name of names) {
    const value = node.getAttribute(name);
    if (value != null && String(value).trim()) return String(value).replace(/\s+/g, " ").trim();
  }
  return "";
}

function mlCardName(card, text) {
  const lines = String(text || card?.textContent || "")
    .split("\n")
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const fromText = lines.find((s) =>
    /[а-яa-z]/i.test(s) &&
    !/^[А-ЯA-Z\s-]+$/.test(s) &&
    !/^(НОВОСИБИРСК|Открыть варианты)/i.test(s)
  );
  if (fromText) return fromText;
  return mlCardAttr(card, ["title", "aria-label", "data-name", "data-title", "data-product-name"]) ||
    mlCardAttr(card?.querySelector?.("img"), ["alt"]);
}

function mlCardArticle(card, text) {
  const attr = mlCardAttr(card, [
    "data-article", "data-sku", "data-product-sku", "data-vendor-code"
  ]);
  if (attr) return attr;
  const m = String(text || "").match(/(?:SKU|Артикул)\s*[:№]?\s*([A-Za-z0-9._/-]+)/i);
  return m ? m[1] : "";
}

/** Цена из текста карточки: "от 1 290 ₽", "1 290 руб.", "$1 290". */
function mlCardPrice(text) {
  const src = String(text || "").replace(/\u00a0/g, " ");
  const m = src.match(/(?:₽|\$|руб\.?)\s*([\d][\d\s.,]*)|([\d][\d\s.,]*)\s*(?:₽|\$|руб\.?)/i);
  const digits = m && (m[1] || m[2]);
  return digits ? (mlPriceNumber(digits) || 0) : 0;
}

async function searchOffersHtml(ctx, { query } = {}) {
  const { origin, label } = ctx;
  const page = await getPage(`${origin}/search?q=${encodeURIComponent(query)}`, label);
  const doc = parseHtml(page.html);

  // Раньше брали только "product-card-surface": если вёрстка менялась,
  // выдача становилась пустой даже при наличии обычных ссылок /catalog/.
  const selectors = [
    "a.product-card-surface[href^='/catalog/']",
    "a[href^='/catalog/']"
  ];
  const cards = [];
  const seen = new Set();
  const seenHref = new Set();
  for (const selector of selectors) {
    for (const card of [...doc.querySelectorAll(selector)]) {
      if (!card || seen.has(card)) continue;
      seen.add(card);
      const href = card.getAttribute("href") || "";
      if (!href || seenHref.has(href)) continue;
      seenHref.add(href);
      cards.push(card);
    }
  }

  return cards.map((card) => {
    const rawText = String(card.textContent || "");
    const text = rawText.replace(/\s+/g, " ");
    const img = card.querySelector ? card.querySelector("img") : null;
    const article = mlCardArticle(card, text);
    const price = mlCardPrice(text) ||
      mlPriceNumber(mlCardAttr(card, ["data-price", "data-min-price", "data-sale-price"])) || 0;
    return {
      name: mlCardName(card, rawText),
      article,
      sku: article,
      price,
      href: absUrl(card.getAttribute("href"), origin),
      image: imgSrc(img, origin),
      available: /В наличии|in stock/i.test(text),
      productId: mlCardAttr(card, ["data-product-id"]) || null,
      stock: numOrNull(mlCardAttr(card, ["data-stock", "data-available-quantity"]))
    };
  }).filter((o) => o.price > 0 && (o.name || o.article));
}

/**
 * Публичный JSON каталог. Он точнее HTML-карточек и сразу даёт
 * first_variant_id + tier_prices, которые нужны для добавления в корзину.
 * HTML-парсер оставлен как fallback, если API временно недоступен.
 */
async function searchOffers(ctx, { query } = {}) {
  const { origin, label } = ctx;
  let products = [];
  try {
    const data = await getJson(
      `${origin}/api/products?search=${encodeURIComponent(query)}&page_size=200`,
      label
    );
    products = mlApiProducts(data);
  } catch (_) {
    // API недоступен или вернул неожиданное — пробуем HTML ниже.
  }

  if (products.length) {
    const offers = products.map((p) => {
      if (!p || typeof p !== "object" || Array.isArray(p)) return null;
      const tierPrices = jsonObject(p.tier_prices) || {};
      const tierValues = Array.isArray(p.tier_prices)
        ? p.tier_prices
        : Object.values(tierPrices);
      const variantId =
        p.first_variant_id ?? p.variant_id ?? p.firstVariantId ?? p.variantId ?? null;
      // warehouse_availability — JSON-строка с булевыми флагами по складам.
      // Числового остатка ML Service не отдаёт, поэтому проверяем только
      // факт наличия; предел по умолчанию 99 (см. UI).
      const warehouses = jsonObject(p.warehouse_availability) || {};
      const numericStock = Number(p.stock ?? p.in_stock_count);
      const maxQty = Number(p.max_qty ?? p.max);
      const explicitAvailable = flagOf(p.available);
      const slug = String(p.slug || p.product_slug || "");
      return {
        name: String(p.name || p.title || "").replace(/\s+/g, " ").trim(),
        article: String(p.sku || p.article || p.vendor_code || "").trim(),
        price: mlOfferPrice(p, tierValues),
        href: slug ? absUrl(`/catalog/${slug}`, origin) : absUrl(p.url || p.href, origin),
        productId: p.id ?? p.product_id ?? p.productId ?? null,
        productSlug: slug,
        slug,
        variantId,
        firstVariantId: variantId,
        tierPrices,
        image: imageOf(p, origin),
        available: explicitAvailable !== null
          ? explicitAvailable
          : Boolean(p.in_stock || Object.values(warehouses).some(Boolean)),
        stock: Number.isFinite(numericStock) ? numericStock : null,
        maxQty: Number.isFinite(maxQty) && maxQty > 0 ? maxQty : null
      };
    }).filter((o) => o && o.price > 0 && (o.name || o.article));
    if (offers.length) return offers;
  }

  const htmlOffers = await searchOffersHtml(ctx, { query });
  if (!htmlOffers.length) {
    throw new Error("ML Service: поиск вернул 0 товаров (API и HTML-карточки пусты)");
  }
  return htmlOffers;
}

/** Резервный HTML-путь корзины (используется только в offscreen). */
async function getCartHtml(ctx) {
  const { origin, label } = ctx;
  const page = await getPage(`${origin}/cart`, label);
  const doc = parseHtml(page.html);
  if (/Корзина пуста/i.test(doc.body?.textContent || "")) return [];
  const nodes = [...doc.querySelectorAll("[data-product-id], [class*='cart-item'], [class*='basket-item'], div.glass.rounded-card")];
  return nodes.map((node) => {
    const name = (node.querySelector("a[href^='/catalog/'] p, [class*='font-semibold'], [class*='name']")?.textContent || "")
      .replace(/\s+/g, " ")
      .trim();
    const price = money(node.querySelector("[class*='font-display'], [class*='price']")?.textContent);
    const qtyText = node.querySelector("input[inputmode='numeric'], [name='quantity'], input[type='number']")?.getAttribute("value") ||
      node.textContent?.match(/(\d+)\s*шт/i)?.[1] || "1";
    const href = node.querySelector("a[href^='/catalog/']")?.getAttribute("href") || "";

    // HTML-корзина ML Service не отдаёт канонических полей наличия. Берём
    // только реальные атрибуты/текст; отсутствующий остаток остаётся null.
    const stock = numOrNull(
      node.getAttribute("data-stock") ??
      node.getAttribute("data-available-quantity") ??
      node.getAttribute("data-in-stock")
    );
    const max = numOrNull(node.getAttribute("data-max") ?? node.getAttribute("data-max-quantity"));
    const maxQty = stock === null ? null : (max !== null && max > 0 ? Math.min(max, stock) : stock);
    const rowText = (node.textContent || "").replace(/\s+/g, " ");
    let available = flagOf(node.getAttribute("data-available"));
    if (available === null && /НЕТ\s+В\s+НАЛИЧИИ|OUT\s+OF\s+STOCK/i.test(rowText)) available = false;
    if (available === null && /В\s+НАЛИЧИИ|IN\s+STOCK/i.test(rowText)) available = true;
    if (available === null && stock !== null) available = stock > 0;

    return {
      name,
      price,
      qty: Number(String(qtyText).replace(/[^\d]/g, "")) || 1,
      article: (node.textContent?.match(/SKU:\s*([^\s]+)/i) || [])[1] || "",
      href: absUrl(href, origin),
      image: imgSrc(node.querySelector("img"), origin),
      available,
      stock,
      maxQty,
      ...warehouseOf({
        warehouseId: node.getAttribute("data-warehouse-id") || node.getAttribute("data-store-id") || null,
        warehouseName: (node.querySelector("[class*='warehouse'], [class*='store'], [class*='sklad']")?.textContent || "")
          .replace(/\s+/g, " ")
          .trim()
      })
    };
  }).filter((x) => x.name && x.price > 0);
}

async function placeOrder(ctx, cart, options = {}, context = {}) {
  const { origin, label } = ctx;
  const items = (context.items || (cart && cart.items) || [])
    .map((item) => ({
      variant_id: item.variantId ?? item.variant_id ?? null,
      quantity: Number(item.qty ?? item.quantity) || 1
    }))
    .filter((item) => item.variant_id != null && item.variant_id !== "");
  if (!items.length) throw new Error(`${label}: в корзине нет позиций с вариантом товара.`);

  const user = unwrapData(await jsonGet(`${origin}/api/users/me`, label)) || {};
  const warehousesRaw = unwrapData(await jsonGet(`${origin}/api/warehouses`, label));
  const warehouses = Array.isArray(warehousesRaw) ? warehousesRaw : [];
  const slug = String(context.selectedWarehouse || options.warehouseId || "");
  const warehouse = warehouses.find((w) => w && slug && String(w.slug) === slug) ||
    warehouses.find((w) => w && user.preferred_warehouse_id && w.id === user.preferred_warehouse_id) ||
    warehouses.find((w) => w && String(w.slug) === "msk") ||
    warehouses[0] || null;

  const pickup = options.fulfillment !== "delivery";
  const payment = options.payment === "invoice" ? "legal" : options.payment === "card" ? "sbp" : "cash";
  const contactName = [user.first_name, user.last_name].filter(Boolean).join(" ").trim() ||
    String(context.contactName || "").trim();
  const contactPhone = String(user.phone || context.contactPhone || "").trim();
  const contactEmail = String(user.email || context.contactEmail || "").trim();
  if (!contactName || !contactPhone || !contactEmail) {
    throw new Error(`${label}: в профиле нет имени, телефона или email — заполните их на сайте поставщика.`);
  }
  if (!pickup && !String(context.deliveryStreet || "").trim()) {
    throw new Error(`${label}: для доставки укажите улицу и дом на сайте поставщика.`);
  }

  const payload = {
    items,
    delivery_method: pickup ? "pickup" : "delivery",
    payment_method: payment,
    warehouse_id: warehouse?.id ?? 1,
    contact_name: contactName,
    contact_phone: contactPhone,
    contact_email: contactEmail,
    delivery_city: pickup
      ? String(warehouse?.name || warehouse?.city || "Самовывоз")
      : String(context.deliveryCity || warehouse?.city || warehouse?.name || ""),
    delivery_street: pickup ? String(warehouse?.address || "—") : String(context.deliveryStreet),
    delivery_apartment: pickup ? undefined : context?.deliveryApartment || undefined,
    delivery_postal_code: pickup ? undefined : context?.deliveryPostalCode || undefined,
    comment: context?.comment || undefined
  };
  const result = await jsonPost(`${origin}/api/orders`, payload, label);
  return orderResult(result, label);
}

async function listWarehouses(ctx) {
  const { origin, label } = ctx;
  const raw = unwrapData(await getJson(`${origin}/api/warehouses`, label));
  const list = Array.isArray(raw) ? raw : [];
  let preferred = "";
  try {
    const user = unwrapData(await getJson(`${origin}/api/users/me`, label));
    preferred = String(user?.preferred_warehouse_id || "");
  } catch (_) {
    // Список складов публичный; профиль может быть недоступен без логина.
  }
  const warehouses = list.map((w) => ({
    id: String(w.slug ?? w.id ?? ""),
    warehouseId: w.id ?? null,
    name: String(w.name || w.city || w.slug || `Склад ${w.id ?? ""}`).trim(),
    address: String(w.address || ""),
    current: Boolean(preferred) && String(w.id) === preferred
  }));
  return { warehouses, currentId: preferred, note: "" };
}

// ---------- host-часть: работа с localStorage сайта через вкладку ----------

/** Читаем корзину/контекст из localStorage вкладки сайта (func сериализуется). */
function readTabData() {
  try {
    const read = (key) => {
      try {
        return JSON.parse(localStorage.getItem(key) || "");
      } catch (_) {
        return localStorage.getItem(key) || "";
      }
    };
    const raw = localStorage.getItem("parts-cart");
    const data = raw ? JSON.parse(raw) : null;
    const items = ((data && data.state && data.state.items) || []).map((p) => ({
      name: String(p.product_name || p.name || "").replace(/\s+/g, " ").trim(),
      qty: Number(p.quantity) || 1,
      price: Number(p.price) || 0,
      article: String(p.sku || ""),
      sku: String(p.sku || ""),
      href: p.product_slug ? `/catalog/${p.product_slug}` : "",
      productId: p.product_id ?? null,
      productSlug: String(p.product_slug || p.slug || ""),
      variantId: p.variant_id ?? null,
      variant_id: p.variant_id ?? null,
      variantName: String(p.variant_name || "")
    }));
    const profile = read("ml_checkout_profile") || {};
    return {
      items,
      context: {
        selectedWarehouse: localStorage.getItem("ml_selected_warehouse") || "",
        contactName: profile.contact_name || profile.name || "",
        contactPhone: profile.contact_phone || profile.phone || "",
        contactEmail: profile.contact_email || profile.email || "",
        deliveryCity: profile.delivery_city || "",
        deliveryStreet: profile.delivery_street || "",
        deliveryApartment: profile.delivery_apartment || "",
        deliveryPostalCode: profile.delivery_postal_code || "",
        comment: profile.comment || ""
      }
    };
  } catch (err) {
    return { error: String(err && err.message ? err.message : err) };
  }
}

/** Изменяем корзину в localStorage вкладки (func сериализуется). */
function mutateTabData(payload) {
  // Функция уходит в chrome.scripting.executeScript — никаких внешних помощников.
  const pickId = (...values) => {
    for (const value of values) {
      if (value == null) continue;
      const id = typeof value === "string" ? value.trim() : value;
      if (id !== "" && id !== 0) return id;
    }
    return null;
  };
  try {
    const key = "parts-cart";
    const raw = localStorage.getItem(key);
    let data = null;
    try {
      data = raw ? JSON.parse(raw) : null;
    } catch (_) {
      data = null;
    }
    if (!data || typeof data !== "object") data = {};
    if (!data.state || typeof data.state !== "object") data.state = {};
    const items = Array.isArray(data.state.items)
      ? data.state.items.map((x) => ({ ...x }))
      : [];
    const o = payload.offer || {};
    // normaliseOffer сохраняет variantId/firstVariantId как есть; пустая строка
    // не считается id. Вызов cart.add доставляет offer (не {offer}), см. index.js.
    const variantId = pickId(o.variantId, o.variant_id, o.firstVariantId, o.first_variant_id);

    if (payload.action === "add") {
      if (variantId == null) {
        throw new Error("нет variant_id — откройте карточку товара на сайте");
      }
      const qty = Number(o.qty) || 1;
      const existing = items.find((p) => String(p.variant_id) === String(variantId));
      if (existing) {
        existing.quantity = (Number(existing.quantity) || 1) + qty;
      } else {
        items.push({
          variant_id: variantId,
          product_id: pickId(o.productId, o.product_id, o.id),
          product_name: String(o.productName || o.name || ""),
          product_slug: String(o.productSlug || ""),
          variant_name: String(o.variantName || ""),
          sku: String(o.article || o.sku || ""),
          price: Number(o.price) || 0,
          tier_prices: o.tierPrices || o.tier_prices || {},
          quantity: qty
        });
      }
    } else if (payload.action === "remove") {
      // Обычно позицию узнаём по variant_id. В старых записях корзины
      // его может не быть — тогда ищем по slug, названию или SKU.
      let match = null;
      if (variantId != null) {
        match = (p) => String(p.variant_id) === String(variantId);
      } else if (o.productSlug || o.slug) {
        const slug = String(o.productSlug || o.slug);
        match = (p) => String(p.product_slug || p.slug || "") === slug;
      } else if (o.productName || o.name) {
        const name = String(o.productName || o.name).replace(/\s+/g, " ").trim();
        match = (p) => String(p.product_name || p.name || "").replace(/\s+/g, " ").trim() === name;
      } else if (o.article || o.sku) {
        const sku = String(o.article || o.sku);
        match = (p) => String(p.sku || "") === sku;
      }
      if (!match) throw new Error("недостаточно данных для удаления позиции");
      const index = items.findIndex(match);
      if (index < 0) throw new Error("позиция не найдена в корзине");
      items.splice(index, 1);
    } else if (payload.action === "qty") {
      // Точное количество из stepper'а. CART_ADD только прибавляет.
      if (variantId == null) {
        throw new Error("нет variant_id — откройте карточку товара на сайте");
      }
      const qty = Math.max(0, Number(payload.qty) || 0);
      const index = items.findIndex((p) => String(p.variant_id) === String(variantId));
      if (qty <= 0) {
        if (index >= 0) items.splice(index, 1);
      } else if (index >= 0) {
        items[index].quantity = qty;
      } else {
        throw new Error("позиция не найдена в корзине");
      }
    } else {
      throw new Error("неизвестное действие с корзиной");
    }

    data.state.items = items;
    const nextRaw = JSON.stringify(data);
    localStorage.setItem(key, nextRaw);
    try {
      window.dispatchEvent(new StorageEvent("storage", {
        key,
        oldValue: raw,
        newValue: nextRaw
      }));
    } catch (_) {
      // Некоторые сайты запрещают событие — сам localStorage уже обновлён.
    }
    return { ok: true, count: items.length };
  } catch (err) {
    return { error: String(err && err.message ? err.message : err) };
  }
}

/** Выбранный склад хранится в localStorage сайта (func сериализуется). */
function setTabWarehouse(id) {
  try {
    localStorage.setItem("ml_selected_warehouse", String(id || ""));
    return { ok: true };
  } catch (err) {
    return { error: String(err && err.message ? err.message : err) };
  }
}

function mapTabItem(item, ctx) {
  return {
    ...item,
    href: item.href ? new URL(item.href, ctx.origin).toString() : "",
    supplier: "mlservice"
  };
}

const parser = {
  key: "mlservice",
  label: "ML Service (MOS-LCD)",
  crmfixName: "Mos lcd",
  origin: "https://mlservice.pro",
  capabilities: {
    orders: true,
    offers: true,
    cart: true,
    warehouses: true,
    autoLogin: true,
    autoPlaceOrder: true
  },
  config: {
    apiAuth: true,
    loginPath: "/api/auth/login",
    authCheckPath: "/api/users/me",
    loginEndpoint: (ctx) => `${ctx.origin}/api/auth/login`,
    hostErrorPrefix: "ML Service"
  },
  auth: {
    url: (ctx) => `${ctx.origin}/orders`,
    isAuthorized: (ctx) => checkApiAuth(ctx),
    login: (ctx, credentials) =>
      loginWithApi({ ...ctx, loginEndpoint: `${ctx.origin}/api/auth/login` }, credentials)
  },
  orders: { list: listOrders },
  offers: { search: searchOffers },
  cart: {
    get: getCartHtml,
    add: null,
    setQty: null,
    remove: null,
    // Картина и мутации живут в localStorage сайта → host.js.
    host: true,
    hostConfig: { tabPath: "/cart", storageKey: "parts-cart" },
    tabReader: readTabData,
    tabMutator: mutateTabData,
    mapTabItem,
    mapTabContext: (context) => context || {}
  },
  warehouses: {
    list: listWarehouses,
    // Выбор склада пишется в localStorage сайта → host.js.
    hostSet: true,
    hostConfig: { tabPath: "/cart", storageKey: "ml_selected_warehouse" },
    tabSetter: setTabWarehouse
  },
  checkout: {
    url: (ctx) => `${ctx.origin}/checkout`,
    place: placeOrder
  }
};

export default parser;
