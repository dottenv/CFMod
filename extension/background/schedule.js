// График работы: табель смен с CFMod-сервера.
//
// Редактирует график администратор в веб-клиенте (PUT /api/schedule), а
// расширение только показывает его полноэкранной панелью рядом с «Маркетом».
// Здесь нет токена CrmFix: хватает Bearer-токена локального API, как у курьера.

import { remoteApiRequest } from "./remote.js";
import { getContext } from "./session.js";

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * Табель за месяц + справочник СЦ/сотрудников для строк таблицы.
 * Показываем всех сотрудников всех сервисов (чтобы график не "терял" людей).
 * serviceCenterId можно передать явно для фильтра, но по умолчанию не фильтруем.
 */
export async function readScheduleMonth({ month, serviceCenterId = "" } = {}) {
  const value = String(month || "");
  if (!MONTH_RE.test(value)) throw new Error("Некорректный месяц графика");
  const center = String(serviceCenterId || "");
  const query = new URLSearchParams({ month: value });
  if (center) query.set("serviceCenterId", center);

  const [schedule, directory] = await Promise.all([
    remoteApiRequest(`/api/schedule?${query.toString()}`, { method: "GET" }),
    remoteApiRequest("/api/courier/directory", { method: "GET" })
  ]);

  // Подсказка: какой СЦ сейчас открыт в CRM (для подписи), без фильтрации данных.
  let currentCenterId = center;
  if (!currentCenterId) {
    try {
      currentCenterId = String((await getContext()).serviceCenterId || "");
    } catch (_) {
      currentCenterId = "";
    }
  }

  return {
    ok: true,
    month: value,
    serviceCenterId: center,
    currentServiceCenterId: currentCenterId,
    shifts: Array.isArray(schedule.shifts) ? schedule.shifts : [],
    updatedAt: typeof schedule.updatedAt === "string" ? schedule.updatedAt : null,
    serviceCenters: Array.isArray(directory.serviceCenters) ? directory.serviceCenters : [],
    employees: Array.isArray(directory.employees) ? directory.employees : []
  };
}
