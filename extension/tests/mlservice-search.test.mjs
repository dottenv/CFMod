// Регрессия поиска mlservice.pro: разные формы ответа API, HTML-fallback
// и явная ошибка при пустой выдаче. Сеть и DOM подменены — тесты офлайн.
import test from "node:test";
import assert from "node:assert/strict";
import { callParser } from "../modules/suppliers/index.js";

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
  globalThis.fetch = async (url, init = {}) => handler(String(url), init);
  return { restore: () => { globalThis.fetch = original; } };
}

/** Минимальный DOMParser: searchOffersHtml читает только querySelectorAll. */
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

function searchFetch(payload) {
  return withFetch((url) => {
    if (url.includes("/api/products?search=")) return reply(JSON.stringify(payload), url);
    if (url.includes("/search?q=")) return reply("<html></html>", url);
    throw new Error(`Неожиданный запрос: ${url}`);
  });
}

async function search(query = "матрица") {
  return await callParser("mlservice", "offers.search", { origin: ML_ORIGIN }, { query });
}

test("mlservice: {data:{items:[...]}} с ценой в price даёт 1 offer", async () => {
  const net = searchFetch({ data: { items: [{
    id: 101,
    name: "Матрица ML",
    sku: "ML-DATA-1",
    price: 4250,
    first_variant_id: 202,
    slug: "matrix-data",
    in_stock: true
  }] } });
  try {
    const found = await search();
    assert.equal(found.ok, true, found.error);
    assert.equal(found.data.length, 1);
    const offer = found.data[0];
    assert.equal(offer.productId, 101);
    assert.equal(offer.price, 4250);
    assert.equal(offer.variantId, 202);
    assert.equal(offer.firstVariantId, 202);
    assert.equal(offer.slug, "matrix-data");
    assert.match(offer.href, /\/catalog\/matrix-data$/);
    assert.equal(offer.available, true);
  } finally {
    net.restore();
  }
});

test("mlservice: ответ-массив с min_price даёт 1 offer", async () => {
  const net = searchFetch([{
    id: 102,
    name: "Матрица из массива",
    sku: "ML-ARR-1",
    min_price: 3900,
    variant_id: 303,
    slug: "matrix-array"
  }]);
  try {
    const found = await search();
    assert.equal(found.ok, true, found.error);
    assert.equal(found.data.length, 1);
    assert.equal(found.data[0].price, 3900);
    assert.equal(found.data[0].productId, 102);
    assert.equal(found.data[0].variantId, 303);
  } finally {
    net.restore();
  }
});

test("mlservice: sale_price с валютой и tier_prices тоже распознаются как цена", async () => {
  const net = searchFetch([
    { id: 1, name: "Со скидкой", sale_price: "$1 290", slug: "sale" },
    {
      id: 2,
      name: "По ступеням",
      tier_prices: JSON.stringify({ retail: 890, wholesale: 750 }),
      slug: "tier"
    }
  ]);
  try {
    const found = await search();
    assert.equal(found.ok, true, found.error);
    assert.equal(found.data.length, 2);
    assert.deepEqual(found.data.map((o) => o.price), [1290, 890]);
  } finally {
    net.restore();
  }
});

test("mlservice: пустой API и HTML без карточек → ok:false с текстом про 0 товаров", async () => {
  const restoreDom = withDom({});
  const net = searchFetch({ items: [] });
  try {
    const found = await search("нет-такого-товара");
    assert.equal(found.ok, false);
    assert.match(found.error, /0 товаров/);
  } finally {
    net.restore();
    restoreDom();
  }
});
