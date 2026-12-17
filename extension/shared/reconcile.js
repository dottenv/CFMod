// Общая логика сверки заказов поставщика с закупками CrmFix.
// Чистые функции без DOM и chrome.* — можно тестировать отдельно.
//
// Правило: одна закупка CrmFix засчитывается ровно одному заказу поставщика
// (1 заказ = 1 закупка). Это защищает от двойного прихода, когда два заказа
// случайно «находятся» в одной и той же закупке.
//
// Сверка многопараметрическая, от строгого к мягкому:
//   1) name    — точное совпадение нормализованного названия;
//   2) code    — совпадение артикула/штрихкода, если они есть с двух сторон;
//   3) comment — номер заказа в комментарии закупки («Быстрый приход по заказу …»);
//   4) fuzzy   — сокращённое или переформулированное название:
//                вхождение слов в обе стороны или пересечение ≥60% слов;
//   5) sum     — совпадают число единиц и сумма в пределах допуска;
//   6) qty     — совпадает только число единиц (слабый сигнал, влияет на приоритет).
//
// Ни один слабый сигнал сам по себе не создаёт «лишний» приход: итоговая
// итоговая проверка — жадное сопоставление один-к-одному с приоритетом точных.

export const DAY_MS = 86400000;

/** Нормализация названия позиции для сравнения. */
export function normName(value) {
  return String(value || "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .replace(/ё/g, "е");
}

/** Слова названия длиной от 3 символов — для мягкого сравнения. */
export function words(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .split(/[^0-9a-zа-я]+/i)
    .filter((w) => w.length >= 3);
}

const STOP_WORDS = new Set(["для", "или", "из", "под", "над", "при", "etc", "orig"]);

function significantWords(value) {
  return words(value).filter((w) => !STOP_WORDS.has(w));
}

/**
 * Мягкое совпадение названий. Раньше проверялось только «все слова закупки
 * входят в заказ» — это ломалось, когда в CrmFix имя длиннее или короче.
 * Теперь учитываются обе стороны и частичное пересечение.
 */
export function fuzzyNamesMatch(invoiceName, orderName) {
  const a = significantWords(invoiceName);
  const b = significantWords(orderName);
  if (!a.length || !b.length) return false;

  const aSet = new Set(a);
  const bSet = new Set(b);
  if (a.every((w) => bSet.has(w))) return true;
  if (b.every((w) => aSet.has(w))) return true;

  const common = a.filter((w) => bSet.has(w)).length;
  const min = Math.min(aSet.size, bSet.size);
  return common >= 2 && common / min >= 0.6;
}

/** "17.11.2026" -> UTC timestamp (полночь). */
export function parseDmyToUtc(value) {
  const m = String(value || "").trim().match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (!m) return NaN;
  return Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
}

/** Код/штрихкод позиции — нормализованный, чтобы « 123-AB » == «123ab». */
function codeOf(value) {
  return normName(value).replace(/[^0-9a-zа-я]/g, "");
}

/** Приводит ответ OData к плоской структуре для сверки. */
export function normalizeInvoices(rawInvoices, supplierId) {
  return (rawInvoices || []).map((inv) => {
    const id = inv.Id ?? inv.id;
    const createdAt = inv.CreatedAt ?? inv.created;
    const items = [];

    for (const p of inv.PartItems ?? inv.items ?? []) {
      const name = p.Part?.Name ?? p.name ?? "";
      const price = Number(p.PurchasePrice ?? p.price ?? 0) || 0;
      const code = codeOf(p.Part?.Code ?? p.Code ?? p.code ?? "");
      const barcode = codeOf(p.Part?.Barcode ?? p.Barcode ?? p.barcode ?? "");
      // Некоторые закупки хранят количество в Quantity/Count — раскрываем его
      // в отдельные единицы, чтобы количество и сумма считались одинаково.
      const qty = Math.max(1, Math.floor(Number(p.Quantity ?? p.Count ?? p.qty ?? 1) || 1));
      for (let i = 0; i < qty; i++) {
        items.push({
          partItemId: p.Id ?? p.partItemId ?? null,
          partId: p.PartId ?? p.partId ?? null,
          name,
          price,
          code,
          barcode
        });
      }
    }

    return {
      id,
      createdAt,
      createdMs: createdAt ? new Date(createdAt).getTime() : NaN,
      supplierId: inv.SupplierId ?? inv.supplierId ?? supplierId,
      comment: inv.Comment ?? inv.comment ?? null,
      editDisabled: Boolean(inv.EditDisabledByUser ?? inv.editDisabled ?? false),
      items,
      sum: items.reduce((s, p) => s + p.price, 0),
      raw: inv
    };
  });
}

function countsByName(items) {
  const map = new Map();
  for (const it of items) {
    const key = normName(it.name);
    map.set(key, (map.get(key) || 0) + 1);
  }
  return map;
}

function countCodes(items) {
  const map = new Map();
  for (const it of items) {
    for (const value of [it.code, it.barcode]) {
      if (!value) continue;
      map.set(value, (map.get(value) || 0) + 1);
    }
  }
  return map;
}

/**
 * Сопоставляет позиции закупки с позициями заказа.
 * Каждая позиция закупки засчитывается не более одному экземпляру заказа.
 */
function coverByNames(orderItems, needCounts, needCodes, invoiceItems) {
  const used = new Array(invoiceItems.length).fill(false);
  const exact = new Map();
  const fuzzy = new Map();
  const code = new Map();

  // 1. Точные совпадения артикула/штрихкода — надёжнее названия.
  invoiceItems.forEach((inv, j) => {
    for (const value of [inv.code, inv.barcode]) {
      if (!value || !(needCodes.get(value) > 0)) continue;
      code.set(value, (code.get(value) || 0) + 1);
      used[j] = true;
      return;
    }
  });

  // 2. Точные совпадения названия.
  invoiceItems.forEach((inv, j) => {
    if (used[j]) return;
    const key = normName(inv.name);
    if (!needCounts.has(key)) return;
    exact.set(key, (exact.get(key) || 0) + 1);
    used[j] = true;
  });

  // 3. Сокращённые/переформулированные названия.
  invoiceItems.forEach((inv, j) => {
    if (used[j]) return;
    for (const it of orderItems) {
      const covered =
        (exact.get(it.key) || 0) + (fuzzy.get(it.key) || 0) + (code.get(it.code) || 0);
      if (covered >= it.qty) continue;
      if (fuzzyNamesMatch(inv.name, it.name)) {
        fuzzy.set(it.key, (fuzzy.get(it.key) || 0) + 1);
        used[j] = true;
        break;
      }
    }
  });

  let exactUnits = 0;
  let fuzzyUnits = 0;
  let codeUnits = 0;
  for (const it of orderItems) {
    exactUnits += Math.min(it.qty, exact.get(it.key) || 0);
    const afterExact = Math.max(0, it.qty - (exact.get(it.key) || 0));
    fuzzyUnits += Math.min(afterExact, fuzzy.get(it.key) || 0);
    const afterFuzzy = Math.max(0, afterExact - (fuzzy.get(it.key) || 0));
    codeUnits += Math.min(afterFuzzy, code.get(it.code) || 0);
  }

  return { exact, fuzzy, code, exactUnits, fuzzyUnits, codeUnits };
}

function sumsClose(a, b, tolerancePercent = 3) {
  if (!a || !b) return false;
  const tolerance = Math.max(1, Math.round((Math.max(a, b) * tolerancePercent) / 100));
  return Math.abs(a - b) <= tolerance;
}

/**
 * Номер заказа в комментарии закупки CrmFix: «Быстрый приход по заказу 2644-01708».
 *
 * Номер должен стоять отдельным токеном: иначе короткий номер «708» совпадёт
 * с «2644-01708» и засчитает чужую закупку. Слишком короткие номера (меньше
 * 4 цифр) для этого сигнала не используем вовсе — риск ложного совпадения
 * выше пользы.
 */
function invoiceMentionsOrder(inv, order) {
  const num = normName(order.num || "");
  if (num.replace(/\D/g, "").length < 4) return false;
  const text = normName(inv.comment || "");
  if (!text) return false;
  const escaped = num.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^0-9a-zа-я])${escaped}([^0-9a-zа-я]|$)`, "i").test(text);
}

/**
 * Сверяет заказы с закупками.
 *
 * orders:   [{ num, date: "17.11.2026", items: [{ name, qty, price, code? }] }]
 * invoices: результат normalizeInvoices(...)
 * opts:     { windowBeforeDays, windowAfterDays, useSumMatch, sumTolerancePercent }
 */
export function reconcile(orders, invoices, opts = {}) {
  const windowBeforeDays = opts.windowBeforeDays ?? 1;
  const windowAfterDays = opts.windowAfterDays ?? 21;
  const useSumMatch = opts.useSumMatch !== false;
  const sumTolerancePercent = opts.sumTolerancePercent ?? 3;

  // 1. Подготовка заказов и их потребностей.
  const prepared = (orders || []).map((order, index) => {
    const orderMs = parseDmyToUtc(order.date);
    const items = (order.items || []).map((it) => ({
      name: it.name,
      key: normName(it.name),
      code: codeOf(it.code || it.sku || it.article || it.barcode || ""),
      qty: Number(it.qty) || 1,
      price: Number(it.price) || 0
    }));
    return {
      index,
      order,
      orderMs,
      items,
      needCounts: countsByName(items),
      needCodes: countCodes(items),
      totalUnits: items.reduce((s, it) => s + it.qty, 0),
      totalSum: items.reduce((s, it) => s + it.qty * it.price, 0)
    };
  });

  // 2. Все пары «заказ × закупка», попадающие в окно дат.
  const candidates = [];
  for (const po of prepared) {
    if (Number.isNaN(po.orderMs)) continue;
    for (const inv of invoices || []) {
      if (Number.isNaN(inv.createdMs)) continue;
      if (inv.createdMs < po.orderMs - windowBeforeDays * DAY_MS) continue;
      if (inv.createdMs > po.orderMs + windowAfterDays * DAY_MS) continue;

      const cover = coverByNames(po.items, po.needCounts, po.needCodes, inv.items);
      const commentMatch = invoiceMentionsOrder(inv, po.order);
      const qtyMatch = inv.items.length === po.totalUnits;
      const sumMatch =
        useSumMatch && po.totalSum > 0 && qtyMatch && sumsClose(inv.sum, po.totalSum, sumTolerancePercent);

      const signals =
        cover.exactUnits + cover.codeUnits + cover.fuzzyUnits + (commentMatch ? po.totalUnits : 0) +
        (sumMatch ? po.totalUnits : 0);
      if (!signals) continue;

      // Сколько позиций заказа закрывает именно эта закупка и сколько в ней
      // «лишних» строк. Закупка, покрывающая заказ полностью и без лишнего,
      // важнее, чем случайная пара совпавших названий.
      const orderCovered = Math.min(
        po.totalUnits,
        cover.exactUnits + cover.codeUnits + cover.fuzzyUnits +
          (commentMatch ? po.totalUnits : 0) +
          (sumMatch ? po.totalUnits : 0)
      );
      const matchedInvoice = cover.exactUnits + cover.codeUnits + cover.fuzzyUnits;
      const invoiceExtra = Math.max(0, inv.items.length - matchedInvoice);

      candidates.push({
        po,
        inv,
        cover,
        commentMatch,
        sumMatch,
        qtyMatch,
        orderCovered,
        invoiceExtra,
        score:
          orderCovered * 1000000 +
          (commentMatch ? 500000 : 0) +
          (sumMatch ? 250000 : 0) +
          cover.exactUnits * 1000 +
          cover.codeUnits * 900 +
          cover.fuzzyUnits * 100 -
          invoiceExtra * 2000,
        dateGap: Math.abs(inv.createdMs - po.orderMs),
        invoiceSize: inv.items.length
      });
    }
  }

  // 3. Жадное сопоставление один-к-одному.
  candidates.sort(
    (a, b) =>
      b.score - a.score ||
      a.invoiceSize - b.invoiceSize ||
      a.dateGap - b.dateGap ||
      String(b.inv.id).localeCompare(String(a.inv.id))
  );

  const assigned = new Map();
  const usedInvoices = new Set();
  for (const c of candidates) {
    if (assigned.has(c.po.index)) continue;
    if (usedInvoices.has(c.inv.id)) continue;
    assigned.set(c.po.index, c);
    usedInvoices.add(c.inv.id);
  }

  // 4. План по каждому заказу.
  const rows = [];
  const updates = [];
  const creates = [];
  const partNames = new Set();

  for (const po of prepared) {
    const match = assigned.get(po.index) || null;

    const exactLeft = new Map(match ? match.cover.exact : []);
    const codeLeft = new Map(match ? match.cover.code : []);
    const fuzzyLeft = new Map(match ? match.cover.fuzzy : []);
    const missing = [];
    let matchedBySum = 0;
    let matchedByComment = 0;
    let matchedByCode = 0;

    for (const it of po.items) {
      let exact = exactLeft.get(it.key) || 0;
      const useExact = Math.min(exact, it.qty);
      exactLeft.set(it.key, exact - useExact);

      let code = codeLeft.get(it.code) || 0;
      const useCode = Math.min(code, it.qty - useExact);
      codeLeft.set(it.code, code - useCode);

      let fuzzy = fuzzyLeft.get(it.key) || 0;
      const useFuzzy = Math.min(fuzzy, it.qty - useExact - useCode);
      fuzzyLeft.set(it.key, fuzzy - useFuzzy);

      const left = it.qty - useExact - useCode - useFuzzy;
      if (left > 0) {
        if (match && match.commentMatch) {
          matchedByComment += left;
        } else if (match && match.sumMatch) {
          // Сумма и число позиций совпали — сотрудник ввёл название иначе,
          // но деталь приходована.
          matchedBySum += left;
        } else {
          missing.push({ name: it.name, key: it.key, qty: left, price: it.price });
        }
      }
      if (useCode) matchedByCode += useCode;
    }

    const missingCount = missing.reduce((s, m) => s + m.qty, 0);
    const coveredUnits = po.totalUnits - missingCount;

    let status = "done";
    if (coveredUnits === 0) status = "missing";
    else if (missingCount > 0) status = "partial";

    const blocked = Boolean(status === "partial" && match && match.inv.editDisabled);
    if (!blocked) for (const m of missing) partNames.add(m.name);

    let matchedBy = null;
    if (match) {
      if (matchedByComment) matchedBy = "comment";
      else if (matchedBySum > 0) matchedBy = "sum";
      else if (matchedByCode > 0) matchedBy = "code";
      else if (match.cover.fuzzyUnits > 0) matchedBy = "fuzzy";
      else matchedBy = "name";
    }

    rows.push({
      num: po.order.num,
      date: po.order.date,
      title: po.order.title || null,
      href: po.order.href || null,
      totalUnits: po.totalUnits,
      totalSum: po.totalSum,
      coveredUnits,
      missingCount,
      status,
      blocked,
      matchedBy,
      matchedBySum,
      invoiceId: match ? match.inv.id : null,
      invoiceCreated: match ? match.inv.createdAt : null,
      invoiceComment: match ? match.inv.comment : null,
      invoiceItemsCount: match ? match.inv.items.length : 0,
      // Сколько закупок попало в окно дат — подсказка при ложном срабатывании.
      candidatesInWindow: candidates.filter((c) => c.po.index === po.index).length,
      items: po.items.map((it) => ({ name: it.name, qty: it.qty, price: it.price })),
      missing
    });

    if (status === "partial" && match && !blocked) {
      updates.push({
        invoiceId: match.inv.id,
        invoiceCreated: match.inv.createdAt,
        orderNum: po.order.num,
        orderDate: po.order.date,
        append: missing
      });
    } else if (status === "missing") {
      creates.push({
        orderNum: po.order.num,
        orderDate: po.order.date,
        href: po.order.href || null,
        items: missing
      });
    }
  }

  return { rows, updates, creates, partNames: [...partNames] };
}
