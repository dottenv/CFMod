// Курьер: справочник СЦ/сотрудников, задания доставки и команды прихода.
//
// Расширение — единственный, у кого есть токен CrmFix. Веб-клиент и курьер
// работают через локальный сервер (src/courier.js): они меняют только статус
// задания, а реальное оприходование в склад CrmFix выполняет этот модуль,
// когда получает команду deliver.

import { odataAll, findSupplier, findServiceCenter } from "./crmfix-api.js";
import { createInvoice } from "./order-serialize.js";
import { getContext } from "./session.js";
import { getSettings, notifyCrmfix } from "./settings.js";
import { activeSuppliers } from "./suppliers.js";
import { configuredRemoteBaseUrl, readRemoteSettings, remoteRequest } from "./remote.js";
import { recordChannelStatus } from "./channel-status.js";
import { ENDPOINTS } from "../shared/endpoints.js";
import { mappingFor } from "../shared/mappings.js";
import {
  jobsFromCheckResults,
  receiptEntries,
  courierDirectory
} from "../shared/courier.js";
import { resolveParts, createPart } from "./reconcile.js";

/** Ошибки курьера не должны валить будильники и сверку. */
function safeError(error) {
  return String(error && error.message ? error.message : error || "Ошибка курьера").slice(0, 900);
}

async function courierRequest(path, init = {}) {
  const settings = await readRemoteSettings();
  // baseUrl мог ещё не установиться: берём из конфига инсталлятора.
  // Курьеру не нужен отдельно включённый remote-канал: CFMod-сервер сам
  // отдаёт /api/courier/*, поэтому безопасный fallback — локальный API.
  const baseUrl =
    settings.baseUrl ||
    (await configuredRemoteBaseUrl()) ||
    ENDPOINTS.localApi;
  if (!baseUrl) throw new Error("Сервер синхронизации не настроен");
  try {
    const data = await remoteRequest({ baseUrl }, path, init);
    void recordChannelStatus("courier", { ok: true });
    return data;
  } catch (err) {
    void recordChannelStatus("courier", { ok: false, error: String((err && err.message) || err) });
    throw err;
  }
}

let lastCourierError = "";

export function courierLastError() {
  return lastCourierError;
}

/** Сохранить на сервере полный список СЦ и сотрудников для выпадающих списков. */
export async function syncCourierDirectory() {
  const { token } = await getContext();
  if (!token) return { ok: false, skipped: true, reason: "no-context" };
  try {
    const [centers, staff] = await Promise.all([
      odataAll(token, "/odata/servicecenters", {
        select: "Id,Name,Code",
        filter: "Deleted eq false",
        orderby: "Name asc"
      }),
      odataAll(token, "/odata/ServiceCenterStaffs", {
        select: "Id,ServiceCenterId,UserId,Position",
        expand: "Person($select=Id,Name)"
      })
    ]);
    const directory = courierDirectory({ serviceCenters: centers, staff });
    await courierRequest("/api/courier/directory", {
      method: "POST",
      body: JSON.stringify(directory)
    });
    return { ok: true, ...directory };
  } catch (error) {
    return { ok: false, error: safeError(error) };
  }
}

/**
 * Отправить задания доставки по результату сверки. Состав берётся только из
 * недостающих позиций: уже принятые в склад строки курьеру не нужны.
 */
export async function pushCourierJobs(checkState, extra = {}) {
  // Принимаем и runCheck-объект {results}, и сырой массив результатов.
  const results = Array.isArray(checkState)
    ? checkState
    : (checkState && Array.isArray(checkState.results) ? checkState.results : []);
  if (!results.length) return { ok: true, skipped: true, pushed: 0 };
  try {
    const settings = await getSettings();
    const suppliers = await activeSuppliers(settings);
    const crmfixNames = { ...(extra && extra.crmfixNames ? extra.crmfixNames : {}) };
    for (const supplier of suppliers) {
      if (supplier.parser) crmfixNames[supplier.parser] = supplier.crmfixName || crmfixNames[supplier.parser] || '';
      if (supplier.key) crmfixNames[supplier.key] = supplier.crmfixName || crmfixNames[supplier.key] || '';
    }
const jobs = jobsFromCheckResults(results, { crmfixNames });
    if (!jobs.length) return { ok: true, pushed: 0 };
    await courierRequest("/api/courier/jobs", {
      method: "POST",
      body: JSON.stringify({ jobs })
    });
    lastCourierError = "";
    return { ok: true, pushed: jobs.length };
  } catch (error) {
    lastCourierError = safeError(error);
    try { console.warn("[cfmod-courier]", lastCourierError); } catch (_) {}
    return { ok: false, error: lastCourierError };
  }
}

/**
 * Оприходовать задание: создать закупку в CrmFix с позициями задания.
 * Незнакомая номенклатура создаётся только по сохранённому правилу.
 */
export async function receiveCourierJob(command) {
  const { token, serviceCenterId } = await getContext();
  if (!token) throw new Error("Нет токена CrmFix. Откройте CrmFix и обновите страницу.");
  const supplierName = String(command && command.supplierName || "").trim();
  if (!supplierName) throw new Error("У задания не указан поставщик CrmFix.");

  const [crmSupplier, scId] = await Promise.all([
    findSupplier(token, supplierName),
    findServiceCenter(token, command.serviceCenterId || serviceCenterId)
  ]);
  const settings = await getSettings();
  const entries = receiptEntries(command.items);
  if (!entries.length) throw new Error("В задании нет позиций.");

  const names = [...new Set(entries.map((entry) => entry.name))];
  const { map, unresolved } = await resolveParts(token, names, scId);
  for (const name of unresolved) {
    const mapping = mappingFor(settings, name);
    if (!mapping) {
      throw new Error(
        `Нет правила для незнакомой номенклатуры «${name}». Задайте группу и тип в настройках «Номенклатуры».`
      );
    }
    map.set(name, await createPart(token, name, scId, mapping));
  }

  const invoiceEntries = [];
  for (const entry of entries) {
    const part = map.get(entry.name);
    if (!part) throw new Error(`Не найдена номенклатура «${entry.name}».`);
    invoiceEntries.push({ partId: part.Id, price: entry.price });
  }

  const result = await createInvoice(token, {
    supplierId: crmSupplier.Id,
    serviceCenterId: scId,
    entries: invoiceEntries,
    meta: { orderNum: command.orderNum || "", supplierLabel: "Курьер" }
  });
  return { invoiceId: result.invoiceId || "", added: invoiceEntries.length };
}

/** Забрать команды у сервера, выполнить приход и вернуть результат. */
export async function processCourierCommands() {
  let data;
  try {
    data = await courierRequest("/api/courier/commands?take=1", { method: "GET" });
  } catch (error) {
    return { ok: false, error: safeError(error), done: 0 };
  }
  const commands = Array.isArray(data && data.commands) ? data.commands : [];
  let done = 0;
  // Статус «Отгрузил» (delivered) присылает команду deliver. Запоминаем, что
  // после статуса отгрузки нужно показать стандартный popup прихода.
  const shipped = commands.filter((command) => command && command.type === "deliver").length > 0;
  for (const command of commands) {
    const id = String(command && command.id || "");
    if (!id) continue;
    try {
      const result = await receiveCourierJob(command);
      await courierRequest(`/api/courier/commands/${encodeURIComponent(id)}/result`, {
        method: "POST",
        body: JSON.stringify({ ok: true, invoiceId: result.invoiceId })
      });
      done += 1;
    } catch (error) {
      await courierRequest(`/api/courier/commands/${encodeURIComponent(id)}/result`, {
        method: "POST",
        body: JSON.stringify({ ok: false, error: safeError(error) })
      }).catch(() => {});
    }
  }
  // В режиме «С курьером» после статуса отгрузки НЕ нужно вручную жать
  // «Выполнить команды прихода»: приход уже проведён, открываем стандартный
  // popup прихода/сверки. В автономном режиме popup не нужен.
  if (shipped) {
    try {
      const settings = await getSettings();
      if (settings.checkMode === "courier") {
        await notifyCrmfix({ type: "CFMOD_RECONCILE_READY" });
      }
    } catch (_) { /* popup best-effort */ }
  }
  return { ok: true, done };
}
