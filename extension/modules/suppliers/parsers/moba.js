// Moba (novosibirsk.moba.ru). ВСЯ site-специфика этого поставщика живёт здесь.
// Методы возвращают «сырые» доменные значения; нормализация — в callParser().

import {
  getPage, getJson, jsonPost, parseHtml, absUrl, imageOf, money, qtyFrom,
  orderStatus, isCancelled, mapLimit, extractEmbeddedJson, jsonObject,
  warehouseOf, parseDmyToUtc, optionValueByLabel, orderResult,
  checkHtmlAuth, loginWithForm, unwrapData, flagOf, numOrNull, idOf
} from "../helpers.js";

function parseMobaList(doc, origin) {
  return [...doc.querySelectorAll(".order-card")]
    .map((card) => {
      const title = (card.querySelector(".order-card__title")?.innerText || "")
        .replace(/\s+/g, " ")
        .trim();
      const m = title.match(/№(\d+)\s+от\s+(\d{2}\.\d{2}\.\d{4})/);
      if (!m) return null;
      const href = card.querySelector('a[href*="/personal/orders/"]')?.getAttribute("href");
      const status = orderStatus(card.querySelector(".moba-title-txt")?.innerText);
      return {
        num: m[1],
        date: m[2],
        status,
        cancelled: isCancelled(status),
        href: href ? new URL(href, origin).toString() : `${origin}/personal/orders/${m[1]}/`
      };
    })
    .filter(Boolean);
}

function parseMobaItems(doc) {
  return [...doc.querySelectorAll(".order-detail__basket-item")].map((node) => ({
    name: (node.querySelector(".order-detail__basket-title")?.innerText || "").replace(/\s+/g, " ").trim(),
    qty: qtyFrom(node.querySelector(".order-detail__basket-list-col--qty")?.innerText),
    price: money(node.querySelector(".order-detail__basket-list-col--price")?.innerText)
  }));
}

async function listOrders(ctx) {
  const { origin, label } = ctx;
  const list = await getPage(`${origin}/personal/orders/?filter_history=Y`, label);
  if (list.looksLikeLogin) throw new Error(`${label}: нет доступа. Войдите в личный кабинет на ${origin}.`);

  const cards = parseMobaList(parseHtml(list.html), origin).filter((c) => {
    const t = parseDmyToUtc(c.date);
    return Number.isNaN(t) || t >= ctx.cutoffMs;
  });

  return await mapLimit(cards, 4, async (card) => {
    const page = await getPage(card.href, `${label} заказ ${card.num}`);
    if (page.looksLikeLogin) throw new Error(`${label}: сессия истекла. Войдите в личный кабинет на ${origin}.`);
    const doc = parseHtml(page.html);
    const items = parseMobaItems(doc);
    const detailStatus = orderStatus(doc.querySelector(".moba-title-txt")?.innerText);
    return {
      ...card,
      status: detailStatus || card.status,
      cancelled: card.cancelled || isCancelled(detailStatus),
      items
    };
  });
}

async function searchOffers(ctx, { query } = {}) {
  const { origin, label } = ctx;
  const page = await getPage(`${origin}/catalog/?q=${encodeURIComponent(query)}`, label);
  if (page.looksLikeLogin) throw new Error(`${label}: нет доступа к каталогу — войдите в личный кабинет.`);
  const payload = extractEmbeddedJson(page.html, 'payload: {"products"');
  const products = (payload && payload.products) || [];
  // Без искусственного ограничения: показываем все найденные позиции.
  return products.map((p) => {
    // Реальный остаток Moba лежит в JSON-строке basket:
    // {"current":0,"max":50,"in_stock":2}. Заказ можно сделать только на
    // in_stock, поэтому предел — минимум из max и in_stock.
    const basket = jsonObject(p.basket) || {};
    const meta = jsonObject(p.meta) || {};
    const inStock = Number(basket.in_stock);
    const max = Number(basket.max);
    const knownStock = Number.isFinite(inStock);
    const maxQty = knownStock
      ? Math.max(0, Math.min(Number.isFinite(max) && max > 0 ? max : inStock, inStock))
      : null;
    return {
      name: String(p.name || "").replace(/\s+/g, " ").trim(),
      article: String(p.article || "").trim(),
      price: Number(p.discountPrice || p.price) || 0,
      href: absUrl(p.link, origin),
      // Живой HTML каталога кладёт id прямо в объект товара (`"id":32349`).
      // На всякий случай покрываем и другие известные варианты полей — только
      // реальные значения сайта, без генерации id из ссылки/артикула.
      productId: idOf([p.productId, p.product_id, p.id, p.product?.id, p.offerId]),
      image: imageOf(p, origin),
      available: flagOf(meta.available) ?? inStock > 0,
      stock: knownStock ? inStock : null,
      maxQty
    };
  }).filter((o) => o.name && o.price > 0);
}

/**
 * Moba не отдаёт канонические available/stock в /api/cart: признаки размазаны
 * по полю basket (это JSON-строка), по meta и по флагам заказа. Собираем честные
 * значения: true/false — только при реальном признаке, null — когда источник
 * ничего не сообщил (не выдумываем наличие).
 */
function mobaCartAvailability(p) {
  const basket = jsonObject(p.basket) || {};
  const meta = jsonObject(p.meta) || {};

  const inStock = numOrNull(basket.in_stock ?? p.in_stock ?? meta.in_stock ?? meta.in_stock_count);
  const stock = inStock === null ? null : Math.max(0, inStock);
  const max = numOrNull(basket.max ?? p.max ?? meta.max);
  // max — предел корзины, а не остаток: без известного in_stock он не должен
  // превращаться ни в «остаток N шт.», ни в фейковые 99.
  const maxQty = stock === null
    ? null
    : (max !== null && max > 0 ? Math.min(max, stock) : stock);

  let available = null;
  // 1. Явный флаг в самой строке корзины или во вложенных JSON.
  for (const value of [p.available, basket.available, meta.available, meta.isAvailable]) {
    const flag = flagOf(value);
    if (flag !== null) { available = flag; break; }
  }
  // 2. Фактический остаток — самый надёжный признак.
  if (available === null && stock !== null) available = stock > 0;
  // 3. Разрешение заказа.
  if (available === null) {
    const flag = flagOf(p.canBeOrdered);
    if (flag !== null) available = flag;
  }
  // 4. Текстовый статус наличия.
  if (available === null) {
    const status = String(p.availabilityStatus ?? p.availability ?? meta.availabilityStatus ?? "")
      .trim()
      .toLowerCase();
    if (/нет\s*в\s*налич|недоступ|out.?of.?stock|unavailable|not.?available/.test(status)) available = false;
    else if (/в\s*налич|in.?stock|available|ready/.test(status)) available = true;
  }
  // 5. includeInOrder=true — позитивный признак; false означает лишь «отложен».
  if (available === null && p.includeInOrder === true) available = true;
  // 6. Прочие флаги/остатки из basket и meta.
  if (available === null) {
    for (const value of [basket.in_stock, meta.in_stock, meta.inStock, meta.stock]) {
      const flag = flagOf(value);
      if (flag !== null) { available = flag; break; }
    }
  }
  return { available, stock, maxQty };
}

async function getCart(ctx) {
  const { origin, label } = ctx;
  const data = (await getJson(`${origin}/api/cart`, label)) || {};
  // Moba отдаёт товары в cartProducts, а название — в поле title.
  const items = data.cartProducts || data.items || data.products || [];
  return items.map((p) => {
    const availability = mobaCartAvailability(p);
    return {
      name: String(p.title || p.name || p.productName || p.product?.name || "").replace(/\s+/g, " ").trim(),
      qty: Number(p.quantity ?? p.count ?? 1) || 1,
      price: Number(p.price ?? p.discountPrice ?? 0) || 0,
      article: String(p.article || p.vendorCode || "").trim(),
      href: absUrl(p.link, origin),
      productId: idOf([p.productId, p.product_id, p.id, p.product?.id]),
      basketItemId: idOf([p.basketItemId, p.basket_id, p.cartItemId]),
      image: imageOf(p, origin),
      // Канонические поля для stepper'а: id строки корзины и честный остаток.
      cartItemId: idOf([p.basketItemId, p.basket_id, p.cartItemId]),
      available: availability.available,
      stock: availability.stock,
      maxQty: availability.maxQty,
      ...warehouseOf(p),
      // Товары добавляются в корзину «отложенными» — без включения в заказ
      // кнопка оформления на сайте неактивна.
      includeInOrder: Boolean(p.includeInOrder),
      canBeOrdered: p.canBeOrdered !== false,
      availabilityStatus: String(p.availabilityStatus || "")
    };
  }).filter((x) => x.name);
}

/**
 * Подготовить корзину Moba к оформлению: отметить товары «готовыми к заказу».
 * Ничего не удаляет и не отправляет — только включает чекбоксы.
 */
async function prepareCheckout(ctx) {
  const { origin, label } = ctx;
  const data = (await getJson(`${origin}/api/cart`, label)) || {};
  const items = data.cartProducts || data.items || data.products || [];
  const payload = {
    data: items
      .filter((p) => p.canBeOrdered !== false)
      .map((p) => ({ basketItemId: p.basketItemId, quantity: Number(p.quantity) || 1 }))
      .filter((p) => p.basketItemId != null)
  };
  if (!payload.data.length) return { prepared: 0 };
  const res = await jsonPost(`${origin}/api/cart/update`, payload, label);
  return { prepared: payload.data.length, result: res };
}

async function addCartItem(ctx, offer = {}) {
  const { origin, label } = ctx;
  const productId = idOf([offer.productId, offer.product_id, offer.id, offer.product?.id, offer.offerId]);
  if (productId == null) throw new Error(`${label}: неизвестен id товара — откройте карточку товара на сайте.`);
  const added = await jsonPost(`${origin}/api/cart/items`, { productId: Number(productId) || productId }, label);
  const qty = Number(offer.qty) || 1;
  if (qty <= 1) return added;
  // /api/cart/items всегда кладёт 1 шт. Для выбранного количества нужен id
  // строки корзины: берём его из /api/cart и вызываем отдельный endpoint.
  const cart = await getCart(ctx);
  const row = cart.find((p) => String(p.productId) === String(productId));
  if (!row) throw new Error(`${label}: товар добавлен, но не найден в корзине — обновите корзину.`);
  await setCartQty(ctx, row, qty);
  return added;
}

async function removeCartItem(ctx, offer = {}) {
  const { origin, label } = ctx;
  const productId = idOf([offer.productId, offer.product_id, offer.id, offer.product?.id, offer.offerId]);
  if (productId == null) throw new Error(`${label}: неизвестен id товара.`);
  return await jsonPost(`${origin}/api/cart/items/remove`, {
    productId: Number(productId) || productId,
    basketItemId: offer.basketItemId ?? null
  }, label);
}

/**
 * Выставить конкретное количество позиции в корзине Moba.
 * Протокол: FB_MOBA.actions.setQuantityCartItem → POST /api/cart/items/quantity.
 * ВАЖНО: /api/cart/update только отмечает товары «готовыми к заказу».
 */
async function setCartQty(ctx, offer = {}, qty) {
  const { origin, label } = ctx;
  const productId = idOf([offer.productId, offer.product_id, offer.id, offer.product?.id, offer.offerId]);
  const basketItemId = idOf([offer.basketItemId, offer.basket_id, offer.cartItemId, offer.itemId]);
  if (productId == null || basketItemId == null) {
    throw new Error(`${label}: неизвестен id позиции корзины — обновите корзину.`);
  }
  return await jsonPost(`${origin}/api/cart/items/quantity`, {
    quantity: qty,
    productId: Number(productId) || productId,
    basketItemId: Number(basketItemId) || basketItemId
  }, label);
}

async function orderConfig(ctx) {
  const { origin, label } = ctx;
  const page = await getPage(`${origin}/order/`, label);
  if (page.looksLikeLogin) {
    throw new Error(`${label}: нет доступа к оформлению — войдите в личный кабинет.`);
  }
  const embedded = extractEmbeddedJson(page.html, 'FB_MOBA.modules.order(');
  const order = embedded && embedded.order;
  if (order && Array.isArray(order.schema)) return order;

  // Резервный путь: страница может не содержать inline-конфиг, но API отдаёт
  // такую же схему полей. Пустой promo не меняет корзину.
  const synced = await jsonPost(`${origin}/api/order/sync`, { promo: "" }, label);
  if (synced && Array.isArray(synced.schema)) return synced;
  throw new Error(`${label}: не удалось получить форму заказа.`);
}

async function placeOrder(ctx, cart, options = {}) {
  const { label } = ctx;
  await prepareCheckout(ctx);
  const order = await orderConfig(ctx);
  if (order.canOrder === false) {
    throw new Error(`${label}: корзина ещё не готова к заказу (недоступные позиции или нулевая сумма).`);
  }

  const payload = { promo: order.promo || "", comment: "", policy: true };
  const fields = (order.schema || []).flatMap((group) => (group && group.fields) || []);
  for (const field of fields) {
    if (!field || !field.name || field.type === "follow") continue;
    let value = field.defaultValue ?? field.value ?? "";
    if (field.name === "paymentMethod" && options.payment) {
      value = optionValueByLabel(field, options.payment) ?? value;
    }
    if (field.name === "deliveryService") {
      // Склад Moba — это выбранный пункт выдачи. Пытаемся подобрать его по
      // id/названию из настроек; fulfillment остаётся запасным вариантом.
      const opts = Array.isArray(field.options) ? field.options : [];
      const normalize = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
      const byId = options.warehouseId
        ? opts.find((o) => String(o.value) === String(options.warehouseId))
        : null;
      const byName = options.warehouseName
        ? opts.find((o) => {
            const labelText = normalize(o.label);
            const wanted = normalize(options.warehouseName);
            return labelText.includes(wanted) || wanted.includes(labelText);
          })
        : null;
      if (byId || byName) value = (byId || byName).value;
      else if (options.fulfillment) value = optionValueByLabel(field, options.fulfillment) ?? value;
    }
    payload[field.name] = value;
  }

  const result = await jsonPost(`${ctx.origin}/api/order`, payload, label);
  return orderResult(result, label);
}

async function location(ctx) {
  const { origin, label } = ctx;
  const page = await getPage(`${origin}/personal/cart/`, label);
  const cityMatch = page.html.match(/cityId\s*:\s*(\d+)/);
  const storeMatch = page.html.match(/\bstoreId\s*=\s*(\d+)/);
  let cityId = cityMatch ? cityMatch[1] : "";
  if (!cityId) {
    const cities = unwrapData(await getJson(`${origin}/api/cities`, label));
    const list = Array.isArray(cities) ? cities : [];
    cityId = String((list.find((c) => /Новосибирск/i.test(c?.label || "")) || list[0])?.id || "");
  }
  if (!cityId) throw new Error(`${label}: не удалось определить город — откройте сайт поставщика.`);
  return { cityId, storeId: storeMatch ? storeMatch[1] : "" };
}

async function listWarehouses(ctx) {
  const { origin, label } = ctx;
  const place = await location(ctx);
  const raw = unwrapData(await getJson(
    `${origin}/api/stores?city_id=${encodeURIComponent(place.cityId)}`,
    label
  ));
  const stores = Array.isArray(raw) ? raw : [];
  const warehouses = stores.map((s) => ({
    id: String(s.id ?? ""),
    name: String(s.label || s.address || `Склад ${s.id ?? ""}`).trim(),
    address: String(s.address || ""),
    current: String(s.id) === String(place.storeId)
  }));
  if (place.storeId && !warehouses.some((w) => w.id === String(place.storeId))) {
    warehouses.unshift({ id: String(place.storeId), name: "Текущий склад", address: "", current: true });
  }
  return { warehouses, currentId: String(place.storeId || ""), cityId: String(place.cityId) };
}

async function setWarehouse(ctx, { warehouseId } = {}) {
  const { origin, label } = ctx;
  if (warehouseId == null || warehouseId === "") {
    throw new Error(`${label}: не указан id склада.`);
  }
  const place = await location(ctx);
  const result = await jsonPost(`${origin}/api/choose-store`, {
    store_id: Number(warehouseId) || warehouseId,
    city_id: Number(place.cityId) || place.cityId
  }, label);
  return { ok: true, warehouseId, cityId: place.cityId, result };
}

const parser = {
  key: "moba",
  label: "Moba",
  crmfixName: "Моба",
  origin: "https://novosibirsk.moba.ru",
  capabilities: {
    orders: true,
    offers: true,
    cart: true,
    warehouses: true,
    autoLogin: true,
    autoPlaceOrder: true
  },
  config: {
    authPath: "/personal/orders/?filter_history=Y",
    loginPath: "/personal/?login=yes"
  },
  auth: {
    url: (ctx) => `${ctx.origin}/personal/orders/?filter_history=Y`,
    isAuthorized: (ctx) => checkHtmlAuth({ ...ctx, authUrl: parser.auth.url(ctx) }),
    login: (ctx, credentials) =>
      loginWithForm({ ...ctx, loginUrl: `${ctx.origin}/personal/?login=yes` }, credentials)
  },
  orders: { list: listOrders },
  offers: { search: searchOffers },
  cart: { get: getCart, add: addCartItem, setQty: setCartQty, remove: removeCartItem },
  warehouses: { list: listWarehouses, set: setWarehouse },
  checkout: {
    url: (ctx) => `${ctx.origin}/order/`,
    prepare: prepareCheckout,
    place: placeOrder
  }
};

export default parser;
