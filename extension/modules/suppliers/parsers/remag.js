// Remag (remag-opt.ru, Webasyst Shop-Script).
//
// ВСЯ site-специфика поставщика здесь. Сайт — классический Shop-Script:
//   каталог /shop/all, товар /shop/{id}/desc/{slug},
//   поиск GET /shop/search?query=...,
//   корзина = страница оформления /shop/checkout (/shop/basket перенаправляет на неё; POST /shop/basket mode=add|del|clear; строки tr.order-item),
//   оформление /shop/checkout, личный кабинет /my.
//
// Оформление заказа НЕ автоматическое: capabilities.autoPlaceOrder=false.
// CFMod открывает стандартную страницу /shop/checkout один раз, пользователь
// подтверждает заказ на сайте (нужен вход и обязательные поля заказа).

import {
  getPage, parseHtml, absUrl, imgSrc, money, orderStatus, isCancelled,
  mapLimit, parseDmyToUtc, formPost, checkHtmlAuth, loginWithForm,
  numOrNull, idOf
} from "../helpers.js";

const ORIGIN = "https://remag-opt.ru";
const LABEL = "Remag";

// ---------- каталог ----------

function cardStock(card) {
  // Webasyst Shop-Script: <li class="product-field">Наличие:<span...>N</span></li>
  const val = (card.querySelector(".product-field .product-field-val")?.textContent || "").trim();
  if (/^\d+$/.test(val)) return Number(val);
  const text = (card.textContent || "").replace(/\s+/g, " ");
  const m = text.match(/Наличие:\s*(\d+)/i);
  if (m) return Number(m[1]);
  // «Уточнить наличие» при отсутствии числа = нет достоверного остатка.
  if (/Нет\s+в\s+наличии|Уточнить наличие/i.test(text)) return 0;
  return null;
}

function productIdOf(card) {
  const itemId = card.getAttribute("id") || card.closest?.(".list-item")?.getAttribute("id") || "";
  const m = itemId.match(/id-item-(\d+)/i);
  if (m) return m[1];
  const imgId = card.querySelector(".product-img")?.getAttribute("id") || "";
  const mi = imgId.match(/id-gphoto-(\d+)/i);
  if (mi) return mi[1];
  const onclick = card.querySelector(".basket")?.getAttribute("onclick") || "";
  const mc = onclick.match(/add2Basket\('(\d+)'/i);
  if (mc) return mc[1];
  return null;
}

async function searchOffers(ctx, { query } = {}) {
  const { origin, label } = ctx;
  const url = `${origin}/shop/search?query=${encodeURIComponent(String(query || "").trim())}`;
  const page = await getPage(url, label);
  if (page.looksLikeLogin) {
    throw new Error(`${label}: нет доступа к каталогу — войдите в личный кабинет.`);
  }
  const doc = parseHtml(page.html);
  const cards = [...doc.querySelectorAll(".list-item .product-card, .product-card")];
  const seen = new Set();
  const offers = [];
  for (const card of cards) {
    const titleLink = card.querySelector("a.product-card-title");
    const hrefRaw = titleLink?.getAttribute("href") ||
      card.querySelector("a.product-img-link")?.getAttribute("href") || "";
    const name = (titleLink?.textContent || card.querySelector("img.product-img")?.getAttribute("alt") || "")
      .replace(/\s+/g, " ")
      .trim();
    if (!name || !hrefRaw) continue;
    const href = absUrl(hrefRaw, origin);
    if (seen.has(href)) continue;
    seen.add(href);

    const price = money(card.querySelector(".price-box span")?.textContent || card.querySelector(".price-box")?.textContent);
    const stock = cardStock(card);
    offers.push({
      name,
      article: "",
      price,
      href,
      productId: productIdOf(card),
      image: imgSrc(card.querySelector("img.product-img") || card.querySelector("img"), origin),
      available: stock === null ? true : stock > 0,
      stock,
      maxQty: stock
    });
  }
  // Карточка Remag показывает остаток, но заказ без цены нам не нужен.
  return offers.filter((o) => o.name && o.price > 0);
}

// ---------- заказы (Webasyst Shop-Script, личный кабинет) ----------
// Структура личного кабинета зависит от темы и требует входа; парсер
// намеренно консервативный: ничего не выдумывает, возвращает [] если
// страницы заказов недоступны/не распознаны.

function parseOrderCards(doc, origin) {
  const out = [];
  const seen = new Set();
  const cards = [...doc.querySelectorAll(
    ".s-order-wrapper, .order-list-item, .s-order-list-item, [data-order-id], .my-order"
  )];
  for (const card of cards) {
    const html = card.innerHTML || card.textContent || "";
    const title = (card.querySelector(".s-order-title, .order-title, a[href*='order']")?.textContent ||
      card.textContent || "").replace(/\s+/g, " ").trim();
    const numMatch = (title + " " + html).match(/(?:Заказ\s*№?|order\s*#?)\s*([A-Za-z0-9-]+)/i);
    const id = card.getAttribute("data-order-id") || numMatch?.[1] || "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const dateMatch = (title + " " + card.textContent).match(/(\d{1,2}[.\/]\d{1,2}[.\/]\d{2,4})/);
    const status = orderStatus(card.querySelector(".s-order-status, .order-status, [class*='status']")?.textContent || "");
    const href = card.querySelector("a[href*='order']")?.getAttribute("href") || "";
    out.push({
      num: String(id),
      date: dateMatch ? normalizeDmy(dateMatch[1]) : "",
      status,
      cancelled: isCancelled(status),
      href: absUrl(href, origin) || `${origin}/my/order/${encodeURIComponent(id)}/`,
      items: parseOrderItems(doc, card)
    });
  }
  return out;
}

function normalizeDmy(value) {
  const parts = String(value).split(/[.\/]/);
  if (parts.length !== 3) return value;
  const [d, m, y] = parts;
  const year = y.length === 2 ? `20${y}` : y;
  return `${d.padStart(2, "0")}.${m.padStart(2, "0")}.${year}`;
}

function parseOrderItems(scopeDoc, card) {
  const root = card || scopeDoc;
  const rows = [...root.querySelectorAll(
    ".s-order-item, .order-item, .basket-item, [class*='order-item'], tr"
  )];
  const items = [];
  for (const row of rows) {
    const name = (row.querySelector(".s-order-item-name, .name, a[href*='desc'], .basket-item__name")?.textContent || "")
      .replace(/\s+/g, " ").trim();
    if (!name) continue;
    const qty = numOrNull(
      row.querySelector(".s-order-item-quantity, .quantity, [class*='quantity'], [name='quantity']")?.textContent ||
      row.querySelector("[name='quantity']")?.getAttribute("value")
    ) || 1;
    const price = money(row.querySelector(".s-order-item-price, .price, [class*='price']")?.textContent);
    items.push({ name, qty, price });
  }
  return items;
}

async function listOrders(ctx) {
  const { origin, label } = ctx;
  const candidates = [
    `${origin}/my/orders/`,
    `${origin}/my/orders`,
    `${origin}/shop/my/orders/`,
    `${origin}/my/order/`,
    `${origin}/shop/order/`
  ];
  for (const url of candidates) {
    let page;
    try {
      page = await getPage(url, label);
    } catch (_) {
      continue; // 404/другая вёрстка — пробуем следующий адрес
    }
    if (page.looksLikeLogin) continue; // нужен вход
    const doc = parseHtml(page.html);
    const orders = parseOrderCards(doc, origin).filter((o) => {
      const t = parseDmyToUtc(o.date);
      return Number.isNaN(t) || t >= ctx.cutoffMs;
    });
    if (!orders.length) continue;
    return await mapLimit(orders, 4, async (order) => {
      if (order.items.length) return order;
      try {
        const detail = await getPage(order.href, `${label} заказ ${order.num}`);
        if (detail.looksLikeLogin) return order;
        const detailDoc = parseHtml(detail.html);
        const items = parseOrderItems(detailDoc, null);
        return items.length ? { ...order, items } : order;
      } catch (_) {
        return order;
      }
    });
  }
  return [];
}

// ---------- корзина ----------

function basketItemIdOf(offer = {}) {
  return idOf([
    offer.basketItemId, offer.cartItemId, offer.itemId, offer.productId, offer.id
  ]);
}

async function getCart(ctx) {
  const { origin, label } = ctx;
  // Remag Shop-Script: корзина = страница оформления /shop/checkout
  // (/shop/basket перенаправляет на неё). Строки tr.order-item.
  const page = await getPage(`${origin}/shop/checkout`, label);
  const doc = parseHtml(page.html);
  const empty = /В\s+корзине\s+пусто|Корзина\s+пуста/i.test(doc.body?.textContent || page.html);
  if (empty) return [];
  const nodes = [...doc.querySelectorAll(
    "tr.order-item, [id^='order-item-'], .order-item, [id^='basket-item-'], .basket-item, .cart-item, [data-basket-item-id]"
  )];
  return nodes
    .filter((node) => node.querySelector(".order-item-name, .basket-item__name, a[href*='desc']"))
    .map((node) => {
      const idAttr = node.getAttribute("id") || "";
      const idMatch = idAttr.match(/(?:order|basket)-item-(\d+)/i);
      const cartItemId = node.getAttribute("data-basket-item-id") || idMatch?.[1] || null;
      const nameLink = node.querySelector(".order-item-name a[href*='desc'], a[href*='desc'], .basket-item__name");
      const name = (node.querySelector(".order-item-name, .basket-item__name")?.textContent || nameLink?.textContent || "")
        .replace(/\s+/g, " ").trim();
      const productHref = nameLink?.getAttribute("href") || node.querySelector("a[href*='desc']")?.getAttribute("href") || "";
      const productMatch = productHref.match(/\/shop\/(\d+)\/desc\//);
      const productId = idOf([productMatch?.[1], node.getAttribute("data-product-id")]);
      const qtyInput = node.querySelector(".order-item-cnt input, input[name^='cnt'], [name='quantity'], input[type='number']");
      const qtyText = qtyInput?.getAttribute("value") || qtyInput?.textContent ||
        node.querySelector(".order-item-cnt")?.textContent || node.textContent?.match(/(\d+)\s*шт/i)?.[1] || "1";
      const price = money(
        node.querySelector(".order-item-price")?.textContent ||
        node.querySelector("[class*='price']")?.textContent
      );
      const stock = numOrNull(node.getAttribute("data-stock") ?? node.getAttribute("data-max"));
      return {
        name,
        article: "",
        price,
        qty: Number(String(qtyText).replace(/[^\d]/g, "")) || 1,
        href: absUrl(productHref, origin),
        image: imgSrc(node.querySelector("img"), origin),
        productId,
        basketItemId: cartItemId,
        cartItemId,
        available: stock === null ? true : stock > 0,
        stock,
        maxQty: stock,
        supplier: "remag"
      };
    })
    .filter((x) => x.name);
}

async function addCartItem(ctx, offer = {}) {
  const { origin, label } = ctx;
  const id = idOf([offer.productId, offer.product_id, offer.id, offer.offerId]);
  if (id == null) throw new Error(`${label}: неизвестен id товара (productId).`);
  const qty = Math.max(1, Math.floor(Number(offer.qty ?? offer.quantity ?? 1) || 1));
  await formPost(`${origin}/shop/basket`, {
    mode: "add",
    id: String(id),
    pref: "id",
    opt: "",
    cnt: String(qty)
  }, label);
  return { ok: true, productId: id, qty };
}

async function removeCartItem(ctx, offer = {}) {
  const { origin, label } = ctx;
  const id = basketItemIdOf(offer);
  if (id == null) throw new Error(`${label}: неизвестен id позиции корзины.`);
  await formPost(`${origin}/shop/basket`, { mode: "del", id: String(id) }, label);
  return { ok: true, removed: id };
}

async function setCartQty(ctx, offer = {}, qty) {
  const { origin, label } = ctx;
  const target = Math.max(0, Math.floor(Number(qty) || 0));
  const basketId = basketItemIdOf(offer);
  const productId = idOf([offer.productId, offer.product_id, offer.id, offer.offerId]);
  // Shop-Script не отдаёт отдельного "set quantity": сначала удаляем строку,
  // затем добавляем нужное количество заново. qty=0 — просто удаление.
  if (basketId != null) {
    await formPost(`${origin}/shop/basket`, { mode: "del", id: String(basketId) }, label).catch(() => {});
  }
  if (target <= 0) return { ok: true, qty: 0 };
  if (productId == null) throw new Error(`${label}: неизвестен id товара для изменения количества.`);
  await formPost(`${origin}/shop/basket`, {
    mode: "add",
    id: String(productId),
    pref: "id",
    opt: "",
    cnt: String(target)
  }, label);
  return { ok: true, qty: target };
}

// ---------- склады ----------
// Remag не отдаёт выбор склада выдачи через публичный API — один «свой склад».

async function listWarehouses(ctx) {
  return {
    warehouses: [{ id: "", name: `${ctx.label || LABEL} (Новосибирск)`, address: "", current: true }],
    currentId: "",
    note: "Remag не предоставляет API выбора склада выдачи."
  };
}

// ---------- авторизация ----------

const parser = {
  key: "remag",
  label: LABEL,
  crmfixName: "Remag",
  origin: ORIGIN,
  capabilities: {
    orders: true,
    offers: true,
    cart: true,
    warehouses: false,
    autoLogin: true,
    // Оформление ручное: открываем /shop/order, пользователь подтверждает.
    autoPlaceOrder: false
  },
  config: {
    authPath: "/shop/order",
    loginPath: "/login"
  },
  auth: {
    url: (ctx) => `${ctx.origin}/shop/order`,
    isAuthorized: (ctx) => checkHtmlAuth({ ...ctx, authUrl: `${ctx.origin}/shop/order` }),
    login: (ctx, credentials) =>
      loginWithForm({ ...ctx, loginUrl: `${ctx.origin}/login` }, credentials)
  },
  orders: { list: listOrders },
  offers: { search: searchOffers },
  cart: { get: getCart, add: addCartItem, setQty: setCartQty, remove: removeCartItem },
  warehouses: { list: listWarehouses },
  checkout: { url: (ctx) => `${ctx.origin}/shop/checkout` }
};

export default parser;
