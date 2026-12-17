// Либерти (liberti.ru, Bitrix). ВСЯ site-специфика этого поставщика здесь.

import {
  getPage, parseHtml, absUrl, imgSrc, money, qtyFrom, orderStatus, isCancelled,
  mapLimit, parseDmyToUtc, formPost, fetchBitrixSessid, warehouseOf,
  checkHtmlAuth, loginWithForm, flagOf, numOrNull, idOf
} from "../helpers.js";

function parseLibertiList(doc) {
  return [...doc.querySelectorAll(".sale-order-list-container")]
    .map((card) => {
      const title = (card.querySelector(".sale-order-list-title")?.innerText || "")
        .replace(/\s+/g, " ")
        .trim();
      const m = title.match(/Заказ\s*№(\d+)\s*от\s*(\d{2}\.\d{2}\.\d{4})/);
      if (!m) return null;
      const href = card.querySelector('a[href*="personal/order/?ID="]')?.getAttribute("href");
      return { num: m[1], date: m[2], href: href || `/personal/order/?ID=${m[1]}` };
    })
    .filter(Boolean);
}

function parseLibertiItems(doc) {
  const rows = [...doc.querySelectorAll(".sale-order-detail-order-item-tr.sale-order-detail-order-basket-info")];
  return rows
    .map((row) => {
      const name = (row.querySelector(".sale-order-detail-order-item-title")?.innerText || "")
        .replace(/\s+/g, " ")
        .trim();
      const price = money(row.querySelector(".bx-price:not(.all)")?.innerText);
      const sum = money(row.querySelector(".bx-price.all")?.innerText);
      const cells = [...row.querySelectorAll(".sale-order-detail-order-item-td")].map((td) =>
        (td.innerText || "").replace(/\s+/g, " ").trim()
      );
      const qtyCell = cells.find((t) => /\d+\s*шт/.test(t)) || "";
      return { name, qty: qtyFrom(qtyCell), price, sum };
    })
    // В вёрстке Либерти есть скрытые мобильные дубли строк — у них цена 0.
    .filter((it) => (it.price > 0 || it.sum > 0) && it.name)
    .map(({ name, qty, price }) => ({ name, qty, price }));
}

async function listOrders(ctx) {
  const { origin, label } = ctx;
  const cards = [];
  for (let page = 1; page <= 10; page += 1) {
    const url = page === 1 ? `${origin}/personal/order/` : `${origin}/personal/order/?PAGEN_1=${page}`;
    const res = await getPage(url, label);
    if (res.looksLikeLogin) throw new Error(`${label}: нет доступа. Войдите в личный кабинет на ${origin}.`);

    const found = parseLibertiList(parseHtml(res.html));
    if (!found.length) break;
    cards.push(...found);

    const oldest = Math.min(
      ...found.map((c) => {
        const t = parseDmyToUtc(c.date);
        return Number.isNaN(t) ? Date.now() : t;
      })
    );
    if (oldest < ctx.cutoffMs) break;
  }

  const relevant = cards.filter((c) => {
    const t = parseDmyToUtc(c.date);
    return Number.isNaN(t) || t >= ctx.cutoffMs;
  });

  return await mapLimit(relevant, 4, async (card) => {
    const url = new URL(card.href, origin).toString();
    const page = await getPage(url, `${label} заказ ${card.num}`);
    if (page.looksLikeLogin) throw new Error(`${label}: сессия истекла. Войдите в личный кабинет на ${origin}.`);
    const doc = parseHtml(page.html);
    const items = parseLibertiItems(doc);
    const status = orderStatus(
      doc.querySelector(".sale-order-detail-about-order-inner-container-status-detail")?.innerText
    );
    return { ...card, status, cancelled: isCancelled(status), items };
  });
}

async function searchOffers(ctx, { query } = {}) {
  const { origin, label } = ctx;
  const page = await getPage(`${origin}/search/?q=${encodeURIComponent(query)}`, label);
  if (page.looksLikeLogin) throw new Error(`${label}: нет доступа к каталогу — войдите в личный кабинет.`);
  const doc = parseHtml(page.html);
  return [...doc.querySelectorAll(".product-list-item[data-id]")].map((card) => {
    const name = (card.querySelector(".product-list-item__name-link")?.textContent || "")
      .replace(/\s+/g, " ")
      .trim();
    const article = (card.querySelector(".product-list-item__article")?.textContent || "")
      .replace(/^\s*Артикул\s*:\s*/i, "")
      .trim();
    const price = money(card.querySelector(".product-list-item__price-value")?.textContent);
    const href = card.querySelector(".product-list-item__name-link")?.getAttribute("href");
    // Карточка Либерти показывает остаток текстом: «В наличии 4 шт.».
    const availability = (card.querySelector(".product-list-item__availability")?.textContent || "")
      .replace(/\s+/g, " ")
      .trim();
    const stockMatch = availability.match(/В наличии\s+(\d+)\s*шт/i);
    const available = /В наличии/i.test(availability) || /В наличии/i.test(card.textContent || "");
    const stock = stockMatch ? Number(stockMatch[1]) : (available ? null : 0);
    return {
      name,
      article,
      price,
      href: absUrl(href, origin),
      productId: idOf(card.getAttribute("data-id")),
      image: imgSrc(card.querySelector("img"), origin),
      available,
      stock,
      maxQty: stock
    };
  }).filter((o) => o.name && o.price > 0);
}

async function getCart(ctx) {
  const { origin, label } = ctx;
  const page = await getPage(`${origin}/personal/cart/`, label);
  if (page.looksLikeLogin) throw new Error(`${label}: нет доступа к корзине — войдите в личный кабинет.`);
  const doc = parseHtml(page.html);
  const nodes = [...doc.querySelectorAll(
    ".basket-item, .cart-item, [data-basket-item-id], .personal-cart__item, .basket-items-list-item-container"
  )];
  return nodes.map((node) => {
    const name = (node.querySelector(".basket-item__name, .cart-item__name, a[href$='.html']")?.textContent || "")
      .replace(/\s+/g, " ")
      .trim();
    const article = (node.querySelector("[class*='article']")?.textContent || "")
      .replace(/^\s*Артикул\s*:\s*/i, "")
      .trim();
    const priceText = node.querySelector("[data-var='price'], [class*='price']")?.textContent || "";
    const qtyText = node.querySelector("[name='quantity'], input[type='number']")?.getAttribute("value") ||
      node.querySelector("[name='quantity'], input[type='number']")?.value ||
      node.textContent?.match(/(\d+)\s*шт/i)?.[1] || "1";

    // Реальные атрибуты сайта. Раньше отсутствующий data-max превращался
    // в фейковые 99, из-за чего честный «остаток уточняется» превращался
    // в «остаток 99 шт.». Без данных остаток остаётся null.
    const attrStock = numOrNull(
      node.getAttribute("data-stock") ??
      node.getAttribute("data-available-quantity") ??
      node.getAttribute("data-max")
    );
    const attrMax = numOrNull(node.getAttribute("data-max"));
    const stock = attrStock;
    const maxQty = attrStock === null
      ? null
      : (attrMax !== null && attrMax > 0 ? Math.min(attrMax, attrStock) : attrStock);

    const rowText = (node.textContent || "").replace(/\s+/g, " ");
    let available = flagOf(node.getAttribute("data-available") ?? node.getAttribute("data-in-stock"));
    if (available === null && /НЕТ\s+В\s+НАЛИЧИИ|OUT\s+OF\s+STOCK/i.test(rowText)) available = false;
    if (available === null && /В\s+НАЛИЧИИ|IN\s+STOCK/i.test(rowText)) available = true;
    if (available === null && stock !== null) available = stock > 0;

    return {
      name,
      article,
      price: money(priceText),
      qty: Number(String(qtyText).replace(/[^\d]/g, "")) || 1,
      href: absUrl(node.querySelector("a[href]")?.getAttribute("href"), origin),
      image: imgSrc(node.querySelector("img"), origin),
      productId: idOf([node.getAttribute("data-id"), node.getAttribute("data-basket-item-id")]),
      // Сайт удаляет и меняет количество по id СТРОКИ корзины (data-id).
      basketItemId: idOf([node.getAttribute("data-basket-item-id"), node.getAttribute("data-id")]),
      cartItemId: idOf([node.getAttribute("data-basket-item-id"), node.getAttribute("data-id")]),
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
  }).filter((x) => x.name);
}

async function addCartItem(ctx, offer = {}) {
  const { origin, label } = ctx;
  const id = idOf([offer.productId, offer.product_id, offer.id, offer.product?.id, offer.offerId]);
  if (id == null) throw new Error(`${label}: неизвестен id товара.`);
  const sessid = await fetchBitrixSessid(`${origin}/personal/cart/`, label);
  return await formPost(`${origin}/local/public/basket.php`, {
    method: "add",
    id,
    quantity: offer.qty || 1,
    sessid
  }, label);
}

async function removeCartItem(ctx, offer = {}) {
  const { origin, label } = ctx;
  // Либерти удаляет позицию по id СТРОКИ корзины (data-id), а не по id товара.
  const itemId = idOf([offer.basketItemId, offer.cartItemId, offer.itemId, offer.productId, offer.id]);
  if (itemId == null) {
    throw new Error(`${label}: неизвестен id позиции корзины — обновите корзину.`);
  }
  const sessid = await fetchBitrixSessid(`${origin}/personal/cart/`, label);
  return await formPost(`${origin}/local/public/basket.php`, {
    method: "delete",
    itemId,
    ajax: "Y",
    sessid
  }, label);
}

/**
 * Либерти меняет количество через method=changeQuantity из build/basket.js.
 * itemId — id строки корзины (data-id), а не id товара каталога.
 */
async function setCartQty(ctx, offer = {}, qty) {
  const { origin, label } = ctx;
  const itemId = idOf([
    offer.basketItemId, offer.cartItemId, offer.itemId, offer.productId, offer.id
  ]);
  if (itemId == null) {
    throw new Error(`${label}: неизвестен id позиции корзины — обновите корзину.`);
  }
  const sessid = await fetchBitrixSessid(`${origin}/personal/cart/`, label);
  return await formPost(`${origin}/local/public/basket.php`, {
    method: "changeQuantity",
    itemId,
    quantity: qty,
    ajax: "Y",
    sessid
  }, label);
}

async function listWarehouses(ctx) {
  const { origin, label } = ctx;
  const page = await getPage(`${origin}/personal/cart/`, label);
  const match = page.html.match(/store-manager__store[^>]*>\s*([^<]+)/i);
  const name = match ? match[1].replace(/\s+/g, " ").trim() : "Основной склад";
  return {
    warehouses: [{ id: "", name: name || "Основной склад", address: "", current: true }],
    currentId: "",
    note: "Либерти не предоставляет API выбора склада — склад меняется на сайте поставщика."
  };
}

/**
 * Отправка формы заказа в скрытой вкладке. ФУНКЦИЯ СЕРИАЛИЗУЕТСЯ chrome.scripting,
 * поэтому не должна замыкаться на внешние переменные.
 */
async function submitOrderInTab(opts) {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const deadline = Date.now() + 20000;
  const pageText = () => (document.body?.innerText || "").replace(/\s+/g, " ");
  const successText = () => /заказ\s*(?:№\s*\d+\s*)?(?:оформлен|принят|создан|успешно)|заказ\s+успешно\s+оформлен|спасибо за заказ/i.test(pageText());
  const orderNumber = () => {
    const text = pageText();
    const m = text.match(/(?:заказ|№|#)\s*[:№#-]?\s*(\d{4,})/i);
    return m ? m[1] : null;
  };
  const visible = (el) => {
    if (!el) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const waitFor = async (fn, ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const value = fn();
      if (value) return value;
      await sleep(150);
    }
    return null;
  };
  const clickEl = (el) => {
    el.scrollIntoView?.({ block: "center" });
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }));
    el.click();
  };

  const findForm = () => {
    const direct = document.querySelector("#bx-soa-order-form");
    if (direct) return direct;
    const forms = [...document.querySelectorAll("form")];
    const scored = forms.map((form) => {
      const html = form.innerHTML || "";
      const text = (form.innerText || "").toLowerCase();
      let score = 0;
      if (/ORDER_PROP|PAY_SYSTEM|DELIVERY|ORDER_ID|soa-property|bx-soa/i.test(html)) score += 3;
      if (/оформить|подтвердить|заказать/.test(text)) score += 3;
      if (form.querySelector("input[name*='ORDER'], input[name*='PAY'], input[name*='DELIVERY']")) score += 2;
      if (visible(form)) score += 1;
      return { form, score };
    }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
    return scored[0]?.form || null;
  };

  const pickOption = (nodes, kinds) => {
    const re = new RegExp(kinds.join("|"), "i");
    for (const node of nodes) {
      const label = node.labels?.[0]?.innerText || node.closest("label")?.innerText || "";
      const text = `${label} ${node.value || ""} ${node.getAttribute("data-name") || ""} ${node.id || ""}`;
      if (!re.test(text)) continue;
      if (node.disabled) continue;
      if (node.type === "radio" || node.type === "checkbox") {
        if (!node.checked) node.click();
        node.checked = true;
        node.dispatchEvent(new Event("change", { bubbles: true }));
        node.dispatchEvent(new Event("input", { bubbles: true }));
      }
      return true;
    }
    return false;
  };

  let form = null;
  while (Date.now() < deadline) {
    if (successText()) return { ok: true, orderNumber: orderNumber() };
    form = findForm();
    if (form) break;
    // Иногда Bitrix рисует оформление без <form>, кнопкой вне формы.
    const standaloneBtn = [...document.querySelectorAll("button, input[type='submit'], a.btn")]
      .find((b) => visible(b) && /оформить заказ|оформить|подтвердить заказ/i.test((b.textContent || b.value || "").trim()));
    if (standaloneBtn) {
      form = standaloneBtn.closest("form") || document.querySelector("form") || standaloneBtn.closest("body");
      if (form) break;
    }
    await sleep(300);
  }
  if (!form) {
    return { ok: false, error: "Либерти: не найдена форма оформления. Откройте корзину/оформление на liberti.ru и проверьте вход в аккаунт." };
  }

  // Гарантийный чекбокс Либерти блокирует кнопку оформления классом
  // checkout__submit--disabled, пока он не отмечен.
  const guarantee = document.querySelector("#guaranteeCheckbox") ||
    [...document.querySelectorAll("input[type='checkbox']")].find((cb) => {
      const text = `${cb.id || ""} ${cb.name || ""} ${cb.labels?.[0]?.innerText || ""} ${cb.closest("label")?.innerText || ""}`;
      return /гарант|guarantee/i.test(text);
    });
  if (guarantee && !guarantee.checked) {
    guarantee.click();
    if (!guarantee.checked) {
      guarantee.checked = true;
      guarantee.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  // Согласие Bitrix UserConsent: если чекбокс не отмечен, сайт открывает
  // попап с кнопкой «Принимаю». Без него заказ не уходит.
  for (const control of [...document.querySelectorAll("[data-bx-user-consent]")]) {
    const cb = control.querySelector("input[type='checkbox']");
    if (!cb || cb.checked) continue;
    control.click();
    if (!cb.checked) {
      const accept = await waitFor(() => {
        const btn = document.querySelector("[data-bx-btn-accept]");
        return btn && visible(btn) ? btn : null;
      }, 4000);
      if (accept) {
        accept.click();
        await waitFor(() => cb.checked, 4000);
      }
    }
    if (!cb.checked) {
      cb.checked = true;
      cb.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  // Выбор оплаты/доставки: select + radio/checkbox варианты (Bitrix sale.order.ajax).
  for (const select of [...(form.querySelectorAll ? form.querySelectorAll("select") : [])]) {
    const name = `${select.name || ""} ${select.id || ""} ${(select.closest("label")?.innerText || "")}`.toUpperCase();
    if (/PAY_SYSTEM|PAYMENT|ОПЛАТ/.test(name)) {
      const kinds = opts?.payment === "invoice" ? ["безнал", "сч[её]т", "юрид", "перечислен"] :
        opts?.payment === "card" ? ["карт", "online", "онлайн", "sbp", "сбп"] : ["налич", "нал"];
      const re = new RegExp(kinds.join("|"), "i");
      const found = [...select.options].find((o) => !o.disabled && re.test(`${o.textContent || ""} ${o.value || ""}`));
      if (found) {
        select.value = found.value;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }
    if (/DELIVERY|ДОСТАВ/.test(name)) {
      const kinds = opts?.fulfillment === "delivery" ? ["доставк", "курьер"] : ["самовывоз", "самообслуж", "пункт", "магазин"];
      const re = new RegExp(kinds.join("|"), "i");
      const found = [...select.options].find((o) => !o.disabled && re.test(`${o.textContent || ""} ${o.value || ""}`));
      if (found) {
        select.value = found.value;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }
  }

  const inputs = [...document.querySelectorAll("input[type='radio'], input[type='checkbox']")];
  const payKinds = opts?.payment === "invoice" ? ["безнал", "сч[её]т", "юрид", "перечислен"] :
    opts?.payment === "card" ? ["карт", "online", "онлайн", "sbp", "сбп"] : ["налич", "нал"];
  const delKinds = opts?.fulfillment === "delivery" ? ["доставк", "курьер"] : ["самовывоз", "самообслуж", "пункт", "магазин"];
  pickOption(inputs.filter((n) => /PAY_SYSTEM|PAYMENT/i.test(`${n.name} ${n.id}`)), payKinds);
  pickOption(inputs.filter((n) => /DELIVERY/i.test(`${n.name} ${n.id}`)), delKinds);
  // Если имена нестандартные — пробуем по тексту метки среди всех радио.
  pickOption(inputs.filter((n) => n.type === "radio"), payKinds);
  pickOption(inputs.filter((n) => n.type === "radio"), delKinds);

  // Согласие/подтверждение (часто блокирует оформление).
  for (const cb of inputs.filter((n) => n.type === "checkbox" && !n.checked && visible(n))) {
    if (cb.closest("[data-bx-user-consent]")) continue;
    const text = `${cb.labels?.[0]?.innerText || ""} ${cb.closest("label")?.innerText || ""} ${cb.name || ""}`.toLowerCase();
    if (/соглас|персональн|политик|услов|оферт|agree|terms/.test(text)) {
      cb.click();
      cb.checked = true;
      cb.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  const missing = [...(form.querySelectorAll?.("input[required], select[required], textarea[required]") || [])]
    .filter((n) => visible(n) && (n.type === "checkbox" ? !n.checked : n.type === "radio" ? false : !String(n.value || "").trim()))
    .map((n) => (n.labels?.[0]?.innerText || n.placeholder || n.name || n.id || "поле").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  // Не блокируем по "невидимым" обязательным полям Bitrix.
  if (missing.length) {
    return { ok: false, error: `Либерти: заполните на сайте: ${[...new Set(missing)].slice(0, 6).join(", ")}` };
  }

  const isDisabled = (b) =>
    b.disabled || b.getAttribute("aria-disabled") === "true" || b.classList.contains("checkout__submit--disabled");
  const pickSubmit = () => {
    const candidates = [
      document.querySelector("#bx-soa-orderSave [data-save-button]"),
      form.querySelector("[data-save-button]"),
      document.querySelector("[data-save-button]"),
      form.querySelector(".checkout__submit"),
      document.querySelector(".checkout__submit"),
      form.querySelector("a.btn-order-save, button.btn-order-save"),
      document.querySelector("a.btn-order-save, button.btn-order-save"),
      ...(form.querySelectorAll?.("button, input[type='submit'], a") || []),
      ...document.querySelectorAll("button, input[type='submit'], a.btn, a.button")
    ].filter(Boolean);
    const seen = new Set();
    for (const b of candidates) {
      if (seen.has(b)) continue;
      seen.add(b);
      if (!visible(b) || isDisabled(b)) continue;
      const text = (b.textContent || b.value || "").replace(/\s+/g, " ").trim();
      if (b.matches?.("[data-save-button], .checkout__submit, .btn-order-save") ||
          /оформить заказ|оформить|подтвердить заказ|сделать заказ|заказать/i.test(text)) {
        return b;
      }
    }
    return null;
  };

  let submit = pickSubmit();
  if (!submit && guarantee && !guarantee.checked) {
    guarantee.click();
    submit = pickSubmit();
  }
  if (!submit) {
    const blocked = document.querySelector("#bx-soa-orderSave [data-save-button], [data-save-button], .checkout__submit");
    if (blocked && visible(blocked) && isDisabled(blocked)) {
      return { ok: false, error: "Либерти: кнопка оформления заблокирована — подтвердите гарантию/согласие на сайте." };
    }
    return { ok: false, error: "Либерти: кнопка оформления не найдена на странице. Проверьте корзину/авторизацию." };
  }

  // Bitrix иногда вешает обработчик на mousedown/click.
  clickEl(submit);

  const end = Date.now() + 20000;
  while (Date.now() < end) {
    if (successText() || /\/personal\/order\/(?:\?|\#|$)/i.test(location.href) && /спасибо|успеш/i.test(pageText())) {
      return { ok: true, orderNumber: orderNumber() };
    }
    // Если после клика сайт всё же показал попап согласия — принимаем.
    const accept = document.querySelector("[data-bx-btn-accept]");
    if (accept && visible(accept)) accept.click();
    const err = [...document.querySelectorAll(".bx-errortext, .errortext, .alert-danger, .form-error, .sale_order_full_table .error, .soa-property-error")]
      .filter((n) => visible(n))
      .map((n) => (n.textContent || "").replace(/\s+/g, " ").trim())
      .find(Boolean);
    if (err && !/загруз|подожд/i.test(err)) {
      return { ok: false, error: `Либерти: ${err}` };
    }
    await sleep(300);
  }

  // Последняя проверка: заказ мог оформиться, но текст другой.
  if (/order\/\?(?:ORDER_ID|ID)=\d+/i.test(location.href) || /success|accepted/i.test(location.href)) {
    return { ok: true, orderNumber: orderNumber() };
  }
  return { ok: false, error: "Либерти: подтверждение оформления не найдено. Проверьте список заказов на liberti.ru (возможно заказ уже создан)." };
}

const parser = {
  key: "liberti",
  label: "Либерти",
  crmfixName: "Либерти",
  origin: "https://liberti.ru",
  capabilities: {
    orders: true,
    offers: true,
    cart: true,
    warehouses: true,
    autoLogin: true,
    autoPlaceOrder: true
  },
  config: {
    authPath: "/personal/order/",
    loginPath: "/personal/?login=yes"
  },
  auth: {
    url: (ctx) => `${ctx.origin}/personal/order/`,
    isAuthorized: (ctx) => checkHtmlAuth({ ...ctx, authUrl: parser.auth.url(ctx) }),
    login: (ctx, credentials) =>
      loginWithForm({ ...ctx, loginUrl: `${ctx.origin}/personal/?login=yes` }, credentials)
  },
  orders: { list: listOrders },
  offers: { search: searchOffers },
  cart: { get: getCart, add: addCartItem, setQty: setCartQty, remove: removeCartItem },
  warehouses: { list: listWarehouses },
  checkout: {
    url: (ctx) => `${ctx.origin}/personal/order/make/`,
    // Оформление идёт в скрытой вкладке (host.js), API у сайта нет.
    host: true,
    hostConfig: { tabPath: "/personal/order/make/", timeoutMs: 20000 },
    fallbackError: "Не удалось оформить заказ Либерти.",
    tabSubmit: submitOrderInTab,
    formatHostResult: (res) => ({
      ok: true,
      supplier: "tab",
      orderId: res.orderId || null,
      orderNumber: res.orderNumber || null,
      orderUrl: "",
      message: `Заказ оформлен у Либерти${res.orderNumber ? `, № ${res.orderNumber}` : ""}.`
    })
  }
};

export default parser;
