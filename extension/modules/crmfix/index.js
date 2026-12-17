// Системный парсер CrmFix.
//
// CrmFix — не поставщик, а система учёта: у него нет корзины и каталога
// поставщика. Модуль отделяет разбор домена CrmFix (заказы, накладные,
// комментарии, сверка) от парсеров поставщиков и от ядра.
//
// Модуль чистый: ни chrome.*, ни сети, ни DOM. Всё, что нужно, приходит
// аргументом, поэтому его можно проверять обычными unit-тестами.

import { defineModule } from "../../core/contract.js";
import {
  DAY_MS,
  normName,
  normalizeInvoices,
  parseDmyToUtc,
  reconcile
} from "../../shared/reconcile.js";
import { buildAutoComment, invoiceComment } from "../../shared/invoice-comment.js";

export const SYSTEM_PARSER_KEY = "crmfix";
export const SYSTEM_PARSER_ORIGIN = "https://crmfix.ru";

/** Проверка контекста, который content-скрипт отдаёт background. */
export function normalizeCrmfixContext(input = {}) {
  const source = input && typeof input === "object" ? input : {};
  const token = typeof source.token === "string" ? source.token.trim() : "";
  const serviceCenterId =
    typeof source.serviceCenterId === "string" ? source.serviceCenterId.trim() : "";
  return Object.freeze({
    token,
    serviceCenterId,
    authorized: token !== "",
    serviceCenterIdPresent: serviceCenterId !== ""
  });
}

/** Описание системного парсера. Формат совпадает с шапкой парсеров поставщиков. */
export const SYSTEM_PARSER = Object.freeze({
  key: SYSTEM_PARSER_KEY,
  role: "system",
  label: "CrmFix",
  crmfixName: "CrmFix",
  origin: SYSTEM_PARSER_ORIGIN,
  capabilities: Object.freeze({
    orders: true,
    invoices: true,
    comments: true,
    reconcile: true,
    cart: false,
    offers: false,
    warehouses: false
  })
});

const CRM_FIX_PARSER = Object.freeze({
  ...SYSTEM_PARSER,
  normalizeContext: normalizeCrmfixContext,
  parseDate: parseDmyToUtc,
  matchName: normName,
  parseInvoices: normalizeInvoices,
  buildComment: buildAutoComment,
  appendComment: invoiceComment,
  reconcile,
  dayMs: DAY_MS
});

export default defineModule({
  id: SYSTEM_PARSER_KEY,
  version: "2.0.1",
  label: "Системный парсер CrmFix",
  dependsOn: ["core"],
  async setup(ctx) {
    const core = ctx.require("core");
    ctx.storage.memory.set("parser", SYSTEM_PARSER);
    return {
      parser: CRM_FIX_PARSER,
      coreVersion: core.version,
      normalizeContext: normalizeCrmfixContext,
      parseDate: parseDmyToUtc,
      matchName: normName,
      parseInvoices: normalizeInvoices,
      buildComment: buildAutoComment,
      appendComment: invoiceComment,
      reconcile
    };
  }
});
