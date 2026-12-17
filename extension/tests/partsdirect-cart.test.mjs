// Регрессия чтения корзины PartsDirect: сайт рендерит строки через JS,
// поэтому позиции лежат в inline-конфиге, а не в готовых <tr>.
import test from "node:test";
import assert from "node:assert/strict";
import { parseBasketRowsInline } from "../modules/suppliers/parsers/partsdirect.js";
import { callParser } from "../modules/suppliers/index.js";

const ORIGIN = "https://www.partsdirect.ru";

const INLINE_HTML = `
<script>
BX.Sale.BasketComponent.init({
  result: {'GRID':{'HEADERS':[],'ROWS':{
    '27444':{'ID':'27444','PRODUCT_ID':'61506','QUANTITY':1,'PRICE':925,
      'NAME':'Аккумулятор &#40;батарея&#41; для Apple iPhone 13',
      'DETAIL_PAGE_URL':'/goods/akkumulyator-iphone-13/',
      'DETAIL_PICTURE_SRC_ORIGINAL':'/upload/iblock/aa/photo.jpg',
      'AVAILABLE_QUANTITY':'3','CAN_BUY':'Y'},
    '27445':{'ID':'27445','PRODUCT_ID':'47346','QUANTITY':2,'PRICE':758,
      'NAME':'Аккумуляторная батарея для Apple iPhone 14',
      'DETAIL_PAGE_URL':'/goods/akkumulyator-iphone-14/',
      'DETAIL_PICTURE_SRC_ORIGINAL':'/upload/iblock/bb/photo.jpg',
      'AVAILABLE_QUANTITY':'5','CAN_BUY':'Y'}
  }},'BASKET_ITEMS_COUNT':2}
});
</script>
<script id="basket-item-template" type="text/html">
  <tr data-entity="basket-item" data-id="{{ID}}"></tr>
</script>`;

function reply(text, url = "") {
  return {
    ok: true,
    status: 200,
    url,
    text: async () => String(text),
    json: async () => JSON.parse(String(text))
  };
}

test("inline-конфигPartsDirect: позиции читаются, entity-сущности декодируются", () => {
  const rows = parseBasketRowsInline(INLINE_HTML, ORIGIN);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].productId, "61506");
  assert.equal(rows[0].basketItemId, "27444");
  assert.equal(rows[0].cartItemId, "27444");
  assert.equal(rows[0].name, "Аккумулятор (батарея) для Apple iPhone 13");
  assert.equal(rows[0].qty, 1);
  assert.equal(rows[0].price, 925);
  assert.equal(rows[0].stock, 3);
  assert.equal(rows[0].maxQty, 3);
  assert.equal(rows[0].available, true);
  assert.equal(rows[0].href, `${ORIGIN}/goods/akkumulyator-iphone-13/`);
  assert.equal(rows[0].image, `${ORIGIN}/upload/iblock/aa/photo.jpg`);
});

test("вторая позиция: количество и цена из inline-конфига", () => {
  const rows = parseBasketRowsInline(INLINE_HTML, ORIGIN);
  assert.equal(rows[1].productId, "47346");
  assert.equal(rows[1].qty, 2);
  assert.equal(rows[1].price, 758);
});

test("нет inline-конфига — пустой список (старая разметка обрабатывается отдельно)", () => {
  assert.deepEqual(parseBasketRowsInline('<div><tr data-entity="basket-item"></tr></div>', ORIGIN), []);
  assert.deepEqual(parseBasketRowsInline("", ORIGIN), []);
});

test("cart.get через контракт парсера возвращает обе позиции", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => reply(INLINE_HTML, String(url));
  try {
    const env = await callParser("partsdirect", "cart.get", { origin: ORIGIN }, {});
    assert.equal(env.ok, true, env.error);
    assert.equal(env.data.items.length, 2);
    assert.equal(env.data.items[0].productId, "61506");
    assert.equal(env.data.items[0].cartItemId, "27444");
    assert.equal(env.data.items[1].qty, 2);
    assert.ok(env.data.total > 0);
  } finally {
    globalThis.fetch = original;
  }
});
