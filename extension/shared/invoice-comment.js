// Комментарии к закупкам CrmFix, созданным автоматически.
// Чистые функции без DOM, chrome API и сети — используются background.js
// и покрываются юнит-тестами отдельно от OData-логики.
//
// Маркер служит двум целям:
//   1) человек видит в закупке, что приход сделан автоимпортом CFMod;
//   2) номер заказа отдельным токеном попадает в Comment — существующая
//      сверка уже умеет сопоставлять закупку с заказом по этому полю.

export const AUTO_MARKER = "[CFMod:автоимпорт]";

function clean(value) {
  return String(value == null ? "" : value).trim();
}

/** Уже помечена ли закупка как автоимпорт (в том числе пользователем). */
export function hasAutoMarker(comment) {
  return clean(comment).includes(AUTO_MARKER);
}

function stamp(at) {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return (
    pad(date.getDate()) + "." + pad(date.getMonth() + 1) + "." + date.getFullYear() +
    " " + pad(date.getHours()) + ":" + pad(date.getMinutes())
  );
}

/**
 * Строка-метка для новой закупки или для дописывания позиций.
 * Номер заказа намеренно отделён от RFC-подобного маркера, чтобы сверка
 * по комментарию находила его как отдельный токен.
 */
export function buildAutoComment(options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const action = opts.action === "append" ? "append" : "create";
  const verb = action === "append" ? "Добавлены позиции" : "Создана закупка";
  const order = clean(opts.orderNum) ? ` по заказу №${clean(opts.orderNum)}` : "";
  const supplier = clean(opts.supplierLabel) ? ` (${clean(opts.supplierLabel)})` : "";
  const when = stamp(opts.at) || stamp(Date.now());
  const time = when ? `, ${when}` : "";
  return `${AUTO_MARKER} ${verb}${order}${supplier}${time}. Автоимпорт CFMod — не редактируйте вручную без проверки.`;
}

/**
 * Итоговый Comment для PUT существующей закупки.
 * Если метка уже есть — комментарий не трогаем вообще, чтобы не затирать
 * возможные ручные правки пользователя. Иначе сохраняем его текст и добавляем
 * метку новой строкой.
 */
export function invoiceComment(existing, options = {}) {
  const base = clean(existing);
  if (hasAutoMarker(base)) return base;
  const line = buildAutoComment(options);
  return base ? `${base}\n${line}` : line;
}
