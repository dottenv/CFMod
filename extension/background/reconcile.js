// Сверка заказов поставщиков с закупками CrmFix, незнакомые номенклатуры
// и уведомления. Никаких подписок chrome.* — только функции и chrome API.

import { reconcile, normName, parseDmyToUtc, normalizeInvoices, DAY_MS } from "../shared/reconcile.js";
import { mappingFor, normalizeOptionList } from "../shared/mappings.js";
import {
  odata,
  odataQuery,
  odataAll,
  odataString,
  findSupplier,
  findServiceCenter
} from "./crmfix-api.js";
import { appendItemsToInvoice, createInvoice } from "./order-serialize.js";
import { findCrmfixTab, getSettings, notifyCrmfix } from "./settings.js";
import { activeSuppliers, authByKey, checkAuth, safeError } from "./suppliers.js";
import { ensureCrmfixSession, getContext } from "./session.js";
import { invokeParser } from "./parser-call.js";

const NOTIFY_ID = "crmfix-reconcile";
const PENDING_UNKNOWN_KEY = "pendingUnknownParts";

async function collectSupplierOrders(supplier, daysBack) {
  const env = await invokeParser(supplier, "orders.list", { daysBack });
  if (!env.ok) throw new Error(env.error || `Не удалось загрузить заказы «${supplier.label}»`);
  const data = env.data || {};
  return { orders: data.orders || [], skipped: data.skipped || [] };
}


async function getInvoicesRaw(token, { supplierId, serviceCenterId, fromMs, toMs }) {
  const filter = [
    `CreatedAt ge ${new Date(fromMs).toISOString()}`,
    `CreatedAt le ${new Date(toMs).toISOString()}`,
    "Deleted eq false",
    "Hidden ne true",
    `ServiceCenterId eq ${serviceCenterId}`,
    `SupplierId eq ${supplierId}`
  ].join(" and ");

  return await odataAll(token, "/odata/warehouseInvoices", {
    filter,
    expand: "PartItems($expand=Part($select=Name,Code,Barcode)),Supplier($select=Name)",
    orderby: "CreatedAt desc"
  });
}

async function findPartByName(token, name, serviceCenterId) {
  const nameFilter = `Deleted eq false and Name eq ${odataString(name)}`;
  const select = "Id,Name,ServiceCenterId,FolderId,PurchasePrice,SellingPrice";

  if (serviceCenterId) {
    const own = await odata(
      token,
      `/odata/warehouseParts${odataQuery({
        select,
        top: 5,
        filter: `${nameFilter} and ServiceCenterId eq ${serviceCenterId}`
      })}`
    );
    const found = (own.value || [])[0];
    if (found) return found;
  }

  const data = await odata(token, `/odata/warehouseParts${odataQuery({ select, top: 5, filter: nameFilter })}`);
  const list = data.value || [];
  if (!list.length) return null;
  return list.find((p) => p.ServiceCenterId === serviceCenterId) || list[0];
}

async function resolveParts(token, names, serviceCenterId) {
  const map = new Map();
  const unresolved = [];
  for (const name of names) {
    const found = await findPartByName(token, name, serviceCenterId);
    if (found) map.set(name, found);
    else unresolved.push(name);
  }
  return { map, unresolved };
}

// Модели: нужны и группы (IsGroup eq true), и дочерние модели (ParentId),
// поэтому берём весь справочник без фильтра по IsGroup.
async function loadPartModels(token) {
  const rows = await odataAll(token, "/odata/models", {
    select: "Id,Name,ParentId,IsGroup",
    orderby: "Name asc"
  });
  return normalizeOptionList(rows);
}

// Работы/услуги: источник модалки «Добавить работу». Возвращает плоский
// JSON-массив (не OData value[]), поэтому используем низкоуровневый odata().
async function loadPartWorks(token) {
  const data = await odata(token, "/api/services/search?limit=1000&reCommerce=false&packages=false");
  const rows = Array.isArray(data) ? data : data && Array.isArray(data.value) ? data.value : [];
  return normalizeOptionList(rows);
}

/**
 * Справочники для формы «Добавление запчасти» CrmFix:
 * группы (FolderId), типы (TypeId), модели, работы и сохранённые правила.
 * Значение folderId = "" означает группу «Склад» (FolderId: null).
 * Модели и работы — необязательные справочники: при отсутствии токена или
 * любой ошибке они просто пусты и не ломают folders/types.
 */
async function getPartOptions(token, serviceCenterId) {
  const scId = await findServiceCenter(token, serviceCenterId);
  const optional = (loader) => (token ? loader().catch(() => []) : Promise.resolve([]));

  const [folders, types, models, works] = await Promise.all([
    odataAll(token, "/odata/PartFolders", {
      select: "Id,Name,ParentId",
      filter: `Deleted eq false${scId ? ` and ServiceCenterId eq ${scId}` : ""}`,
      orderby: "Name asc"
    }),
    odataAll(token, "/odata/WarehousePartTypes", { select: "Id,Name" }),
    optional(() => loadPartModels(token)),
    optional(() => loadPartWorks(token))
  ]);

  const folderList = [
    { id: "", name: "Склад (без группы)" },
    ...folders
      .filter((f) => f && f.Id && f.Name)
      .map((f) => ({ id: f.Id, name: f.Name }))
  ];

  const typeList = types
    .filter((t) => t && t.Id)
    .map((t) => ({ id: String(t.Id), name: String(t.Name || t.Id) }))
    .sort((a, b) => (a.id === "Запчасть" ? -1 : b.id === "Запчасть" ? 1 : a.name.localeCompare(b.name, "ru")));

  return { folders: folderList, types: typeList, models, works, serviceCenterId: scId };
}

async function createPart(token, name, serviceCenterId, mapping) {
  if (!mapping || !mapping.typeId) {
    throw new Error(`Для незнакомой номенклатуры «${name}» не заданы группа и тип — откройте попап CF-Tools и заполните таблицу.`);
  }
  const body = {
    Name: mapping.name || name,
    TypeId: mapping.typeId,
    // «Склад» в CrmFix — это отсутствие группы, а не пустая строка.
    FolderId: mapping.folderId || null,
    ServiceCenterId: serviceCenterId,
    Barcode: "",
    Code: "",
    // Модель выбирается пользователем в правиле; старые правила дают "".
    Model: mapping.deviceModel || "",
    PurchasePrice: 0,
    SellingPrice: 0,
    FastInvoice: false,
    Deleted: false
  };
  // Выбранные работы (mapping.works) сохраняются только в правиле. Надёжного
  // контракта для записи PartServices при создании номенклатуры нет: разведка
  // подтвердила лишь чтение PartServices/Service(Name) через expand. Не гадаем
  // форму вложенного POST и не создаём неверные связи — ждём точный контракт.
  const created = await odata(token, "/odata/warehouseParts", { method: "POST", body });
  if (!created || !created.Id) throw new Error(`CrmFix не вернул Id новой номенклатуры «${name}»`);
  return created;
}


// ---------- сверка ----------

function filterByDays(orders, daysBack) {
  if (!daysBack || daysBack <= 0) return orders;
  const fromMs = Date.now() - daysBack * DAY_MS;
  return orders.filter((o) => {
    const t = parseDmyToUtc(o.date);
    return Number.isNaN(t) || t >= fromMs;
  });
}

function dateRangeOf(orders, settings) {
  const times = orders.map((o) => parseDmyToUtc(o.date)).filter((t) => !Number.isNaN(t));
  if (!times.length) throw new Error("В заказах поставщика нет корректных дат.");
  // Окно выборки должно покрывать окно сопоставления, иначе закупка,
  // созданная за N дней до заказа, просто не попадёт в запрос.
  const before = (Number(settings.windowBeforeDays) || 0) + 1;
  const after = (Number(settings.windowAfterDays) || 0) + 1;
  return {
    fromMs: Math.min(...times) - before * DAY_MS,
    toMs: Math.max(...times) + after * DAY_MS
  };
}

async function checkOneSupplier(supplier, { token, serviceCenterId }, settings) {
  const { orders: raw, skipped } = await collectSupplierOrders(supplier, settings.daysBack);
  const orders = filterByDays(raw, settings.daysBack).filter((o) => o.items && o.items.length);

  if (!orders.length) {
    return {
      key: supplier.key,
      label: supplier.label,
      origin: supplier.origin,
      ok: true,
      empty: true,
      skipped,
      orders: 0,
      invoices: 0,
      summary: { done: 0, partial: 0, missing: 0, blocked: 0 },
      rows: [],
      updates: 0,
      creates: 0
    };
  }

  const [crmSupplier, scId] = await Promise.all([
    findSupplier(token, supplier.crmfixName),
    findServiceCenter(token, serviceCenterId)
  ]);

  const range = dateRangeOf(orders, settings);
  const rawInvoices = await getInvoicesRaw(token, {
    supplierId: crmSupplier.Id,
    serviceCenterId: scId,
    fromMs: range.fromMs,
    toMs: range.toMs
  });
  const invoices = normalizeInvoices(rawInvoices, crmSupplier.Id);

  const plan = reconcile(orders, invoices, {
    windowBeforeDays: settings.windowBeforeDays,
    windowAfterDays: settings.windowAfterDays,
    useSumMatch: settings.useSumMatch,
    sumTolerancePercent: settings.sumTolerancePercent
  });

  // Незнакомая номенклатура: её ещё нет в CrmFix. Показываем в попапе,
  // чтобы пользователь выбрал группу и тип до создания. Ошибка чтения
  // справочника не должна ломать саму сверку.
  let unknownParts = [];
  if (plan.partNames.length) {
    try {
      const { unresolved } = await resolveParts(token, plan.partNames, scId);
      unknownParts = unresolved.map((name) => {
        const mapping = mappingFor(settings, name);
        return {
          name,
          key: normName(name),
          mapped: Boolean(mapping),
          mapping: mapping || null
        };
      });
    } catch (err) {
      unknownParts = [];
    }
  }

  const summary = { done: 0, partial: 0, missing: 0, blocked: 0 };
  for (const row of plan.rows) {
    summary[row.status] = (summary[row.status] || 0) + 1;
    if (row.blocked) summary.blocked += 1;
  }

  return {
    key: supplier.key,
    label: supplier.label,
    origin: supplier.origin,
    ok: true,
    empty: false,
    supplierId: crmSupplier.Id,
    serviceCenterId: scId,
    skipped,
    orders: orders.length,
    invoices: invoices.length,
    summary,
    sumMatched: plan.rows.filter((r) => r.matchedBy === "sum").length,
    unknownParts,
    rows: plan.rows,
    updates: plan.updates.length,
    creates: plan.creates.length
  };
}

// ---------- незнакомые номенклатуры: сигнал открытым вкладкам CrmFix ----------

let lastUnknownPopupSignature = null;

/** Имена позиций, для которых ещё не заданы группа и тип. */
function unmappedUnknownNames(results) {
  const names = new Set();
  for (const r of results || []) {
    for (const p of (r && r.unknownParts) || []) {
      if (p && !p.mapped && p.name) names.add(p.name);
    }
  }
  return [...names].sort();
}

/**
 * Попросить открытые вкладки CrmFix показать окно незнакомых номенклатур,
 * если появились новые позиции без правил. Один и тот же набор не всплывает
 * повторно. Отдельного окна расширения больше нет — UI живёт в самой CRM
 * (content/reconcile-ui.js), поэтому просто шлём сообщение.
 */
async function maybeOpenUnknownPopup(names) {
  const list = (names || []).slice().sort();
  const signature = list.join("|");
  if (list.length && signature !== lastUnknownPopupSignature) {
    lastUnknownPopupSignature = signature;
    // Не ждём ответ — иначе ответ задерживается из-за UI.
    notifyCrmfix({ type: "CFMOD_OPEN_UNKNOWN" }).catch(() => {});
  } else if (!list.length) {
    lastUnknownPopupSignature = null;
  }
}

/**
 * Проверить только что оформленные позиции корзины на наличие в CrmFix.
 * Раньше окно классификации открывалось только после ручной «Сверки», поэтому
 * сразу после заказа пользователь его не видел. Теперь источник истины —
 * сама корзина: она точно содержит ту позицию, которую только что заказали.
 */
async function detectUnknownFromCart(items, supplierLabel) {
  try {
    const names = [...new Set((items || [])
      .map((it) => String((it && it.name) || "").trim())
      .filter(Boolean))];
    if (!names.length) return { unmapped: [], parts: [] };

    const { token, serviceCenterId } = await getContext();
    const { unresolved } = await resolveParts(token, names, serviceCenterId);
    const settings = await getSettings();

    const stored = await chrome.storage.local.get({ [PENDING_UNKNOWN_KEY]: [] });
    const map = new Map();
    for (const p of stored[PENDING_UNKNOWN_KEY] || []) {
      if (p && p.key) map.set(p.key, p);
    }
    for (const name of unresolved) {
      const mapping = mappingFor(settings, name);
      const key = normName(name);
      const prev = map.get(key);
      const part = {
        name,
        key,
        mapped: Boolean(mapping),
        mapping: mapping || null,
        supplier: supplierLabel || (prev && prev.supplier) || ""
      };
      map.set(key, part);
    }
    const parts = [...map.values()];
    await chrome.storage.local.set({ [PENDING_UNKNOWN_KEY]: parts });

    return { unmapped: parts.filter((p) => !p.mapped).map((p) => p.name), parts };
  } catch (err) {
    // Проверка не должна ломать уже оформленный заказ.
    return { unmapped: [], parts: [], error: String(err && err.message ? err.message : err) };
  }
}

async function runCheck({ daysBack, notify = false } = {}) {
  await ensureCrmfixSession();
  const baseSettings = await getSettings();
  const settings = {
    ...baseSettings,
    ...(daysBack ? { daysBack } : {}),
    // Автономный режим готовит приход сразу; режим «курьер» только создаёт
    // задания, а склад меняет приём/курьер. Явная настройка, не молчаливый default.
    autoApply: baseSettings.checkMode === "autonomous" && baseSettings.disableAutoApply !== true
  };
  // Статус поставщиков обновляем только внутри активной сессии CrmFix:
  // до входа не опрашиваем ни парсеры, ни OData.
  const authList = await checkAuth();
  const authMap = authByKey(authList);
  const context = await getContext();

  const results = [];
  for (const supplier of await activeSuppliers(settings)) {
    const auth = authMap.get(supplier.key);
    if (auth && !auth.authorized) {
      results.push({
        key: supplier.key,
        label: supplier.label,
        origin: supplier.origin,
        ok: false,
        error: auth.error || "поставщик не авторизован",
        auth,
        summary: { done: 0, partial: 0, missing: 0, blocked: 0 },
        rows: [],
        orders: 0,
        invoices: 0,
        updates: 0,
        creates: 0
      });
      continue;
    }
    try {
      results.push(await checkOneSupplier(supplier, context, settings));
    } catch (err) {
      results.push({
        key: supplier.key,
        label: supplier.label,
        origin: supplier.origin,
        ok: false,
        error: safeError(err, supplier),
        summary: { done: 0, partial: 0, missing: 0, blocked: 0 },
        rows: [],
        orders: 0,
        invoices: 0,
        updates: 0,
        creates: 0
      });
    }
  }

  const issues = results.reduce((s, r) => s + (r.updates || 0) + (r.creates || 0), 0);
  const state = {
    at: new Date().toISOString(),
    daysBack: settings.daysBack,
    issues,
    results,
    auth: authList.map((a) => ({
      key: a.key,
      label: a.label,
      origin: a.origin,
      authorized: a.authorized,
      error: a.error
    }))
  };
  await chrome.storage.local.set({ lastCheck: state });

  // Нашли позицию без правил — сразу открываем отдельное окно, где задаём
  // группу и тип вручную. Для того же набора позиций окно не открываем
  // повторно, иначе оно будет всплывать каждые 10 минут.
  await maybeOpenUnknownPopup(unmappedUnknownNames(results));

  if (notify) await notifyIfNeeded(state);
  return { ok: true, ...state };
}

async function applyOneSupplier(supplier, { token, serviceCenterId }, settings) {
  await ensureCrmfixSession();
  const { orders: raw, skipped } = await collectSupplierOrders(supplier, settings.daysBack);
  const orders = filterByDays(raw, settings.daysBack).filter((o) => o.items && o.items.length);
  const opLog = [];
  for (const s of skipped) {
    opLog.push(`${supplier.label}: заказ №${s.num} пропущен — ${s.status || "отменён"}.`);
  }
  if (!orders.length) return { key: supplier.key, log: opLog, created: 0, updated: 0, createdParts: [] };

  const [crmSupplier, scId] = await Promise.all([
    findSupplier(token, supplier.crmfixName),
    findServiceCenter(token, serviceCenterId)
  ]);

  const range = dateRangeOf(orders, settings);
  const rawInvoices = await getInvoicesRaw(token, {
    supplierId: crmSupplier.Id,
    serviceCenterId: scId,
    fromMs: range.fromMs,
    toMs: range.toMs
  });
  const invoices = normalizeInvoices(rawInvoices, crmSupplier.Id);

  const plan = reconcile(orders, invoices, {
    windowBeforeDays: settings.windowBeforeDays,
    windowAfterDays: settings.windowAfterDays,
    useSumMatch: settings.useSumMatch,
    sumTolerancePercent: settings.sumTolerancePercent
  });

  let created = 0;
  let updated = 0;

  for (const row of plan.rows) {
    if (row.blocked) {
      opLog.push(`${supplier.label}: заказ №${row.num} — закупка защищена от изменений в CrmFix, пропущено.`);
    }
  }

  const { map: partsByName, unresolved } = await resolveParts(token, plan.partNames, scId);
  const createdParts = [];
  const unmapped = [];
  for (const name of unresolved) {
    // Незнакомую номенклатуру создаём только по правилу, сохранённому
    // пользователем. Иначе можно оприходовать деталь в случайную группу.
    const mapping = mappingFor(settings, name);
    if (!mapping) {
      unmapped.push(name);
      continue;
    }
    const part = await createPart(token, name, scId, mapping);
    partsByName.set(name, part);
    createdParts.push(name);
    opLog.push(
      `${supplier.label}: создана номенклатура «${mapping.name || name}»` +
        (mapping.folderName ? ` — группа «${mapping.folderName}»` : " — группа «Склад»") +
        `, тип «${mapping.typeId}»`
    );
  }
  if (unmapped.length) {
    opLog.push(
      `${supplier.label}: не созданы незнакомые позиции без настроек — ${unmapped
        .map((n) => `«${n}»`)
        .join(", ")}. Откройте CF-Tools → «Сверка», задайте группу и тип, затем повторите «Провести».`
    );
  }

  for (const update of plan.updates) {
    const entries = [];
    for (const item of update.append) {
      const part = partsByName.get(item.name);
      if (!part) continue;
      for (let i = 0; i < item.qty; i += 1) entries.push({ partId: part.Id, price: item.price });
    }
    if (!entries.length) continue;

    await appendItemsToInvoice(token, update.invoiceId, entries, scId, {
      orderNum: update.orderNum,
      supplierLabel: supplier.label
    });
    updated += 1;
    opLog.push(
      `${supplier.label}: заказ №${update.orderNum} — дописано ${entries.length} поз. в закупку от ${new Date(
        update.invoiceCreated
      ).toLocaleDateString("ru-RU")}`
    );
  }

  for (const create of plan.creates) {
    const entries = [];
    for (const item of create.items) {
      const part = partsByName.get(item.name);
      if (!part) continue;
      for (let i = 0; i < item.qty; i += 1) entries.push({ partId: part.Id, price: item.price });
    }
    if (!entries.length) continue;

    const res = await createInvoice(token, {
      supplierId: crmSupplier.Id,
      serviceCenterId: scId,
      entries,
      meta: { orderNum: create.orderNum, supplierLabel: supplier.label }
    });
    created += 1;
    opLog.push(
      `${supplier.label}: заказ №${create.orderNum} от ${create.orderDate} — создана закупка на ${entries.length} поз.${
        res.invoiceId ? ` (${String(res.invoiceId).slice(0, 8)}…)` : ""
      }`
    );
  }

  return { key: supplier.key, log: opLog, created, updated, createdParts };
}

async function runApply({ daysBack } = {}) {
  await ensureCrmfixSession();
  const settings = { ...(await getSettings()), ...(daysBack ? { daysBack } : {}) };
  const authMap = authByKey(await checkAuth());
  const context = await getContext();

  const opLog = [];
  let created = 0;
  let updated = 0;
  const createdParts = [];
  const errors = [];

  for (const supplier of await activeSuppliers(settings)) {
    const auth = authMap.get(supplier.key);
    if (auth && !auth.authorized) {
      errors.push(`${supplier.label}: нет доступа к сайту — ${auth.error || "не авторизован"}`);
      continue;
    }
    try {
      const res = await applyOneSupplier(supplier, context, settings);
      opLog.push(...res.log);
      created += res.created;
      updated += res.updated;
      createdParts.push(...res.createdParts);
    } catch (err) {
      errors.push(`${supplier.label}: ${safeError(err, supplier)}`);
    }
  }

  // Обновляем состояние после записи.
  let fresh = null;
  try {
    fresh = await runCheck({ daysBack: settings.daysBack });
  } catch (_) {
    /* не критично */
  }

  if (created || updated) {
    chrome.notifications.create(`${NOTIFY_ID}-done`, {
      type: "basic",
      iconUrl: "icons/128.png",
      title: "CrmFix: приход выполнен",
      message: [created ? `новых закупок: ${created}` : null, updated ? `дополнено: ${updated}` : null]
        .filter(Boolean)
        .join(", "),
      priority: 1
    });
  }

  return { ok: errors.length === 0, log: opLog, created, updated, createdParts, errors, state: fresh };
}

// ---------- уведомления ----------

// Раз в 10 минут напоминать об истёкшей сессии поставщика — навязчиво,
// поэтому уведомляем только когда набор проблемных поставщиков изменился.
async function notifyIfNeeded(state) {
  const failed = state.results.filter((r) => !r.ok);
  const errorKeys = failed.map((r) => r.key).sort().join(",");
  const stored = await chrome.storage.local.get({ notifyErrors: "" });

  if (state.issues > 0) {
    await notifyIssues(state);
  } else if (errorKeys && errorKeys !== stored.notifyErrors) {
    await chrome.storage.local.set({ notifyAuthUrl: (failed[0] && failed[0].origin) || "" });
    await chrome.notifications.create(`${NOTIFY_ID}-auth`, {
      type: "basic",
      iconUrl: "icons/128.png",
      title: "CrmFix: сверка не может достучаться до поставщика",
      message: failed
        .map((r) => `${r.label}: ${r.error}`)
        .join("\n")
        .slice(0, 400),
      requireInteraction: true,
      priority: 2
    });
  }

  if (errorKeys !== stored.notifyErrors) {
    await chrome.storage.local.set({ notifyErrors: errorKeys });
  }
}

async function notifyIssues(state) {
  const parts = state.results
    .filter((r) => r.ok && (r.updates || r.creates))
    .map((r) => `${r.label}: ${(r.updates || 0) + (r.creates || 0)}`);
  const errors = state.results.filter((r) => !r.ok).map((r) => r.label);
  const unknown = state.results.reduce(
    (s, r) => s + (r.unknownParts || []).filter((p) => !p.mapped).length,
    0
  );

  const message = [
    parts.length ? `${parts.join(", ")} — заказов с расхождениями` : null,
    unknown ? `незнакомых позиций без настроек: ${unknown} — заполните в CF-Tools` : null,
    errors.length ? `ошибки: ${errors.join(", ")}` : null
  ]
    .filter(Boolean)
    .join("; ");

  await chrome.notifications.create(NOTIFY_ID, {
    type: "basic",
    iconUrl: "icons/128.png",
    title: "CrmFix: есть непроведённые заказы",
    message: message || `Заказов с расхождениями: ${state.issues}`,
    buttons: [{ title: "Провести" }, { title: "Открыть CrmFix" }],
    requireInteraction: true,
    priority: 2
  });
}

async function handleNotificationButton(notificationId, buttonIndex) {
  if (!notificationId.startsWith(NOTIFY_ID)) return;
  chrome.notifications.clear(notificationId);

  if (buttonIndex === 0) {
    try {
      await runApply({});
    } catch (err) {
      chrome.notifications.create(`${NOTIFY_ID}-error`, {
        type: "basic",
        iconUrl: "icons/128.png",
        title: "CrmFix: не удалось провести",
        message: String(err && err.message ? err.message : err).slice(0, 200)
      });
    }
    return;
  }

  await focusCrmfix();
}

async function handleNotificationClick(notificationId) {
  if (!notificationId.startsWith(NOTIFY_ID)) return;
  chrome.notifications.clear(notificationId);

  if (notificationId === `${NOTIFY_ID}-auth`) {
    const stored = await chrome.storage.local.get({ notifyAuthUrl: "" });
    if (stored.notifyAuthUrl) {
      await chrome.tabs.create({ url: stored.notifyAuthUrl });
      return;
    }
  }

  await focusCrmfix();
}

async function focusCrmfix() {
  const tab = await findCrmfixTab();
  if (tab) {
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    return;
  }
  await chrome.tabs.create({ url: "https://crmfix.ru/my-warehouse/invoices" });
}


export {
  NOTIFY_ID,
  PENDING_UNKNOWN_KEY,
  getPartOptions,
  createPart,
  resolveParts,
  runCheck,
  runApply,
  detectUnknownFromCart,
  maybeOpenUnknownPopup,
  notifyIfNeeded,
  focusCrmfix,
  handleNotificationButton,
  handleNotificationClick
};
