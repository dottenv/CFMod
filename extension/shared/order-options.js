// Настройки оформления заказа у поставщика.
// Глобальные значения по умолчанию + переопределение на уровне связки.
// Чистый модуль: проверяется отдельно от service worker.

export const FULFILLMENT = ["pickup", "delivery"];
export const PAYMENT = ["cash", "card", "invoice"];

export const DEFAULT_ORDER_DEFAULTS = {
  fulfillment: "pickup",
  payment: "cash"
};

/** Пустая строка в связке означает «наследовать глобальную настройку». */
export const INHERIT = "";

export function normalizeOrderDefaults(value) {
  const v = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  return {
    fulfillment: FULFILLMENT.includes(v.fulfillment) ? v.fulfillment : DEFAULT_ORDER_DEFAULTS.fulfillment,
    payment: PAYMENT.includes(v.payment) ? v.payment : DEFAULT_ORDER_DEFAULTS.payment
  };
}

export function normalizeLinkOrderOptions(link) {
  const l = link && typeof link === "object" && !Array.isArray(link) ? link : {};
  return {
    fulfillment: FULFILLMENT.includes(l.fulfillment) ? l.fulfillment : INHERIT,
    payment: PAYMENT.includes(l.payment) ? l.payment : INHERIT
  };
}

/** Итоговые варианты для конкретного поставщика. */
export function effectiveOrderOptions(settings, link) {
  const defaults = normalizeOrderDefaults(settings && settings.orderDefaults);
  const own = normalizeLinkOrderOptions(link);
  return {
    fulfillment: own.fulfillment || defaults.fulfillment,
    payment: own.payment || defaults.payment
  };
}

export function fulfillmentLabel(value) {
  return value === "delivery" ? "Доставка" : "Самовывоз";
}

export function paymentLabel(value) {
  return { cash: "Наличные", card: "Карта", invoice: "Безнал" }[value] || "Наличные";
}
