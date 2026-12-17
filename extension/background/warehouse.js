// Поиск по собственному складу CrmFix для «Маркета».
//
// Склад участвует в выдаче как внутренний поставщик «Основной склад»:
// показываем только позиции, которые реально лежат в текущем СЦ, первыми.
// Ищем по WarehousePartItems (остатки), а не по WarehouseParts (справочник
// номенклатуры): справочник содержит детали всех филиалов, и остаток в
// текущем СЦ мог быть нулевым. Никаких chrome.* и DOM: модуль получает
// токен и СЦ аргументами.

import { odata, odataQuery, odataString } from "./crmfix-api.js";

export const MAIN_WAREHOUSE_PARSER = "main-warehouse";
export const MAIN_WAREHOUSE_LABEL = "Основной склад";
const DEFAULT_LIMIT = 8;
const PAGE_SIZE = 100;
const MAX_ROWS = 500;

function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function text(value) {
  return String(value === null || value === undefined ? "" : value).trim();
}

/**
 * Предложения основного склада по запросу.
 * Один запрос по остаткам: дубли позиции складываются в stock.
 * @returns {{ offers: object[], matched: number, error: string }}
 */
export async function searchMainWarehouse({
  token,
  serviceCenterId,
  query,
  limit = DEFAULT_LIMIT,
  odataImpl = odata
} = {}) {
  const q = text(query);
  if (!token || !serviceCenterId || q.length < 3) {
    return { offers: [], matched: 0, error: "" };
  }

  // Только то, что лежит в этом СЦ, не в резерве и не в браке.
  const filter = [
    `ServiceCenterId eq ${serviceCenterId}`,
    "IsReserved eq false",
    "IsDefective eq false",
    `contains(Part/Name,${odataString(q)})`
  ].join(" and ");

  const rows = [];
  for (let skip = 0; skip < MAX_ROWS; skip += PAGE_SIZE) {
    const data = await odataImpl(
      token,
      `/odata/WarehousePartItems${odataQuery({
        select: "Id,PartId",
        filter,
        expand: "Part($select=Id,Name,Code,Barcode,SellingPrice,PurchasePrice)",
        top: PAGE_SIZE,
        skip
      })}`
    );
    const page = Array.isArray(data && data.value) ? data.value : [];
    rows.push(...page);
    if (page.length < PAGE_SIZE) break;
  }

  // Одна позиция номенклатуры = одно предложение, число экземпляров = stock.
  const grouped = new Map();
  for (const row of rows) {
    const part = row && row.Part && typeof row.Part === "object" ? row.Part : {};
    const id = text(row && row.PartId) || text(part.Id);
    if (!id) continue;
    const entry = grouped.get(id) || { part, stock: 0 };
    entry.stock += 1;
    grouped.set(id, entry);
  }

  const offers = [...grouped.entries()]
    .slice(0, Math.max(1, Number(limit) || DEFAULT_LIMIT))
    .map(([id, { part, stock }]) => ({
      id: `warehouse:${id}`,
      productId: id,
      name: text(part.Name),
      article: text(part.Code) || text(part.Barcode),
      // Цена продажи склада; если не заполнена, показываем закупочную.
      price: number(part.SellingPrice) || number(part.PurchasePrice),
      href: "https://crmfix.ru/my-warehouse",
      image: "",
      available: true,
      stock,
      maxQty: stock,
      supplier: MAIN_WAREHOUSE_PARSER,
      supplierLabel: MAIN_WAREHOUSE_LABEL,
      origin: "",
      internal: true,
      source: MAIN_WAREHOUSE_PARSER
    }))
    .filter((offer) => offer.name);

  return {
    offers,
    matched: grouped.size,
    error: grouped.size && !offers.length ? "нет в наличии" : ""
  };
}
