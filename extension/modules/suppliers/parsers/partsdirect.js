// PartsDirect (www.partsdirect.ru, Bitrix + кастомные ajax-ендпоинты).
// ВСЯ site-специфика этого поставщика здесь. Протокол важно сохранить:
//   GET /catalog/?q= HTML → article[data-product-id] (учёт города в cookie),
//   корзина tr[data-entity=basket-item],
//   POST /ajax/item.php (add/update/delete),
//   GET /ajax/partsdirect_basket.php,
//   заказы /personal/orders/?filter_history=Y,
//   города aspro:regionality.list.max,
//   ручное оформление /order/.

import {
  getPage, getJson, parseHtml, absUrl, imgSrc, money, qtyFrom,
  orderStatus, isCancelled, mapLimit, parseDmyToUtc, fetchBitrixSessid,
  checkHtmlAuth, loginWithForm, flagOf, numOrNull, idOf
} from "../helpers.js";

/**
 * PartsDirect отправляет корзинные команды как urlencoded POST с заголовком
 * bx-ajax. Ответ часто пустой — это нормально, фактическое состояние корзины
 * читается отдельным GET /ajax/partsdirect_basket.php.
 */
async function post(url, params, label) {
  const res = await fetch(url, {
    method: "POST",
    credentials: "include",
    redirect: "follow",
    headers: {
      Accept: "application/json, text/javascript, */*; q=0.01",
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      "bx-ajax": "true"
    },
    body: new URLSearchParams(params).toString()
  });
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch (_) {
      data = null;
    }
  }
  if (res.status === 401 || res.status === 403) {
    throw new Error(`${label}: сессия истекла. Войдите в личный кабинет на сайте поставщика.`);
  }
  if (!res.ok) throw new Error(`${label}: HTTP ${res.status}`);
  if (data && (data.STATUS === "ERROR" || data.status === "error")) {
    throw new Error(`${label}: ${data.MESSAGE || data.message || data.error || "ошибка корзины"}`);
  }
  return { data, text };
}

function stockOf(card) {
  const text = String(
    card.querySelector(".item-stock .value")?.textContent ||
    (card.textContent || "").match(/НЕТ\s+В\s+НАЛИЧИИ|В\s+НАЛИЧИИ/i)?.[0] ||
    ""
  ).replace(/\s+/g, " ").trim();
  const control = card.querySelector(".partsdirect-cart-control, [data-pd-cart-control]");
  const rawMax = Number(control?.getAttribute("data-max-quantity"));
  const max = Number.isFinite(rawMax) && rawMax >= 0 ? rawMax : null;
  const noStock = /НЕТ\s+В\s+НАЛИЧИИ/i.test(text);
  const available = !noStock && (/В наличии/i.test(text) || (max !== null && max > 0));
  return {
    available,
    stock: max !== null ? max : (available ? null : 0),
    maxQty: available ? (max !== null && max > 0 ? max : null) : 0
  };
}

async function searchOffers(ctx, { query } = {}) {
  const { origin, label } = ctx;
  const page = await getPage(`${origin}/catalog/?q=${encodeURIComponent(query)}`, label);
  if (page.looksLikeLogin) {
    throw new Error(`${label}: нет доступа к каталогу — войдите в личный кабинет.`);
  }
  const doc = parseHtml(page.html);
  return [...doc.querySelectorAll("article[data-product-id]")].map((card) => {
    const control = card.querySelector(".partsdirect-cart-control, [data-pd-cart-control]");
    const stock = stockOf(card);
    const name = (card.querySelector(".pd-cart-name, .partsdirect-card__name-link")?.textContent || "")
      .replace(/\s+/g, " ")
      .trim();
    const article = (card.querySelector(".partsdirect-card__sku, .pd-cart-art-basket")?.textContent || "")
      .replace(/^\s*Артикул\s*:\s*/i, "")
      .replace(/\s+/g, " ")
      .trim();
    const price = money(
      card.querySelector(".partsdirect-card__pricebox--primary .partsdirect-card__price-current")?.textContent ||
      card.querySelector("[data-pd-price-current]")?.textContent
    );
    const href =
      card.querySelector('a.partsdirect-card__link[href^="/goods/"]')?.getAttribute("href") ||
      card.querySelector('a[href^="/goods/"]')?.getAttribute("href") ||
      "";
    return {
      name,
      article,
      price,
      href: absUrl(href, origin),
      productId: idOf(card.getAttribute("data-product-id")),
      iblockId: Number(control?.getAttribute("data-iblock-id")) || 33,
      basketId: control?.getAttribute("data-basket-id") || "",
      image: imgSrc(card.querySelector(".partsdirect-card__gallery img, img[alt]"), origin),
      ...stock
    };
  }).filter((o) => o.name && o.price > 0);
}

function decodeInlineEntities(text) {
  return String(text || "")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

// PartsDirect перестал отдавать готовые <tr> в /basket/: в HTML лежит только
// шаблон <script id="basket-item-template">, а позиции подставляются на клиенте
// из inline-конфига BX.Sale.BasketComponent.init({ result: { GRID: { ROWS } } }).
// parseHtml() вырезает <script>, поэтому читаем строки из исходного HTML.
export function parseBasketRowsInline(html, origin) {
  const initAt = html.indexOf("BX.Sale.BasketComponent.init(");
  const rowsAt = initAt < 0 ? -1 : html.indexOf("'ROWS':{", initAt);
  if (rowsAt < 0) return [];

  const markRe = /'(\d+)':\{'ID':'\1'/g;
  markRe.lastIndex = rowsAt;
  const marks = [];
  let m;
  while ((m = markRe.exec(html)) && marks.length < 200) {
    marks.push({ id: m[1], at: m.index });
  }

  return marks.map((mark, i) => {
    const end = i + 1 < marks.length ? marks[i + 1].at : Math.min(html.length, mark.at + 24000);
    const block = html.slice(mark.at, end);
    const pick = (rx) => {
      const found = block.match(rx);
      return found ? found[1] : "";
    };
    const productId = idOf(pick(/'PRODUCT_ID':\s*'([^']*)'/));
    const name = decodeInlineEntities(pick(/'NAME':\s*'((?:[^'\\]|\\.)*)'/));
    const price = Number(pick(/'PRICE':\s*([\d.]+)/)) || 0;
    const qty = Number(pick(/'QUANTITY':\s*([\d.]+)/)) || 1;
    const stockRaw = Number(pick(/'AVAILABLE_QUANTITY':\s*'?([\d.]+)'?/));
    const stock = Number.isFinite(stockRaw) && stockRaw > 0 ? stockRaw : null;
    const canBuy = /'CAN_BUY':\s*'Y'/.test(block);
    if (productId == null || !name || !price) return null;
    return {
      name,
      price,
      qty,
      href: absUrl(pick(/'DETAIL_PAGE_URL':\s*'([^']*)'/), origin),
      image: absUrl(pick(/'DETAIL_PICTURE_SRC_ORIGINAL':\s*'([^']*)'/), origin),
      productId,
      basketItemId: mark.id,
      cartItemId: mark.id,
      available: canBuy && stock !== null ? stock > 0 : canBuy,
      stock,
      maxQty: stock
    };
  }).filter(Boolean);
}

async function getCart(ctx) {
  const { origin, label } = ctx;
  const page = await getPage(`${origin}/basket/`, label);
  if (page.looksLikeLogin) {
    throw new Error(`${label}: нет доступа к корзине — войдите в личный кабинет.`);
  }

  // Новый PartsDirect: позиции только в inline-конфиге.
  const inlineRows = parseBasketRowsInline(page.html, origin);
  if (inlineRows.length) return inlineRows;

  // Старая разметка: готовые строки в DOM.
  const doc = parseHtml(page.html);
  const rows = [...doc.querySelectorAll('tr[data-entity="basket-item"]')].map((row) => {
    const basketId = row.getAttribute("data-id") || "";
    const productId = idOf([
      row.querySelector(".fast_view[data-param-id]")?.getAttribute("data-param-id"),
      row.querySelector("[data-param-id]")?.getAttribute("data-param-id")
    ]);
    // В inline-конфиге Bitrix у строки есть AVAILABLE_QUANTITY. parseHtml()
    // вырезает скрипты, поэтому ищем значение в исходном HTML.
    const availableMatch = basketId
      ? page.html.match(new RegExp(`'${basketId}':\\{[\\s\\S]*?AVAILABLE_QUANTITY':'(\\d+)'`))
      : null;
    // AVAILABLE_QUANTITY — реальный остаток из inline-конфига, но общий по
    // складу. Без него остаток неизвестен (не 99 и не выдуманный true).
    const stock = availableMatch && Number(availableMatch[1]) > 0
      ? Number(availableMatch[1])
      : null;
    const rowControl = row.querySelector(
      ".partsdirect-cart-control[data-max-quantity], [data-pd-cart-control][data-max-quantity]"
    );
    const rowMax = numOrNull(rowControl?.getAttribute("data-max-quantity"));
    const maxQty = stock === null
      ? null
      : (rowMax !== null && rowMax > 0 ? Math.min(rowMax, stock) : stock);
    const rowText = (row.textContent || "").replace(/\s+/g, " ");
    let available = flagOf(rowControl?.getAttribute("data-available"));
    if (available === null && /НЕТ\s+В\s+НАЛИЧИИ/i.test(rowText)) available = false;
    if (available === null && /В\s+НАЛИЧИИ/i.test(rowText)) available = true;
    if (available === null && stock !== null) available = stock > 0;

    const qtyInput = row.querySelector('input[data-entity="basket-item-quantity-field"]');
    return {
      name: (row.querySelector('[data-entity="basket-item-name"]')?.textContent || "")
        .replace(/\s+/g, " ")
        .trim(),
      article: (row.querySelector(".pd-cart-art-basket")?.textContent || "")
        .replace(/^\s*Артикул\s*:\s*/i, "")
        .replace(/\s+/g, " ")
        .trim(),
      price: money(
        row.querySelector(
          ".partsdirect-basket__pricebox:not(.partsdirect-basket__pricebox--wholesale) .partsdirect-basket__price-current"
        )?.textContent || row.querySelector(".partsdirect-basket__price-current")?.textContent
      ),
      qty: Number(qtyInput?.getAttribute("value") || qtyInput?.value) || 1,
      href: absUrl(row.querySelector(".basket-item-image-link")?.getAttribute("href"), origin),
      image: imgSrc(row.querySelector("img.basket-item-image"), origin),
      productId,
      basketItemId: basketId || null,
      cartItemId: basketId || null,
      available,
      stock,
      maxQty
    };
  }).filter((x) => x.name);

  // AVAILABLE_QUANTITY в корзине — общий остаток склада и может быть больше
  // доступного именно этому товару (на карточке data-max-quantity). Уточняем
  // предел по странице товара; если страница недоступна, остаётся значение
  // из конфига корзины.
  return await mapLimit(rows, 4, async (row) => {
    if (!row.href) return row;
    try {
      const detail = await getPage(row.href, `${label} товар ${row.productId || row.name}`);
      const detailDoc = parseHtml(detail.html);
      const control = detailDoc.querySelector(
        ".partsdirect-cart-control[data-max-quantity], [data-pd-cart-control][data-max-quantity]"
      );
      const detailMax = numOrNull(control?.getAttribute("data-max-quantity"));
      const stockText = String(detailDoc.querySelector(".item-stock .value")?.textContent || "")
        .replace(/\s+/g, " ")
        .trim();
      const noStock = /НЕТ\s+В\s+НАЛИЧИИ/i.test(stockText);
      const inStock = /В\s+НАЛИЧИИ/i.test(stockText);
      // data-max-quantity уже учитывает город — сохраняем его приоритет.
      if (detailMax !== null && detailMax > 0) {
        row.maxQty = detailMax;
        row.stock = detailMax;
      } else if (noStock || detailMax === 0) {
        row.maxQty = 0;
        row.stock = 0;
      }
      if (noStock || detailMax === 0) row.available = false;
      else if (inStock || (detailMax !== null && detailMax > 0)) row.available = true;
      // Признаков нет — оставляем значение, выведенное из корзины (вплоть до null).
    } catch (_) {
      // Корзина важнее уточнения остатка: оставляем ранее найденный предел.
    }
    return row;
  });
}

async function basketItems(origin, label) {
  const data = (await getJson(`${origin}/ajax/partsdirect_basket.php`, label)) || {};
  return data.items && typeof data.items === "object" && !Array.isArray(data.items)
    ? data.items
    : {};
}

function basketRow(items, offer) {
  // Сначала по id строки корзины, затем по id товара (аналог resolveProductId):
  // после добавления сервер возвращает именно этот набор полей.
  const basketIds = [offer?.basketItemId, offer?.cartItemId, offer?.itemId]
    .map((value) => idOf(value))
    .filter((value) => value != null);
  for (const id of basketIds) {
    const found = Object.entries(items).find(([, row]) => String(row?.basketId) === String(id));
    if (found) return { productId: found[0], ...found[1] };
  }
  const productId = idOf([offer?.productId, offer?.product_id, offer?.id, offer?.product?.id]);
  if (productId != null && items[String(productId)]) {
    return { productId: String(productId), ...items[String(productId)] };
  }
  return null;
}

async function addCartItem(ctx, offer = {}) {
  const { origin, label } = ctx;
  const productId = idOf([offer.productId, offer.product_id, offer.id, offer.product?.id, offer.offerId]);
  if (productId == null) {
    throw new Error(`${label}: неизвестен id товара — выполните поиск заново.`);
  }
  const qty = Math.max(1, Number(offer.qty) || 1);
  const result = await post(`${origin}/ajax/item.php`, {
    "prop[]": 0,
    quantity: qty,
    add_item: "Y",
    rid: "",
    offers: "N",
    iblockID: offer.iblockId || 33,
    part_props: "",
    add_props: "N",
    props: '""',
    item: productId,
    basket_props: ""
  }, label);

  // Добавляет endpoint обычно нужное число сразу, но на всякий случай
  // сверяем факт с серверной корзиной и добиваем точное значение.
  const items = await basketItems(origin, label);
  const row = basketRow(items, { productId });
  if (!row) throw new Error(`${label}: товар добавлен, но не найден в корзине — обновите корзину.`);
  const actual = Number(row.quantity) || 1;
  if (actual !== qty) {
    await setCartQty(
      ctx,
      { ...offer, basketItemId: row.basketId, cartItemId: row.basketId, productId },
      qty
    );
    return { ...(result.data || {}), basketId: row.basketId, qty };
  }
  return { ...(result.data || {}), basketId: row.basketId, qty: actual };
}

async function removeCartItem(ctx, offer = {}) {
  const { origin, label } = ctx;
  const items = await basketItems(origin, label);
  const row = basketRow(items, offer);
  const basketId = idOf([offer.basketItemId, offer.cartItemId, offer.itemId, row?.basketId]);
  if (basketId == null) {
    throw new Error(`${label}: неизвестен id позиции корзины — обновите корзину.`);
  }
  return await post(
    `${origin}/ajax/item.php?delete_basket_id=${encodeURIComponent(basketId)}`,
    {},
    label
  );
}

async function setCartQty(ctx, offer = {}, qty) {
  const { origin, label } = ctx;
  const items = await basketItems(origin, label);
  const row = basketRow(items, offer);
  const basketId = idOf([offer.basketItemId, offer.cartItemId, offer.itemId, row?.basketId]);
  if (basketId == null) {
    throw new Error(`${label}: неизвестен id позиции корзины — обновите корзину.`);
  }
  const wanted = Math.max(1, Number(qty) || 1);
  await post(
    `${origin}/ajax/item.php?update_basket_id=${encodeURIComponent(basketId)}&quantity=${wanted}`,
    {},
    label
  );
  const after = await basketItems(origin, label);
  const updated = basketRow(after, { basketItemId: basketId });
  return { ok: true, qty: Number(updated?.quantity) || wanted, basketId };
}

function parseOrderCards(doc, origin) {
  const cards = [...doc.querySelectorAll(".partsdirect-orders-card")].map((card) => {
    const name = (card.querySelector(".partsdirect-orders-card__name")?.textContent || "")
      .replace(/\s+/g, " ")
      .trim();
    const meta = (card.querySelector(".partsdirect-orders-card__meta")?.textContent || "")
      .replace(/\s+/g, " ")
      .trim();
    const text = `${name} ${meta}`;
    const numMatch = text.match(/№\s*(\d+)/) || text.match(/\b(\d{6,})\b/);
    const dateMatch = text.match(/(\d{2}\.\d{2}\.\d{4})/);
    if (!numMatch || !dateMatch) return null;
    const href = card.querySelector(
      'a.partsdirect-orders-card__more, a.sale-order-list-about-link, a[href*="/personal/orders/"]'
    )?.getAttribute("href");
    return {
      num: numMatch[1],
      date: dateMatch[1],
      href: href ? absUrl(href, origin) : `${origin}/personal/orders/${numMatch[1]}/`,
      status: meta,
      cancelled: isCancelled(meta)
    };
  }).filter(Boolean);
  if (cards.length) return cards;

  return [...doc.querySelectorAll(".sale-order-list-container")]
    .map((card) => {
      const title = (card.querySelector(".sale-order-list-title")?.textContent || "")
        .replace(/\s+/g, " ")
        .trim();
      const m = title.match(/Заказ\s*№(\d+)\s*от\s*(\d{2}\.\d{2}\.\d{4})/);
      if (!m) return null;
      const href = card.querySelector('a[href*="personal/order/?ID="], a[href*="/personal/orders/"]')?.getAttribute("href");
      const status = orderStatus(card.querySelector(".sale-order-list-status")?.textContent);
      return {
        num: m[1],
        date: m[2],
        href: href ? absUrl(href, origin) : `${origin}/personal/order/?ID=${m[1]}`,
        status,
        cancelled: isCancelled(status)
      };
    })
    .filter(Boolean);
}

function qtyOf(text) {
  const value = qtyFrom(text);
  if (value > 1) return value;
  const m = String(text || "").match(/(\d+)/);
  return m ? Number(m[1]) || 1 : 1;
}

function parseDetailItems(doc) {
  const custom = [...doc.querySelectorAll(".partsdirect-order-detail__product")]
    .map((row) => {
      const name = (
        row.querySelector(
          ".partsdirect-order-detail__product-main > span:not(.partsdirect-order-detail__product-stub), .partsdirect-order-detail__product-main"
        )?.textContent || ""
      ).replace(/\s+/g, " ").trim();
      const cells = [...row.querySelectorAll(".partsdirect-order-detail__product-cell")].map((cell) =>
        (cell.textContent || "").replace(/\s+/g, " ").trim()
      );
      const qtyCell = cells.find((t) => /\d+\s*шт/i.test(t)) || cells[1] || "";
      const priceCell = cells.find((t) => /[\d\s\u00a0]+[₽р]/.test(t)) || "";
      return { name, qty: qtyOf(qtyCell), price: money(priceCell) };
    })
    .filter((it) => it.name && it.price > 0);
  if (custom.length) return custom;

  return [...doc.querySelectorAll(".sale-order-detail-order-item-tr.sale-order-detail-order-basket-info")]
    .map((row) => {
      const name = (row.querySelector(".sale-order-detail-order-item-title")?.textContent || "")
        .replace(/\s+/g, " ")
        .trim();
      const price = money(row.querySelector(".bx-price:not(.all)")?.textContent);
      const sum = money(row.querySelector(".bx-price.all")?.textContent);
      const cells = [...row.querySelectorAll(".sale-order-detail-order-item-td")].map((td) =>
        (td.textContent || "").replace(/\s+/g, " ").trim()
      );
      const qtyCell = cells.find((t) => /\d+\s*шт/i.test(t)) || "";
      return { name, qty: qtyOf(qtyCell), price: price || sum };
    })
    .filter((it) => it.name && it.price > 0);
}

function detailStatus(doc) {
  const values = [...doc.querySelectorAll(".partsdirect-order-detail__field-value")].map((node) =>
    (node.textContent || "").replace(/\s+/g, " ").trim()
  );
  const found = values.find((v) => /оплачен|обработ|собран|готов|выдан|отмен|достав/i.test(v));
  return orderStatus(
    found || doc.querySelector(".sale-order-detail-about-order-inner-container-status-detail")?.textContent
  );
}

async function listOrders(ctx) {
  const { origin, label } = ctx;
  const found = new Map();
  for (let page = 1; page <= 10; page += 1) {
    const url = `${origin}/personal/orders/?filter_history=Y${page > 1 ? `&PAGEN_1=${page}` : ""}`;
    const res = await getPage(url, label);
    if (res.looksLikeLogin) {
      throw new Error(`${label}: нет доступа. Войдите в личный кабинет на ${origin}.`);
    }
    const cards = parseOrderCards(parseHtml(res.html), origin);
    if (!cards.length) break;
    for (const card of cards) found.set(card.num, card);

    const oldest = Math.min(...cards.map((c) => {
      const t = parseDmyToUtc(c.date);
      return Number.isNaN(t) ? Date.now() : t;
    }));
    if (oldest < ctx.cutoffMs) break;
  }

  const fresh = [...found.values()].filter((c) => {
    const t = parseDmyToUtc(c.date);
    return Number.isNaN(t) || t >= ctx.cutoffMs;
  });

  return await mapLimit(fresh, 4, async (card) => {
    const detail = await getPage(card.href, `${label} заказ ${card.num}`);
    if (detail.looksLikeLogin) {
      throw new Error(`${label}: сессия истекла. Войдите в личный кабинет на ${origin}.`);
    }
    const doc = parseHtml(detail.html);
    const status = detailStatus(doc) || card.status;
    return {
      ...card,
      status,
      cancelled: card.cancelled || isCancelled(status),
      items: parseDetailItems(doc)
    };
  });
}

async function listWarehouses(ctx) {
  const { origin, label } = ctx;
  const sessid = await fetchBitrixSessid(`${origin}/basket/`, label);
  const url = new URL("/bitrix/services/main/ajax.php", origin);
  url.searchParams.set("mode", "ajax");
  url.searchParams.set("c", "aspro:regionality.list.max");
  url.searchParams.set("action", "getMainCities");
  url.searchParams.set("sessid", sessid);
  url.searchParams.set("SITE_ID", "s1");
  url.searchParams.set("siteId", "s1");
  url.searchParams.set("url", "/basket/");
  url.searchParams.set("lastId", "0");
  url.searchParams.set("lang", "ru");

  const response = await post(url.toString(), {}, label);
  const raw = response.data?.data?.cities || [];
  const cities = Array.isArray(raw) ? raw : Object.values(raw);
  const warehouses = cities.map((c) => ({
    id: String(c.ID ?? ""),
    name: String(c.NAME || `Город ${c.ID ?? ""}`).replace(/\s+/g, " ").trim(),
    address: String(c.PATH || ""),
    current: Boolean(c.CURRENT)
  }));
  const current = warehouses.find((w) => w.current) || warehouses[0] || null;
  return {
    warehouses,
    currentId: current?.id || "",
    note: "Город меняется на сайте PartsDirect — от него зависят остатки. CFMod сохраняет только выбранное значение."
  };
}

const parser = {
  key: "partsdirect",
  label: "PartsDirect",
  crmfixName: "PartsDirect",
  origin: "https://www.partsdirect.ru",
  capabilities: {
    orders: true,
    offers: true,
    cart: true,
    warehouses: true,
    autoLogin: true,
    // Нет API оформления: после подтверждения открываем /order/ в видимой вкладке.
    autoPlaceOrder: false
  },
  config: {
    authPath: "/personal/orders/?filter_history=Y",
    loginPath: "/auth/"
  },
  auth: {
    url: (ctx) => `${ctx.origin}/personal/orders/?filter_history=Y`,
    isAuthorized: (ctx) => checkHtmlAuth({ ...ctx, authUrl: parser.auth.url(ctx) }),
    login: (ctx, credentials) =>
      loginWithForm({ ...ctx, loginUrl: `${ctx.origin}/auth/` }, credentials)
  },
  orders: { list: listOrders },
  offers: { search: searchOffers },
  cart: { get: getCart, add: addCartItem, setQty: setCartQty, remove: removeCartItem },
  warehouses: { list: listWarehouses },
  checkout: { url: (ctx) => `${ctx.origin}/order/` }
};

export default parser;
