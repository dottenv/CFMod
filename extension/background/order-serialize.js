// Сериализация закупки CrmFix (warehouseInvoices).
//
// Правила повторяют то, что делает сам CrmFix: служебные поля и навигационные
// свойства не отправляются, новые позиции получают следующий Index, а текст
// комментария помечается автоимпортом. Модуль не знает о chrome.* и UI.

import { odata, odataQuery } from "./crmfix-api.js";
import { buildAutoComment, invoiceComment } from "../shared/invoice-comment.js";

export function serializeInvoice(invoice) {
  const copy = JSON.parse(JSON.stringify(invoice));
  delete copy["@odata.context"];
  delete copy.ServiceCenter;
  delete copy.Supplier;
  if (Array.isArray(copy.PartItems)) {
    copy.PartItems.forEach((item) => {
      if (!item.Id) delete item.Id;
      delete item.InvoiceId;
      delete item.Part;
      delete item.PartTransfers;
      delete item.PartWriteOff;
      delete item.ServiceAndPart;
      delete item.ServiceCenter;
      if (Array.isArray(item.Barcodes)) {
        item.Barcodes.forEach((barcode) => {
          delete barcode.Barcode;
          delete barcode.PartItem;
          delete barcode.PartItemId;
        });
      }
    });
  }
  return copy;
}

export function makePartItems(entries, { serviceCenterId, startIndex = 0 }) {
  return entries.map((entry, i) => ({
    PartId: entry.partId,
    PurchasePrice: Number(entry.price) || 0,
    Index: startIndex + i,
    ServiceCenterId: serviceCenterId,
    IsDefective: false,
    IsReserved: false,
    IsNegative: false,
    DefectComment: ""
  }));
}

export async function appendItemsToInvoice(token, invoiceId, entries, serviceCenterId, meta = {}) {
  const invoice = await odata(token, `/odata/warehouseInvoices/${invoiceId}${odataQuery({ expand: "PartItems" })}`);
  const existing = Array.isArray(invoice.PartItems) ? invoice.PartItems : [];
  const nextIndex = existing.reduce((max, p) => Math.max(max, Number(p.Index) || 0), -1) + 1;

  const body = serializeInvoice(invoice);
  body.PartItems = [
    ...(body.PartItems || []),
    ...makePartItems(entries, { serviceCenterId, startIndex: nextIndex })
  ];
  // Автодописывание позиций тоже обязательно помечаем как автоимпорт.
  // Существующий пользовательский текст сохраняется, метка не дублируется.
  body.Comment = invoiceComment(invoice.Comment, { ...meta, action: "append" });
  await odata(token, `/odata/warehouseInvoices/${invoiceId}`, { method: "PUT", body });
  return { invoiceId, added: entries.length };
}

export async function createInvoice(token, { supplierId, serviceCenterId, entries, meta = {} }) {
  const body = {
    SupplierId: supplierId,
    ServiceCenterId: serviceCenterId,
    Comment: buildAutoComment({ ...meta, action: "create" }),
    PartItems: makePartItems(entries, { serviceCenterId })
  };
  const created = await odata(token, "/odata/warehouseInvoices", { method: "POST", body });
  return { invoiceId: created && created.Id, added: entries.length };
}
