// Регрессия добавления в корзину: search → add → qty → remove у всех поставщиков.
// Сеть, DOM и chrome API подменены — тесты работают полностью офлайн.
import test from "node:test";
import assert from "node:assert/strict";
import { callParser, callParserHost } from "../modules/suppliers/index.js";
import { normalizeOffer, normalizeCartItem } from "../modules/suppliers/contracts.js";
import { idOf } from "../modules/suppliers/helpers.js";

const MOBA_ORIGIN = "https://novosibirsk.moba.ru";
const LIBERTI_ORIGIN = "https://www.liberti.ru";
const PD_ORIGIN = "https://www.partsdirect.ru";
const ML_ORIGIN = "https://mlservice.pro";

function reply(text, url = "") {
  return {
    ok: true,
    status: 200,
    url,
    text: async () => String(text),
    json: async () => JSON.parse(String(text))
  };
}

function withFetch(handler) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({
      url: String(url),
      method: String(init.method || "GET"),
      body: init.body,
      headers: init.headers || {}
    });
    return handler(String(url), init, calls);
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

/** Минимальный DOMParser для поисковых карточек: parser'ы читают только эти узлы. */
function withDom(doc) {
  const original = globalThis.DOMParser;
  globalThis.DOMParser = class {
    parseFromString() {
      return {
        body: { textContent: "" },
        querySelectorAll: (sel) => doc[sel] || [],
        querySelector: (sel) => (doc[sel] || [])[0] || null
      };
    }
  };
  return () => { globalThis.DOMParser = original; };
}

function el({ text = "", attrs = {}, children = {} } = {}) {
  return {
    textContent: text,
    getAttribute: (name) => (Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null),
    querySelector: (sel) => children[sel] || null,
    querySelectorAll: (sel) => children[sel] || []
  };
}

function bodyOf(calls, fragment) {
  const call = calls.find((c) => c.url.includes(fragment) && c.method === "POST");
  assert.ok(call, `нет POST-запроса на ${fragment}`);
  return call.body;
}

test("idOf: пустая строка не id, fallback по всем полям и вложенным объектам", () => {
  assert.equal(idOf(""), null);
  assert.equal(idOf("   "), null);
  assert.equal(idOf(0), null);
  assert.equal(idOf({ productId: "", id: "42" }), "42");
  assert.equal(idOf({ product_id: 7 }), 7);
  assert.equal(idOf({ product: { id: 9 } }), 9);
});

test("normalizeOffer/normalizeCartItem не подставляют пустую строку вместо id", () => {
  const offer = normalizeOffer({ productId: "", id: 12, name: "Матрица", price: 100 });
  assert.equal(offer.productId, 12);
  assert.equal(normalizeOffer({ name: "Без id", price: 1 }).productId, null);
  const item = normalizeCartItem({ cartItemId: "", basketItemId: 55, productId: 12, qty: 1 });
  assert.equal(item.cartItemId, 55);
  assert.equal(item.productId, 12);
});

test("moba: поля живого HTML (products[].id) → search → add → qty → remove", async () => {
  // Структура скопирована с сохранённого каталога: payload: {"products":[...]},
  // реальный id товара лежит в поле "id" (число), а не в productId.
  const html = `<script>
    window.FB_MOBA.alpineInitService.addModule({ name: 'catalog', payload: {"products":[
      {"id":32349,"link":"/catalog/displei/matrix/","article":"LCD-MTX-1",
       "name":"Матрица для iPhone","image":"/upload/matrix.jpg",
       "price":16200,"discountPrice":13790,
       "meta":{"available":true},"basket":{"current":0,"max":3,"in_stock":2}}
    ]} });
  </script>`;
  const net = withFetch((url) => {
    if (url.includes("/catalog/?q=")) return reply(html, url);
    if (url.endsWith("/api/cart/items")) return reply('{"ok":true}', url);
    if (url.includes("/api/cart/items/quantity")) return reply('{"ok":true}', url);
    if (url.includes("/api/cart/items/remove")) return reply('{"ok":true}', url);
    if (url.includes("/api/cart")) {
      return reply(JSON.stringify({ cartProducts: [{
        basketItemId: 909, productId: 32349, quantity: 1, title: "Матрица для iPhone", price: 13790
      }] }), url);
    }
    throw new Error(`Неожиданный запрос: ${url}`);
  });
  try {
    const found = await callParser("moba", "offers.search", { origin: MOBA_ORIGIN }, { query: "матрица" });
    assert.equal(found.ok, true, found.error);
    assert.equal(found.data.length, 1);
    const offer = found.data[0];
    assert.equal(offer.productId, 32349);
    assert.equal(offer.price, 13790);

    const added = await callParser("moba", "cart.add", {}, { offer: { ...offer, qty: 2 } });
    assert.equal(added.ok, true, added.error);
    assert.deepEqual(JSON.parse(bodyOf(net.calls, "/api/cart/items")), { productId: 32349 });
    // qty > 1: Moba отдельно выставляет количество по basketItemId из /api/cart.
    assert.deepEqual(JSON.parse(bodyOf(net.calls, "/api/cart/items/quantity")), {
      quantity: 2, productId: 32349, basketItemId: 909
    });

    const qty = await callParser("moba", "cart.setQty", {}, {
      offer: { ...offer, basketItemId: 909 }, qty: 3
    });
    assert.equal(qty.ok, true, qty.error);
    const removed = await callParser("moba", "cart.remove", {}, {
      offer: { ...offer, basketItemId: 909 }
    });
    assert.equal(removed.ok, true, removed.error);
    assert.equal(JSON.parse(bodyOf(net.calls, "/api/cart/items/remove")).productId, 32349);
  } finally {
    net.restore();
  }
});

test("moba: пустой productId не передаётся как id, но настоящий id из fallback работает", async () => {
  const net = withFetch((url) => reply('{"ok":true}', url));
  try {
    const bad = await callParser("moba", "cart.add", {}, { offer: { productId: "", id: "" } });
    assert.equal(bad.ok, false);
    assert.match(bad.error, /неизвестен id товара/);
    assert.equal(net.calls.length, 0, "при отсутствии id не должно быть сетевых запросов");

    const good = await callParser("moba", "cart.add", {}, {
      offer: { productId: "", id: 555, product_id: "" }
    });
    assert.equal(good.ok, true, good.error);
    assert.deepEqual(JSON.parse(bodyOf(net.calls, "/api/cart/items")), { productId: 555 });
  } finally {
    net.restore();
  }
});

test("liberti: search → add с sessid и id карточки", async () => {
  const card = el({
    text: "В наличии 3 шт.",
    attrs: { "data-id": "7788" },
    children: {
      ".product-list-item__name-link": el({ text: "Матрица LP", attrs: { href: "/catalog/matrix.html" } }),
      ".product-list-item__article": el({ text: "Артикул: LP-1" }),
      ".product-list-item__price-value": el({ text: "4 150 ₽" }),
      ".product-list-item__availability": el({ text: "В наличии 3 шт." }),
      img: el({ attrs: { src: "/i.jpg" } })
    }
  });
  const restoreDom = withDom({ ".product-list-item[data-id]": [card] });
  const net = withFetch((url) => {
    if (url.includes("/search/?q=")) return reply("<html></html>", url);
    if (url.includes("/personal/cart/")) return reply('bitrix_sessid:"SESS123"', url);
    if (url.includes("/local/public/basket.php")) return reply('{"RESULT":"OK"}', url);
    throw new Error(`Неожиданный запрос: ${url}`);
  });
  try {
    const found = await callParser("liberti", "offers.search", { origin: LIBERTI_ORIGIN }, { query: "матрица" });
    assert.equal(found.ok, true, found.error);
    const offer = found.data[0];
    assert.equal(offer.productId, "7788");

    const added = await callParser("liberti", "cart.add", {}, { offer });
    assert.equal(added.ok, true, added.error);
    const params = new URLSearchParams(bodyOf(net.calls, "/local/public/basket.php"));
    assert.equal(params.get("method"), "add");
    assert.equal(params.get("id"), "7788");
    assert.equal(params.get("sessid"), "SESS123");
  } finally {
    net.restore();
    restoreDom();
  }
});

test("partsdirect: search → add → проверка корзины по id товара", async () => {
  const control = el({ attrs: { "data-max-quantity": "5", "data-iblock-id": "33", "data-basket-id": "b55" } });
  const card = el({
    text: "В наличии",
    attrs: { "data-product-id": "9911" },
    children: {
      ".partsdirect-cart-control, [data-pd-cart-control]": control,
      ".item-stock .value": el({ text: "В наличии" }),
      ".pd-cart-name, .partsdirect-card__name-link": el({ text: "Матрица PD" }),
      ".partsdirect-card__sku, .pd-cart-art-basket": el({ text: "PD-1" }),
      ".partsdirect-card__pricebox--primary .partsdirect-card__price-current": el({ text: "4 150 ₽" }),
      'a.partsdirect-card__link[href^="/goods/"]': el({ attrs: { href: "/goods/matrix/" } }),
      ".partsdirect-card__gallery img, img[alt]": el({ attrs: { src: "/im.jpg" } })
    }
  });
  const restoreDom = withDom({ "article[data-product-id]": [card] });
  const net = withFetch((url) => {
    if (url.includes("/catalog/?q=")) return reply("<html></html>", url);
    if (url.includes("/ajax/item.php") && !url.includes("basket")) return reply("", url);
    if (url.includes("/ajax/partsdirect_basket.php")) {
      return reply(JSON.stringify({ items: { 9911: { basketId: "b55", quantity: 1 } } }), url);
    }
    throw new Error(`Неnexpected request: ${url}`);
  });
  try {
    const found = await callParser("partsdirect", "offers.search", { origin: PD_ORIGIN }, { query: "матрица" });
    assert.equal(found.ok, true, found.error);
    const offer = found.data[0];
    assert.equal(offer.productId, "9911");

    const added = await callParser("partsdirect", "cart.add", {}, { offer });
    assert.equal(added.ok, true, added.error);
    const params = new URLSearchParams(bodyOf(net.calls, "/ajax/item.php"));
    assert.equal(params.get("item"), "9911");
    assert.equal(params.get("add_item"), "Y");
    assert.equal(added.data.basketId, "b55");
  } finally {
    net.restore();
    restoreDom();
  }
});

test("mlservice: search → cart.add через host → variantId доходит до localStorage", async () => {
  const net = withFetch((url) => {
    if (url.includes("/api/products?search=")) {
      return reply(JSON.stringify({ items: [{
        id: 4242, name: "Матрица ML", sku: "ML-1", min_price: 3900,
        first_variant_id: 777, slug: "matrix", in_stock: true
      }] }), url);
    }
    throw new Error(`Неожиданный запрос: ${url}`);
  });

  const data = new Map();
  const previous = {
    chrome: globalThis.chrome,
    localStorage: globalThis.localStorage,
    window: globalThis.window,
    StorageEvent: globalThis.StorageEvent
  };
  globalThis.localStorage = {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value))
  };
  globalThis.window = { dispatchEvent: () => {} };
  globalThis.StorageEvent = class {};
  globalThis.chrome = {
    tabs: {
      query: async () => [{ id: 1, url: `${ML_ORIGIN}/cart` }],
      get: async (id) => ({ id, status: "complete" }),
      onUpdated: { addListener: () => {}, removeListener: () => {} },
      create: async () => ({ id: 2 }),
      remove: async () => {}
    },
    scripting: {
      executeScript: async ({ func, args }) => [{ result: func(...(args || [])) }]
    }
  };
  try {
    const found = await callParser("mlservice", "offers.search", { origin: ML_ORIGIN }, { query: "матрица" });
    assert.equal(found.ok, true, found.error);
    const offer = found.data[0];
    assert.equal(offer.productId, 4242);
    assert.equal(offer.variantId, 777);
    assert.equal(offer.firstVariantId, 777);

    const added = await callParserHost("mlservice", "cart.add", { origin: ML_ORIGIN }, { offer });
    assert.equal(added.ok, true, added.error);
    let cart = JSON.parse(data.get("parts-cart"));
    assert.equal(cart.state.items[0].variant_id, 777);
    assert.equal(cart.state.items[0].product_id, 4242);
    assert.equal(cart.state.items[0].quantity, 1);

    const qty = await callParserHost("mlservice", "cart.setQty", { origin: ML_ORIGIN }, {
      offer: { ...offer, variantId: 777 }, qty: 3
    });
    assert.equal(qty.ok, true, qty.error);
    cart = JSON.parse(data.get("parts-cart"));
    assert.equal(cart.state.items[0].quantity, 3);

    const removed = await callParserHost("mlservice", "cart.remove", { origin: ML_ORIGIN }, { offer });
    assert.equal(removed.ok, true, removed.error);
    cart = JSON.parse(data.get("parts-cart"));
    assert.equal(cart.state.items.length, 0);
  } finally {
    net.restore();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  }
});
