
import { normalizeLinkOrderOptions } from "../shared/order-options.js";
import { supplierParsers } from "../modules/suppliers/index.js";

export function defaultSupplierLinks() {
  // Только зарегистрированные поставщики: они участвуют в сверке,
  // удержании сессий и корзине.
  return supplierParsers().map((s) => ({
    id: "",
    name: s.crmfixName,
    parser: s.key,
    origin: s.origin,
    enabled: true,
    // Пустые значения = использовать settings.orderDefaults.
    fulfillment: "",
    payment: "",
    // Склад по умолчанию для этого поставщика (склад выдачи/получения).
    warehouseId: "",
    warehouseName: ""
  }));
}

/**
 * Добавляем связки для новых парсеров, появившихся после обновления расширения.
 * Новые парсеры появляются в списке сами, без сброса пользовательских настроек.
 * Логин/пароль/autoLogin больше не используются и вычищаются из хранилища.
 */
export function normalizeSupplierLinks(links) {
  const base = Array.isArray(links)
    ? links.map((l) => {
        const clean = {
          fulfillment: "",
          payment: "",
          warehouseId: "",
          warehouseName: "",
          ...normalizeLinkOrderOptions(l),
          ...(l || {})
        };
        delete clean.login;
        delete clean.password;
        delete clean.autoLogin;
        return clean;
      })
    : defaultSupplierLinks();
  for (const def of defaultSupplierLinks()) {
    if (!base.some((l) => l && l.parser === def.parser)) base.push(def);
  }
  return base;
}
