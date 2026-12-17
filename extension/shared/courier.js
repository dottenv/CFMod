// Курьер: чистые преобразования между данными расширения и сервером.
// Никаких chrome.*, DOM и сети: всё это делает background/courier.js.

export const COURIER_STATUSES = [
  "new", "picked_up", "delivering", "delivered", "cancelled", "failed"
];
export const COURIER_STATUS_LABELS = Object.freeze({
  new: "Новое",
  picked_up: "Забрал",
  delivering: "Ожидает прихода",
  delivered: "Принято в склад",
  cancelled: "Отменено",
  failed: "Ошибка прихода"
});

function hashString(value) {
  let hash = 0x811c9dc5;
  const src = String(value === null || value === undefined ? "" : value);
  for (let i = 0; i < src.length; i += 1) {
    hash ^= src.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

function text(value, limit = 200) {
  return String(value === null || value === undefined ? "" : value).replace(/\s+/g, " ").trim().slice(0, limit);
}

function slug(value) {
  return text(value, 60).toLowerCase().replace(/[^a-zа-яё0-9]+/gi, "-").replace(/^-+|-+$/g, "");
}

/** Стабильный id задания: поставщик + заказ + набор позиций (количество не влияет). */
export function courierJobId({ supplierKey = "", orderNum = "", items = [] } = {}) {
  const names = (Array.isArray(items) ? items : [])
    .map((item) => slug(item && item.name))
    .filter(Boolean)
    .sort();
  return `courier-${hashString([supplierKey, orderNum, names.join("|")].join("|"))}`;
}

/** Позиции задания из недостающих строк сверки. */
export function courierItems(missing = []) {
  const seen = new Set();
  const out = [];
  for (const raw of Array.isArray(missing) ? missing : []) {
    const name = text(raw && raw.name, 500);
    if (!name) continue;
    const qty = Math.max(1, Math.floor(Number(raw && raw.qty) || 1));
    const id = `item-${slug(name).slice(0, 40)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name, qty, price: Math.max(0, Number(raw && raw.price) || 0) });
  }
  return out;
}

/**
 * Задания доставки из результата сверки: всё, чего не хватает в закупках.
 * @param {object[]} results результаты runCheck
 * @param {{crmfixNames?: Record<string,string>, at?: string}} options
 */
export function jobsFromCheckResults(results, options = {}) {
  const crmfixNames = options.crmfixNames && typeof options.crmfixNames === "object"
    ? options.crmfixNames
    : {};
  const at = text(options.at, 40) || new Date().toISOString();
  const jobs = [];
  const seen = new Set();
  for (const result of Array.isArray(results) ? results : []) {
    if (!result || result.ok !== true) continue;
    for (const row of Array.isArray(result.rows) ? result.rows : []) {
      if (!row || row.blocked) continue;
      const items = courierItems(row.missing);
      if (!items.length) continue;
      const supplierKey = text(result.key, 80);
      const orderNum = text(row.num, 64);
      const id = courierJobId({ supplierKey, orderNum, items });
      if (seen.has(id)) continue;
      seen.add(id);
      jobs.push({
        id,
        orderNum,
        orderDate: text(row.date, 40),
        supplierKey,
        supplierLabel: text(result.label, 200),
        supplierName:
          text(result.supplierName, 200) ||
          text(crmfixNames[supplierKey] || crmfixNames[result.label], 200),
        serviceCenterId: text(result.serviceCenterId, 100),
        serviceCenterName: "",
        items,
        sourceUpdatedAt: at
      });
    }
  }
  return jobs;
}

/** «Брак»-центры не нужны ни в табеле, ни в выпадающих списках. */
const HIDDEN_CENTER_RE = /брак/i;

/** Справочник для веб-клиента: только id, имена и привязка к СЦ. */
export function courierDirectory({ serviceCenters = [], staff = [] } = {}) {
  const centers = [];
  const hidden = new Set();
  const seenCenters = new Set();
  for (const raw of Array.isArray(serviceCenters) ? serviceCenters : []) {
    const id = text(raw && raw.Id, 100);
    if (!id || seenCenters.has(id)) continue;
    seenCenters.add(id);
    const name = text(raw && raw.Name, 200);
    // Сервер тоже фильтрует, но локальный ответ синка не должен показывать брак.
    if (HIDDEN_CENTER_RE.test(name)) {
      hidden.add(id);
      continue;
    }
    centers.push({ id, name, code: text(raw && (raw.Code ?? raw.Code1), 40) });
  }
  const employees = [];
  const seenPeople = new Set();
  for (const raw of Array.isArray(staff) ? staff : []) {
    const id = text(raw && (raw.UserId || raw.Id), 100);
    const serviceCenterId = text(raw && raw.ServiceCenterId, 100);
    if (!id || !serviceCenterId) continue;
    if (hidden.has(serviceCenterId)) continue;
    const key = `${id}|${serviceCenterId}`;
    if (seenPeople.has(key)) continue;
    seenPeople.add(key);
    employees.push({
      id,
      name: text(raw && (raw.Person?.Name || raw.PersonName), 200) || "Сотрудник",
      serviceCenterId,
      position: text(raw && raw.Position, 100)
    });
  }
  return { serviceCenters: centers, employees };
}

/** Позиция задания → запись для оприходования в CrmFix. */
export function receiptEntries(commandItems = []) {
  const entries = [];
  for (const item of Array.isArray(commandItems) ? commandItems : []) {
    const qty = Math.max(1, Math.floor(Number(item && item.qty) || 1));
    const price = Math.max(0, Number(item && item.price) || 0);
    for (let i = 0; i < qty; i += 1) entries.push({ name: text(item && item.name, 500), price });
  }
  return entries.filter((entry) => entry.name);
}
