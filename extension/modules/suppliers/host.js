// Привилегированные host-методы парсеров (только background).
//
// Здесь НЕТ названий поставщиков и селекторов: host.js умеет только
//   • найти/открыть вкладку нужного origin,
//   • выполнить переданную парсером функцию в контексте страницы,
//   • дождаться загрузки и аккуратно закрыть скрытую вкладку.
// Вся site-специфика (ключи localStorage, поля, формы) приходит от парсера
// в виде данных и сериализуемых функций.

function tabOrigin(url) {
  try {
    return new URL(url).origin;
  } catch (_) {
    return "";
  }
}

function waitForTabLoad(tabId, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(onUpdate);
      clearTimeout(timer);
      resolve();
    };
    const onUpdate = (updatedId, info) => {
      if (updatedId === tabId && info.status === "complete") finish();
    };
    const timer = setTimeout(finish, timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdate);
    chrome.tabs.get(tabId).then((tab) => {
      if (tab && tab.status === "complete") finish();
    }).catch(finish);
  });
}

/**
 * Выполнить функцию парсера во вкладке с нужным origin.
 * Существующие вкладки предпочитаются; если их нет — открывается скрытая.
 */
async function runInSupplierTab(ctx, config, func, args, errorText) {
  const origin = ctx.origin;
  const tabPath = config.tabPath || "/";
  let tabs = (await chrome.tabs.query({})).filter(
    (t) => t.url && /^https?:\/\//i.test(t.url) && tabOrigin(t.url) === origin
  );
  if (!tabs.length) {
    const url = new URL(tabPath, origin).toString();
    const tab = await chrome.tabs.create({ url, active: false });
    await waitForTabLoad(tab.id, config.loadTimeoutMs || 15000);
    tabs = [tab];
  }

  let lastError = null;
  for (const tab of tabs) {
    try {
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func,
        args: args || []
      });
      if (result && result.error) {
        lastError = new Error(result.error);
        continue;
      }
      return result;
    } catch (err) {
      lastError = err;
    }
  }
  const detail = (lastError && lastError.message) || lastError || "нет доступной вкладки";
  throw new Error(`${errorText} — ${detail}`);
}

function errorPrefix(ctx, parser, kind) {
  const configured = parser.config && parser.config.hostErrorPrefix;
  return configured ? `${configured}: ${kind}` : `${ctx.label}: ${kind}`;
}

/** Прочитать корзину и контекст оформления из localStorage вкладки сайта. */
export async function hostCartGet(ctx, args, parser) {
  const config = parser.cart.hostConfig || {};
  const raw = await runInSupplierTab(
    ctx,
    config,
    parser.cart.tabReader,
    [],
    errorPrefix(ctx, parser, "не удалось прочитать корзину")
  );
  if (!raw || typeof raw !== "object") return { items: [], context: {} };
  const items = (raw.items || []).map((item) =>
    parser.cart.mapTabItem ? parser.cart.mapTabItem(item, ctx) : item
  );
  const context = parser.cart.mapTabContext ? parser.cart.mapTabContext(raw.context, ctx) : (raw.context || {});
  return { items, context };
}

/** Добавить / удалить / выставить точное количество в корзине сайта. */
export async function hostCartMutate(ctx, action, offer, qty, parser) {
  const config = parser.cart.hostConfig || {};
  const result = await runInSupplierTab(
    ctx,
    config,
    parser.cart.tabMutator,
    [{ action, offer: offer || {}, qty: Number(qty) || 0 }],
    errorPrefix(ctx, parser, "не удалось изменить корзину")
  );
  return { ok: true, action, ...(result && typeof result === "object" ? result : {}) };
}

/** Сохранить выбранный склад в localStorage вкладки сайта. */
export async function hostWarehouseSet(ctx, warehouse, parser) {
  const config = parser.warehouses.hostConfig || {};
  const warehouseId = warehouse && (warehouse.warehouseId ?? warehouse.id ?? warehouse.value);
  const result = await runInSupplierTab(
    ctx,
    config,
    parser.warehouses.tabSetter,
    [warehouseId],
    errorPrefix(ctx, parser, "не удалось сохранить склад")
  );
  return { ok: true, warehouseId: String(warehouseId ?? ""), ...(result || {}) };
}

/**
 * Оформление в скрытой вкладке (у парсеров с checkout.host === true).
 * Пользователь не видит перехода: вкладка active:false и закрывается после ответа.
 */
export async function hostCheckoutPlace(ctx, cart, options, parser) {
  const config = parser.checkout.hostConfig || {};
  const tab = await chrome.tabs.create({
    url: new URL(config.tabPath || "/", ctx.origin).toString(),
    active: false
  });
  try {
    await waitForTabLoad(tab.id, config.timeoutMs || 20000);
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: parser.checkout.tabSubmit,
      args: [options || {}]
    });
    if (!result || result.ok !== true) {
      throw new Error(
        (result && result.error) ||
        (parser.checkout.fallbackError || `Не удалось оформить заказ у ${ctx.label}.`)
      );
    }
    return parser.checkout.formatHostResult
      ? parser.checkout.formatHostResult(result, ctx)
      : { ok: true, ...result };
  } finally {
    await chrome.tabs.remove(tab.id).catch(() => {});
  }
}

/**
 * Универсальный fallback для парсеров с capabilities.autoPlaceOrder === false:
 * открываем страницу оформления в ВИДИМОЙ вкладке ровно один раз.
 */
export async function hostCheckoutOpen(ctx, args, parser) {
  const url =
    (args && typeof args.url === "string" && args.url) ||
    (typeof parser.checkout.url === "function" ? parser.checkout.url(ctx) : String(parser.checkout.url || ""));
  if (!url) throw new Error(`Нет адреса оформления для «${ctx.label}».`);
  await chrome.tabs.create({ url, active: true });
  return {
    ok: true,
    manual: true,
    url,
    message: `Корзина «${ctx.label}» готова. Завершите оформление на сайте поставщика.`
  };
}
