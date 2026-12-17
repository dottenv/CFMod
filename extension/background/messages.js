// Роутер сообщений service worker: единая точка входа для content-скриптов
// и панели. Домены вызываются через импорты, подписки chrome.* живут в index.js.

import { ENDPOINTS } from "../shared/endpoints.js";
import { LOCAL_CONFIG_PATH } from "../shared/local-config.js";
import { WEB_LOGIN_START_ERROR, requestWebLogin, requestWebLoginStatus } from "../shared/web-login.js";
import {
  TRANSFER_ARRIVED_TO_SC_ID,
  TRANSFER_TO_SC_ID,
  statusIdOf
} from "../shared/order-automation.js";
import { normalizePartMappings } from "../shared/mappings.js";
import {
  getParser,
  supplierParsers,
  callParserHost,
  isHostMethod
} from "../modules/suppliers/index.js";
import { queueEvent, sendFeedback } from "../shared/backend-client.js";
import {
  filterSuppliers,
  supplierKey,
  supplierIdentityKeys
} from "../shared/supplier-catalog.js";
import { odata, odataAll, findServiceCenter } from "./crmfix-api.js";
import { DEFAULT_SETTINGS, notifyCrmfix, getSettings, saveSettings, normalizeKpPricing } from "./settings.js";
import { performBroadcastsCheck } from "./broadcasts.js";
import { defaultSupplierLinks, normalizeSupplierLinks } from "./supplier-links.js";
import {
  activeSuppliers,
  buildSupplierCatalog,
  checkAuth,
  findSupplierLinkIndex,
  getSupplierCatalog,
  getSupplierPrefs,
  keepSupplierTabsAlive,
  resolveSupplierByParser,
  saveSupplierPrefs,
  supplierLegacyPrefKeys
} from "./suppliers.js";
import { getContext } from "./session.js";
import { remoteApiRequest } from "./remote.js";
import { readChannelStatus, recordChannelStatus } from "./channel-status.js";
import { TODO_HANDLERS } from "./handlers/todo.js";

// Domains: registry of message handlers, split out of the big switch.
const DOMAIN_HANDLERS = new Map([
  ...Object.entries(TODO_HANDLERS)
]);
import { courierLastError, processCourierCommands, pushCourierJobs, syncCourierDirectory } from "./courier.js";
import { readScheduleMonth } from "./schedule.js";
import { MAIN_WAREHOUSE_LABEL, MAIN_WAREHOUSE_PARSER, searchMainWarehouse } from "./warehouse.js";
import { listModelPrices } from "./pricing.js";
import { askOffscreen } from "./offscreen.js";
import { invokeParser } from "./parser-call.js";
import {
  addOrderComment,
  getOrdersCommentMap,
  crmStartCall,
  crmEndCall,
  addTransfer,
  getTransferHistory,
  resolveOrderIdByNumber,
  getOrganizationId,
  fetchPlanEnrollments,
  normOrderNumber
} from "./orders.js";
import {
  PENDING_UNKNOWN_KEY,
  getPartOptions,
  maybeOpenUnknownPopup,
  runCheck,
  runApply,
  detectUnknownFromCart,
  focusCrmfix
} from "./reconcile.js";
// Сообщения планера и remote-канала живут в background/handlers/todo.js.
import { REMOTE_TIMEOUT_MS } from "./remote.js";
import {
  readUpdateStatus,
  checkForExtensionUpdate,
  applyExtensionUpdate
} from "./updates.js";

// ---------- перемещения устройств (аутсорс / возврат в СЦ) ----------

// Кастомные отметки — их нет в справочнике аутсорсеров. Идентификаторы
// приходят из общего модуля автоматики, чтобы правила и записи совпадали.
const TRANSFER_TO_SC_NAME = "Отправлен в СЦ";
const TRANSFER_ARRIVED_TO_SC_NAME = "Прибыл в СЦ";
const TRANSFER_CUSTOM_OPTIONS = [
  { id: TRANSFER_TO_SC_ID, name: TRANSFER_TO_SC_NAME },
  { id: TRANSFER_ARRIVED_TO_SC_ID, name: TRANSFER_ARRIVED_TO_SC_NAME }
];


// Код сервисного центра для QR привязки мессенджера. Наружу отдаём только
// цифры поля Code: токен, install_id, ключ интеграции и прочие поля СЦ
// в ответе не участвуют и никуда не попадают. Кэш в памяти service worker.
const messengerQrCodeCache = new Map();

async function getMessengerQrCode() {
  let ctx;
  try {
    ctx = await getContext();
  } catch (_) {
    return { ok: false, error: "Нет доступа к CrmFix. Откройте crmfix.ru и войдите." };
  }
  if (!ctx || !ctx.token) {
    return { ok: false, error: "Нет токена CrmFix. Откройте CrmFix и обновите страницу." };
  }
  const scId = ctx.serviceCenterId ? String(ctx.serviceCenterId) : "";
  if (!scId) return { ok: false, error: "Сервисный центр не определён." };

  if (messengerQrCodeCache.has(scId)) {
    return { ok: true, code: messengerQrCodeCache.get(scId) };
  }
  try {
    const sc = await odata(ctx.token, `/odata/servicecenters/${encodeURIComponent(scId)}?$select=Code`);
    const code = sc && sc.Code !== undefined && sc.Code !== null ? String(sc.Code).trim() : "";
    if (!/^\d{1,6}$/.test(code)) {
      return { ok: false, error: "Не удалось получить код сервисного центра." };
    }
    messengerQrCodeCache.set(scId, code);
    return { ok: true, code };
  } catch (_) {
    return { ok: false, error: "Не удалось получить код сервисного центра." };
  }
}




/**
 * Основной склад как внутренний поставщик «Маркета». Ошибка склада не должна
 * ломать поиск у сайтов: возвращаем пустую выдачу и причину для чипа.
 */
async function mainWarehouseSource(query, parser = null, origin = null) {
  if (parser && parser !== MAIN_WAREHOUSE_PARSER) return { offers: [], info: null };
  if (origin) return { offers: [], info: null };
  const settings = await getSettings();
  if (settings.mainWarehouse === false) return { offers: [], info: null };
  const info = { parser: MAIN_WAREHOUSE_PARSER, label: MAIN_WAREHOUSE_LABEL, origin: "", error: null };
  try {
    const ctx = await getContext();
    if (!ctx || !ctx.token) return { offers: [], info: null };
    const result = await searchMainWarehouse({
      token: ctx.token,
      serviceCenterId: ctx.serviceCenterId,
      query
    });
    if (result.error) info.error = result.error;
    return { offers: result.offers, info };
  } catch (_) {
    info.error = "склад недоступен";
    return { offers: [], info };
  }
}

/**
 * Единый поиск деталей по всем активным поставщикам.
 * Возвращает и предложения, и диагностику по каждому поставщику — UI показывает,
 * кто ответил, а кто недоступен, вместо «тихого» пустого результата.
 */
async function searchPartsAcrossSuppliers(query, parser = null, origin = null) {
  const q = String(query || "").trim();
  if (q.length < 3) {
    return { offers: [], suppliers: [], message: "Введите минимум 3 символа." };
  }
  const settings = await getSettings();
  // Фильтр включения уже применён в activeSuppliers(): поиск не читает флаги
  // напрямую и не может разойтись со складами или удержанием вкладок.
  const matches = (s) =>
    parser ? s.parser === parser && (!origin || s.origin === origin) : true;
  const sources = (await activeSuppliers(settings)).filter(matches);
  if (!sources.length) throw new Error("Нет активных поставщиков. Проверьте вкладку «Поставщики».");

  const results = await Promise.all(sources.map(async (s) => {
    const info = { parser: s.parser, label: s.label, origin: s.origin, error: null };
    try {
      const env = await invokeParser(s, "offers.search", {}, { query: q });
      if (!env || env.ok === false) throw new Error((env && env.error) || "поставщик не ответил");
      const offers = (env.data || []).map((o) => ({
        ...o,
        supplier: s.parser,
        supplierLabel: s.label,
        origin: s.origin
      }));
      // Пустая выдача при ok:true — тоже проблема: без явной ошибки UI
      // показывает зелёный чип «0» и пользователь считает парсер рабочим.
      if (offers.length === 0 && info.error == null) {
        info.error = "поиск вернул 0 товаров";
      }
      return { info, offers };
    } catch (err) {
      info.error = String(err && err.message ? err.message : err);
      return { info, offers: [] };
    }
  }));

  return {
    offers: results.flatMap((r) => r.offers),
    suppliers: results.map((r) => r.info),
    message: ""
  };
}


/** Сигнал «Запчастям» и корзине перечитать состояние после изменения. */
async function bumpCartRevision(parser, origin) {
  try {
    // ТОЧЕЧНЫЙ ОПРОС: передаём, какой поставщик изменился.
    await chrome.storage.local.set({ cartRevision: { at: Date.now(), parser: parser || "", origin: origin || "" } });
  } catch (_) {
    /* storage недоступен — UI обновит корзину вручную */
  }
}


/**
 * Прочитать корзину поставщика перед оформлением.
 * Агрегированный CART_ALL — общий для всех парсеров и не содержит site-специфики.
 * Если парсер держит корзину в вкладке (cart.host), читаем его через callParserHost.
 */
async function supplierCartForOrder(supplier) {
  const part = { parser: supplier.parser, origin: supplier.origin, label: supplier.label };
  const hostCart = isHostMethod(supplier.parser, "cart.get");
  let items = [];
  let context = {};
  if (hostCart) {
    const env = await invokeParser(supplier, "cart.get");
    if (!env.ok) throw new Error(env.error || "Не удалось прочитать корзину.");
    items = (env.data && env.data.items) || [];
    context = (env.data && env.data.context) || {};
  } else {
    const res = await askOffscreen({ type: "CART_ALL", suppliers: [part] });
    if (res && res.ok === false) throw new Error(res.error || "Не удалось прочитать корзину.");
    const entry = (res && res.parts || []).find((p) => p.parser === supplier.parser) || null;
    if (entry && entry.error) throw new Error(entry.error);
    items = (entry && entry.items) || [];
    context = (entry && entry.context) || {};
  }
  return { items, context };
}

/**
 * Применить склад к сессии поставщика, если парсер поддерживает warehouses.set.
 * Парсеры без этой операции просто сохраняют склад в настройках связки.
 */
async function applyWarehouse(supplier, warehouseId, warehouseName) {
  const parser = getParser(supplier.parser);
  const warehouses = parser && parser.warehouses;
  const supported = Boolean(
    warehouses && (warehouses.hostSet || typeof warehouses.set === "function")
  );
  if (!supported) return { applied: false };
  const env = await invokeParser(supplier, "warehouses.set", {}, {
    warehouseId: String(warehouseId || ""),
    warehouseName: String(warehouseName || "")
  });
  if (!env.ok) throw new Error(env.error || "Не удалось выбрать склад.");
  return { applied: true, result: env.data };
}

/** Склады поставщика для UI: выбранное по умолчанию берём из настроек связки. */
async function warehousesForSupplier(supplier) {
  const base = {
    parser: supplier.parser,
    label: supplier.label,
    origin: supplier.origin,
    warehouses: [],
    currentId: "",
    selectedId: String(supplier.warehouseId || ""),
    cityId: "",
    note: "",
    error: null
  };
  try {
    const env = await invokeParser(supplier, "warehouses.list");
    if (!env.ok) throw new Error(env.error || "склады недоступны");
    const data = env.data || {};
    let currentId = String(data.currentId || "");
    if (!currentId && isHostMethod(supplier.parser, "cart.get")) {
      try {
        const cartEnv = await invokeParser(supplier, "cart.get");
        if (cartEnv.ok) {
          currentId = String((cartEnv.data && cartEnv.data.context && cartEnv.data.context.selectedWarehouse) || "");
        }
      } catch (_) {
        // Список складов важен даже если вкладка поставщика временно недоступна.
      }
    }
    return {
      ...base,
      warehouses: Array.isArray(data.warehouses) ? data.warehouses : [],
      currentId,
      selectedId: String(supplier.warehouseId || currentId || ""),
      cityId: String(data.cityId || ""),
      note: String(data.note || "")
    };
  } catch (err) {
    return { ...base, error: String(err && err.message ? err.message : err) };
  }
}


function createMessageRouter(deps = {}) {
  const startModules = typeof deps.startModules === "function"
    ? deps.startModules
    : async () => ({ loaded: [], failed: [], modules: [] });

  return (msg, sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return;
  if (msg.target === "offscreen") return;

  const run = async () => {
    // Доменные обработчики (background/handlers/*) проверяются до switch:
    // каждый домен — обычный объект «тип сообщения → функция».
    const domainHandler = DOMAIN_HANDLERS.get(msg.type);
    if (domainHandler) return await domainHandler(msg);
    switch (msg.type) {
      case "PING":
        return { ok: true };
      case "MODULES_STATUS": {
        const report = await startModules();
        return {
          ok: true,
          loaded: report.loaded,
          failed: report.failed,
          modules: report.modules
        };
      }
      // Глобальные правила цены КП с CFMod-сервера (не per-workstation).
      case "KP_PRICING_GET": {
        try {
          // Тот же адрес/токен, что у курьера и графика. Раньше здесь был
          // жёсткий fallback на старый порт 8000 и запрос без таймаута.
          const data = await remoteApiRequest("/api/kp-pricing", { method: "GET" });
          return { ok: true, kpPricing: data && data.kpPricing != null ? data.kpPricing : null };
        } catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
      }
      // Сохранить kpPricing на CFMod-сервере.
      case "KP_PRICING_SAVE": {
        try {
          const data = await remoteApiRequest("/api/kp-pricing", {
            method: "POST",
            body: JSON.stringify({ kpPricing: msg.kpPricing ?? null })
          });
          return { ok: true, kpPricing: data && data.kpPricing != null ? data.kpPricing : null };
        } catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
      }
      // График работы: табель смен отдаёт CFMod-сервер, расширение только читает.
      case "SCHEDULE_GET": {
        try {
          const data = await readScheduleMonth({
            month: msg.month,
            serviceCenterId: msg.serviceCenterId
          });
          void recordChannelStatus("schedule", { ok: true });
          return data;
        } catch (err) {
          const text = String((err && err.message) || err);
          void recordChannelStatus("schedule", { ok: false, error: text });
          return { ok: false, error: text };
        }
      }
      // Состояние каналов связи для страницы настроек: последняя попытка,
      // время и понятная ошибка. Секретов и данных заказов здесь нет.
      case "CHANNEL_STATUS_GET":
        return await readChannelStatus();
      case "GET_STATE": {
        const stored = await chrome.storage.local.get({
          settings: DEFAULT_SETTINGS,
          lastCheck: null,
          authStatus: null,
          [PENDING_UNKNOWN_KEY]: []
        });
        const settings = { ...DEFAULT_SETTINGS, ...(stored.settings || {}) };
        settings.supplierLinks = normalizeSupplierLinks(settings.supplierLinks);
        settings.partMappings = normalizePartMappings(settings.partMappings);
        settings.kpPricing = normalizeKpPricing(settings.kpPricing);
        return {
          ok: true,
          settings,
          lastCheck: stored.lastCheck,
          [PENDING_UNKNOWN_KEY]: stored[PENDING_UNKNOWN_KEY] || [],
          authStatus: stored.authStatus
        };
      }
      case "SAVE_SETTINGS":
        return { ok: true, settings: await saveSettings(msg.settings || {}) };
      // Справочники групп/типов для таблицы незнакомой номенклатуры.
      case "PART_OPTIONS": {
        const { token, serviceCenterId } = await getContext();
        if (!token) throw new Error("Нет токена CrmFix. Откройте CrmFix и обновите страницу.");
        const options = await getPartOptions(token, serviceCenterId);
        const settings = await getSettings();
        return { ok: true, ...options, mappings: settings.partMappings };
      }
      // Пользователь выбрал группу/тип для незнакомых названий — запоминаем.
      case "SAVE_PART_MAPPINGS": {
        const settings = await getSettings();
        const merged = { ...settings.partMappings, ...(msg.mappings || {}) };
        const saved = await saveSettings({ partMappings: merged });
        return { ok: true, settings: saved, mappings: saved.partMappings };
      }
      // Открыть окно «Незнакомые номенклатуры» вручную: просим вкладки CrmFix
      // показать его на месте (отдельного окна расширения больше нет).
      case "OPEN_UNKNOWN_POPUP":
        await notifyCrmfix({ type: "CFMOD_OPEN_UNKNOWN" });
        return { ok: true };
      case "CHECK": {
        const settings = await getSettings();
        const autonomous = settings.checkMode === "autonomous";
        // Ручная «Проверка» в автономном режиме тоже проводит приход.
        const res = autonomous
          ? await runApply({ daysBack: msg.daysBack })
          : await runCheck({ daysBack: msg.daysBack });
        const results = Array.isArray(res && res.results) ? res.results : [];
        queueEvent("check", {
          payload: {
            suppliers: results.length,
            days_back: Number(msg.daysBack) || 0,
            issues: Number(res && res.issues) || 0
          }
        });
        await pushCourierJobs(res).catch(() => {});
        if (autonomous) await processCourierCommands().catch(() => {});
        return res;
      }
      // Курьер: справочник СЦ/сотрудников и выполнение команд прихода.
      case "COURIER_DIRECTORY_SYNC":
        return await syncCourierDirectory();
      case "COURIER_PROCESS":
        return { ...(await processCourierCommands()), lastError: courierLastError() };
      case "AUTH_ALL": {
        const suppliers = await checkAuth();
        for (const s of suppliers || []) {
          queueEvent(s && s.authorized ? "auth_ok" : "auth_fail", { parser: (s && s.key) || "" });
        }
        return { ok: true, suppliers };
      }
      // Вручную открыть/закрепить вкладки поставщиков и обновить сессии.
      case "SUPPLIER_TABS_KEEPALIVE":
        return await keepSupplierTabsAlive({ force: true });
      // Динамический каталог: справочник CrmFix + зарегистрированные парсеры.
      // Поиск и флаги включения применяются на стороне service worker.
      case "LIST_SUPPLIERS": {
        const list = await getSupplierCatalog();
        const suppliers = msg.refresh ? await buildSupplierCatalog() : list;
        return {
          ok: true,
          suppliers: filterSuppliers(suppliers, {
            query: msg.query || "",
            includeDisabled: msg.includeDisabled === true,
            includeInternal: msg.includeInternal !== false
          })
        };
      }
      case "REFRESH_SUPPLIERS": {
        const suppliers = await buildSupplierCatalog();
        return {
          ok: true,
          suppliers: filterSuppliers(suppliers, {
            query: msg.query || "",
            includeDisabled: msg.includeDisabled === true,
            includeInternal: msg.includeInternal !== false
          })
        };
      }
      case "SET_SUPPLIER_ENABLED": {
        const target = String(msg.key || msg.id || msg.supplier || "");
        if (!target) return { ok: false, error: "Не указан поставщик." };
        const enabled = Boolean(msg.enabled);

        // Каталог нужен, чтобы писать флаг под каноническим ключом и создать
        // связку даже для поставщика, которого ещё нет в supplierLinks.
        const catalog = await getSupplierCatalog();
        let found =
          catalog.find((s) => supplierIdentityKeys(s).includes(target)) ||
          catalog.find((s) => supplierKey(s) === target) ||
          null;
        // Переключатель мог прийти от старого UI с ключом-парсером, под которым
        // в кэше хранился CRM-Id. Саму старую строку в реестр не возвращаем —
        // берём только сохранённый Id как ключ пользовательского флага.
        if (!found && supplierLegacyPrefKeys.has(target)) {
          const id = supplierLegacyPrefKeys.get(target);
          found = { id, key: target, parser: target, name: target, label: target, source: "parser" };
        }
        const key = found ? supplierKey(found) : target;

        const prefs = await getSupplierPrefs();
        prefs[key] = enabled;
        await saveSupplierPrefs(prefs);

        // Один предикат читает и prefs, и supplierLinks: обновляем обе части,
        // чтобы включение/отключение было идемпотентным и не создавало дублей.
        const settings = await getSettings();
        const links = Array.isArray(settings.supplierLinks)
          ? settings.supplierLinks.map((link) => ({ ...link }))
          : defaultSupplierLinks();
        const index = findSupplierLinkIndex(links, found, target);
        if (index >= 0) {
          links[index] = { ...links[index], enabled };
        } else {
          links.push({
            id: found && found.id ? found.id : "",
            key: found && found.key ? found.key : target,
            name: found ? found.label || found.name || found.crmfixName || "" : target,
            parser: found && found.parser ? found.parser : "",
            origin: found && found.origin ? found.origin : "",
            enabled,
            fulfillment: "",
            payment: "",
            warehouseId: "",
            warehouseName: ""
          });
        }
        await saveSettings({ supplierLinks: links });

        // Событие для UI диспатчит content/cfmod-settings.js после ответа:
        // у service worker нет доступа к window вкладки.
        return { ok: true, key, enabled, supplier: found || null };
      }
      // Список поставщиков из CRM — для вкладки «Поставщики» в настройках.
      case "CRM_SUPPLIERS": {
        const { token } = await getContext();
        const list = await odataAll(token, "/odata/warehouseSuppliers", {
          select: "Id,Name",
          orderby: "Name asc"
        });
        return {
          ok: true,
          suppliers: list
            .filter((s) => s && s.Id && s.Name)
            .map((s) => ({ id: s.Id, name: s.Name }))
        };
      }
      // Список аутсорсеров — точная копия запроса страницы https://crmfix.ru/outsourcers:
      //   GET /odata/outsourcers?$top=100&$filter=Deleted eq false and
      //       OrganizationId eq <OrganizationId текущего СЦ>&$orderby=Name asc&$count=true
      // Раньше без OrganizationId фильтр оставался только «Deleted eq false» и в
      // список приезжали аутсорсеры ВСЕХ организаций — отсюда «че попало» на
      // других аккаунтах. Теперь при отсутствии организации честно возвращаем ошибку.
      case "CRM_OUTSOURCERS": {
        const { token, serviceCenterId } = await getContext();
        const organizationId = await getOrganizationId(token, serviceCenterId);
        if (!organizationId) {
          return { ok: false, error: "Не определён сервисный центр — обновите страницу CrmFix." };
        }
        const list = await odataAll(token, "/odata/outsourcers", {
          select: "Id,Name,OrganizationId,Deleted",
          filter: `Deleted eq false and OrganizationId eq ${organizationId}`,
          orderby: "Name asc"
        });
        const seen = new Set();
        const outsourcers = list
          .filter((s) => {
            if (!s || !s.Id || !s.Name || seen.has(s.Id)) return false;
            if (s.Deleted === true) return false;
            if (s.OrganizationId && String(s.OrganizationId).toLowerCase() !== String(organizationId).toLowerCase()) return false;
            seen.add(s.Id);
            return true;
          })
          .map((s) => ({ id: String(s.Id), name: String(s.Name) }))
          .sort((a, b) => a.name.localeCompare(b.name, "ru"));
        return {
          ok: true,
          organizationId,
          serviceCenterId: serviceCenterId || null,
          source: "/outsourcers",
          outsourcers
        };
      }
      // Записи план-графика CrmFix — реальный источник для сканера планера.
      case "PLAN_ENROLLMENTS": {
        const { token, serviceCenterId } = await getContext();
        const rows = await fetchPlanEnrollments(
          token,
          serviceCenterId,
          msg.daysBack,
          msg.daysAhead
        );
        return {
          ok: true,
          serviceCenterId: serviceCenterId || null,
          source: "/odata/enrollments",
          rows
        };
      }
      // Позвонить через реальную телефонию CrmFix (софтфон).
      case "CRM_CALL": {
        const entityId = String(msg.entityId || "").trim();
        const phone = String(msg.phone || "").trim();
        if (!entityId && !phone) {
          return { ok: false, error: "У задачи нет номера или записи для звонка." };
        }
        try {
          return await crmStartCall({
            entityId,
            entityType: String(msg.entityType || "Enrollment"),
            phone,
            employeeId: msg.employeeId
          });
        } catch (err) {
          return { ok: false, error: (err && err.message) || "Не удалось инициировать звонок." };
        }
      }
      case "CRM_END_CALL": {
        try {
          return await crmEndCall(msg.sessionId);
        } catch (err) {
          return { ok: false, error: (err && err.message) || "Не удалось завершить звонок." };
        }
      }
      // Кастомные отметки («Отправлен в СЦ», «Прибыл в СЦ») — их нет в CRM.
      case "TRANSFER_SC_OPTION":
        return { ok: true, options: TRANSFER_CUSTOM_OPTIONS.map((o) => ({ ...o })) };
      // Полная история перемещений заказа (все записи, не только текущая).
      case "GET_TRANSFER_HISTORY":
        return await getTransferHistory(msg.orderId);
      // Только чтение: текущий статус заказа перед показом модалки аутсорсера.
      case "CF_ORDER_STATUS": {
        const orderId = String(msg.orderId || "");
        if (!orderId) return { ok: false, error: "Не указан заказ." };
        const { token } = await getContext();
        const rows = await odataAll(token, "/odata/orders", {
          select: "Id,OrderStatusId,Number",
          filter: `Id eq ${orderId}`
        });
        const row = rows[0] || null;
        return {
          ok: Boolean(row),
          statusId: row ? statusIdOf(row) : "",
          orderNum: row ? String(row.Number || "") : ""
        };
      }
      // Добавить новую запись о перемещении.
      case "ADD_TRANSFER":
        return await addTransfer(msg);
      // Пользователь выбрал аутсорсера по запросу автоматики статуса.
      case "OUTSOURCER_TRANSFER_PICK": {
        const orderId = String(msg.orderId || "");
        const toId = String(msg.toId || "");
        if (!orderId || !toId) {
          return { ok: false, error: "Не выбран заказ или аутсорсер." };
        }
        const added = await addTransfer({
          orderId,
          toId,
          toName: String(msg.toName || ""),
          note: "Аутсорсер в работе"
        });
        if (added && added.ok) {
          // Выбор запоминаем и в карте заказов: он больше не должен
          // запрашиваться повторно даже если история перемещений очистилась.
          const stored = await chrome.storage.local.get({ outsourcerMap: {} });
          const map = { ...(stored.outsourcerMap || {}) };
          map[orderId] = toId;
          await chrome.storage.local.set({ outsourcerMap: map });
        }
        return added;
      }
      // Карта «заказ → аутсорсер» — сохраняется в storage, не трогает OData.
      case "GET_OUTSOURCER_MAP": {
        const stored = await chrome.storage.local.get({ outsourcerMap: {} });
        return { ok: true, map: stored.outsourcerMap || {} };
      }
      case "SET_OUTSOURCER": {
        const orderId = String(msg.orderId || "");
        const outsourcerId = String(msg.outsourcerId || "");
        if (!orderId) throw new Error("Не указан заказ");
        const stored = await chrome.storage.local.get({ outsourcerMap: {} });
        const map = { ...(stored.outsourcerMap || {}) };
        if (outsourcerId) map[orderId] = outsourcerId;
        else delete map[orderId];
        await chrome.storage.local.set({ outsourcerMap: map });
        return { ok: true, map };
      }
      case "CLEAR_OUTSOURCER": {
        const stored = await chrome.storage.local.get({ outsourcerMap: {} });
        const map = { ...(stored.outsourcerMap || {}) };
        delete map[String(msg.orderId || "")];
        await chrome.storage.local.set({ outsourcerMap: map });
        return { ok: true, map };
      }
      // Склады только включённых поставщиков: списки берём через парсеры,
      // выбранный по умолчанию склад — из настроек связки. Отключённые не
      // попадают ни в фильтр складов, ни в боковую секцию «Склады».
      case "LIST_WAREHOUSES": {
        const settings = await getSettings();
        const suppliers = await activeSuppliers(settings);
        return { ok: true, suppliers: await Promise.all(suppliers.map(warehousesForSupplier)) };
      }
      // Переключение склада сохраняется в настройках и применяется к сессии
      // поставщика сразу, если парсер поддерживает такую операцию.
      case "SET_WAREHOUSE": {
        const supplier = await resolveSupplierByParser(msg.parser, msg.origin);
        if (!supplier) throw new Error("Неизвестный поставщик.");
        const warehouseId = String(msg.warehouseId ?? "");
        const warehouseName = String(msg.warehouseName ?? "");
        if (!warehouseId && !warehouseName) throw new Error("Не выбран склад.");

        await applyWarehouse(supplier, warehouseId, warehouseName);

        const settings = await getSettings();
        const links = (settings.supplierLinks || []).map((l) =>
          l && l.parser === supplier.parser && (!l.origin || l.origin === supplier.origin)
            ? { ...l, warehouseId, warehouseName }
            : l
        );
        await saveSettings({ supplierLinks: links });
        return { ok: true, warehouseId, warehouseName, parser: supplier.parser };
      }
      // Парсеры сайтов-поставщиков, которые умеет расширение (для настроек и
      // подсказок).
      case "LIST_PARSERS":
        return {
          ok: true,
          parsers: supplierParsers().map(({ key, label, crmfixName, origin }) => ({
            key,
            label,
            crmfixName,
            origin
          }))
        };
      case "APPLY": {
        const res = await runApply({ daysBack: msg.daysBack });
        queueEvent("apply", {
          payload: { created: Number(res && res.created) || 0, updated: Number(res && res.updated) || 0 }
        });
        return res;
      }
      case "ORDERS_COMMENT_MAP": {
        const data = await getOrdersCommentMap(Boolean(msg.force));
        return { ok: true, ...data };
      }
      case "ORDER_ADD_COMMENT":
        return await addOrderComment(msg);
      // Запасной резолвинг Id по видимому номеру заказа: карта комментариев
      // может быть ещё не загружена или пустой на другом ноутбуке.
      case "RESOLVE_ORDER_ID_BY_NUMBER": {
        const raw = String(msg.number || "").trim();
        if (!normOrderNumber(raw)) return { ok: true, id: null };
        const { token, serviceCenterId } = await getContext();
        if (!token) throw new Error("Нет токена CrmFix. Откройте CrmFix и обновите страницу.");
        let scId = serviceCenterId;
        try {
          scId = await findServiceCenter(token, serviceCenterId);
        } catch (err) {
          if (!scId) throw err;
        }
        // Номер в таблице может содержать нестандартный дефис — хелпер
        // перебирает и нормализованный вариант, и исходный.
        return { ok: true, id: await resolveOrderIdByNumber(token, scId, raw) };
      }
      case "OPEN_CRMFIX":
        await focusCrmfix();
        return { ok: true };
      // Поиск предложений поставщика по запросу из модального прайс-листа CrmFix.
      case "PRICE_OPTIONS": {
        const data = await searchPartsAcrossSuppliers(msg.query, msg.parser, msg.origin);
        queueEvent("search_parts", {
          payload: { offers: Array.isArray(data.offers) ? data.offers.length : 0, source: "price_modal" }
        });
        return { ok: true, offers: data.offers };
      }
      // Прайс-лист CrmFix для коммерческого предложения: модель по части
      // названия, категория прайса текущего СЦ и список услуг с ценами.
      case "PRICE_LIST": {
        const { token, serviceCenterId } = await getContext();
        if (!token) throw new Error("Нет токена CrmFix. Откройте CrmFix и обновите страницу.");
        return await listModelPrices({
          token,
          serviceCenterId,
          modelQuery: msg.model,
          fetchImpl: fetch
        });
      }
      // Поиск запчастей по всем поставщикам для виджета «Запчасти».
      // Основной склад идёт первым: свои запчасти видны до предложений сайтов.
      case "SEARCH_PARTS": {
        const warehouse = await mainWarehouseSource(msg.query, msg.parser, msg.origin);
        let data;
        try {
          data = await searchPartsAcrossSuppliers(msg.query, msg.parser, msg.origin);
        } catch (err) {
          if (!warehouse.offers.length) throw err;
          data = { offers: [], suppliers: [], message: "" };
        }
        const offers = [...warehouse.offers, ...(data.offers || [])];
        const suppliers = warehouse.info
          ? [warehouse.info, ...(data.suppliers || [])]
          : data.suppliers;
        queueEvent("search_parts", {
          payload: { offers: offers.length, source: "widget" }
        });
        return { ok: true, offers, suppliers, message: data.message || "" };
      }
      // Агрегированная корзина по всем активным поставщикам (для «Корзина» на /orders).
      case "CART_ALL": {
        const settings = await getSettings();
        let suppliers = (await activeSuppliers(settings)).map((s) => ({
          parser: s.parser,
          label: s.label,
          origin: s.origin,
          warehouseId: s.warehouseId,
          warehouseName: s.warehouseName
        }));
        // ТОЧЕЧНЫЙ ОПРОС: msg.parser -> только один поставщик; msg.parsers -> подмножество.
        if (msg.parser) suppliers = suppliers.filter((x) => x.parser === msg.parser);
        if (Array.isArray(msg.parsers) && msg.parsers.length) suppliers = suppliers.filter((x) => msg.parsers.includes(x.parser));
        const parts = [];
        const remote = suppliers.filter((s) => !isHostMethod(s.parser, "cart.get"));
        if (remote.length) {
          const res = await askOffscreen({ type: "CART_ALL", suppliers: remote });
          if (res && res.ok === false) throw new Error(res.error || "Не удалось прочитать корзину.");
          parts.push(...(res && res.parts || []));
        }
        const hostSuppliers = suppliers.filter((x) => isHostMethod(x.parser, "cart.get"));
        const hostResults = await Promise.allSettled(hostSuppliers.map(async (s) => {
          const env = await invokeParser(s, "cart.get");
          if (!env.ok) throw new Error(env.error || "корзина недоступна");
          return {
            parser: s.parser,
            label: s.label,
            origin: s.origin,
            warehouseId: s.warehouseId,
            warehouseName: s.warehouseName,
            items: (env.data && env.data.items) || [],
            error: null
          };
        }));
        hostResults.forEach((result, index) => {
          const s = hostSuppliers[index];
          if (result.status === "fulfilled") {
            parts.push(result.value);
          } else {
            const err = result.reason;
            parts.push({
              parser: s.parser,
              label: s.label,
              origin: s.origin,
              warehouseId: s.warehouseId,
              warehouseName: s.warehouseName,
              items: [],
              error: String(err && err.message ? err.message : err)
            });
          }
        });
        // Сохраняем порядок поставщиков из настроек.
        parts.sort((a, b) => suppliers.findIndex((s) => s.parser === a.parser) - suppliers.findIndex((s) => s.parser === b.parser));
        return { ok: true, parts };
      }
      // Добавление товара в корзину поставщика — только подготовка заказа.
      case "CART_ADD": {
        if (msg.parser === MAIN_WAREHOUSE_PARSER) {
          throw new Error("Запчасть уже на складе CrmFix — оформите списание или заказ через склад.");
        }
        const supplier = await resolveSupplierByParser(msg.parser, msg.origin);
        if (!supplier) throw new Error("Неизвестный поставщик.");
        const env = await invokeParser(supplier, "cart.add", {}, { offer: msg.offer || {} });
        if (!env.ok) throw new Error(env.error || "Не удалось добавить товар в корзину.");
        await bumpCartRevision(supplier.parser, supplier.origin);
        queueEvent("cart_add", { parser: supplier.parser });
        return { ok: true, result: env.data };
      }
      case "CART_REMOVE": {
        const supplier = await resolveSupplierByParser(msg.parser, msg.origin);
        if (!supplier) throw new Error("Неизвестный поставщик.");
        const env = await invokeParser(supplier, "cart.remove", {}, { offer: msg.offer || {} });
        if (!env.ok) throw new Error(env.error || "Не удалось удалить товар из корзины.");
        await bumpCartRevision(supplier.parser, supplier.origin);
        queueEvent("cart_remove", { parser: supplier.parser });
        return { ok: true, result: env.data };
      }
      // Точное количество позиции (stepper). CART_ADD только увеличивает.
      case "CART_QTY": {
        const supplier = await resolveSupplierByParser(msg.parser, msg.origin);
        if (!supplier) throw new Error("Неизвестный поставщик.");
        const qty = Math.max(0, Number(msg.qty) || 0);
        const env = await invokeParser(supplier, "cart.setQty", {}, { offer: msg.offer || {}, qty });
        if (!env.ok) throw new Error(env.error || "Не удалось изменить количество.");
        await bumpCartRevision(supplier.parser, supplier.origin);
        queueEvent("cart_qty", { parser: supplier.parser });
        return { ok: true, qty, result: env.data };
      }
      // Оформление заказа прямо из плагина. Двойной тап в UI — обязательное
      // условие: service worker не открывает сайт поставщика и не делает
      // повторных попыток без повторного подтверждения пользователем.
      case "ORDER_PLACE": {
        if (!msg || !msg.confirm) {
          return { ok: false, error: "Для оформления заказа нужно подтверждение." };
        }
        const supplier = await resolveSupplierByParser(msg.parser, msg.origin);
        if (!supplier) throw new Error("Неизвестный поставщик.");

        const options = {
          fulfillment: supplier.fulfillment,
          payment: supplier.payment,
          warehouseId: String(msg.warehouseId ?? supplier.warehouseId ?? ""),
          warehouseName: String(msg.warehouseName ?? supplier.warehouseName ?? "")
        };
        // Перед чтением корзины применяем склад: он меняет доступные остатки.
        if (options.warehouseId) {
          await applyWarehouse(supplier, options.warehouseId, options.warehouseName);
        }

        const cart = await supplierCartForOrder(supplier);
        if (!cart.items.length) throw new Error(`Корзина «${supplier.label}» пуста — нечего оформлять.`);

        let result;
        const parser = getParser(supplier.parser);
        if (parser && parser.capabilities && parser.capabilities.autoPlaceOrder === false) {
          // Парсер не умеет оформлять заказ: открываем страницу оформления
          // ровно один раз и передаём управление пользователю.
          const opened = await callParserHost(supplier.parser, "checkout.open", {
            origin: supplier.origin,
            label: supplier.label
          });
          if (!opened.ok) throw new Error(opened.error || "Не удалось открыть оформление.");
          result = opened.data || {};
        } else {
          const placed = await invokeParser(supplier, "checkout.place", {}, {
            cart: { items: cart.items, context: cart.context },
            options,
            context: {
              ...(cart.context || {}),
              selectedWarehouse: options.warehouseId || (cart.context || {}).selectedWarehouse || ""
            }
          });
          if (!placed.ok) throw new Error(placed.error || "Поставщик не подтвердил заказ.");
          result = placed.data || {};
        }

        // Сразу после заказа проверяем позиции корзины на незнакомую
        // номенклатуру и открываем окно классификации, если что-то найдено.
        const detected = await detectUnknownFromCart(cart.items, supplier.label);
        if (detected.unmapped.length) await maybeOpenUnknownPopup(detected.unmapped);

        // Оформленный заказ поставщика становится заданием курьера. Не ждём
        // автоматической сверки: заказ уже создан, состав известен из корзины.
        const orderNum = String(
          result.orderNumber ?? result.orderNum ?? result.number ?? result.orderId ?? ""
        ).trim();
        await pushCourierJobs({
          results: [{
            key: supplier.parser,
            label: supplier.label,
            supplierName: supplier.crmfixName || "",
            ok: true,
            serviceCenterId: "",
            rows: [{
              num: orderNum,
              date: new Date().toLocaleDateString("ru-RU"),
              blocked: false,
              missing: cart.items.map((item) => ({
                name: item.name,
                qty: Number(item.qty) || 1,
                price: Number(item.price) || 0
              }))
            }]
          }]
        }, { crmfixNames: { [supplier.parser]: supplier.crmfixName || "" } }).catch(() => {});

        await bumpCartRevision(supplier.parser, supplier.origin);
        queueEvent("order_place", {
          parser: supplier.parser,
          payload: { ok: true, manual: Boolean(result && result.manual) }
        });
        return {
          ok: true,
          result,
          label: supplier.label,
          fulfillment: supplier.fulfillment,
          payment: supplier.payment,
          message: result.message || `Заказ оформлен у ${supplier.label}.`
        };
      }
      // Снимок сервисных центров из шапки таблицы заказов. Событие уходит
      // только при изменении списка, чтобы не забивать статистику.
      case "SERVICE_CENTERS_CAPTURED": {
        const seen = new Set();
        const centers = [];
        for (const c of Array.isArray(msg.centers) ? msg.centers : []) {
          const center = {
            number: String((c && c.number) || "").slice(0, 64),
            address: String((c && c.address) || "").slice(0, 200)
          };
          if (!center.number) continue;
          const key = `${center.number}|${center.address}`;
          if (seen.has(key)) continue;
          seen.add(key);
          centers.push(center);
          if (centers.length >= 50) break;
        }
        const stored = await chrome.storage.local.get({ serviceCenters: [] });
        const previous = Array.isArray(stored.serviceCenters) ? stored.serviceCenters : [];
        const signature = (list) => list.map((c) => `${c.number}|${c.address}`).join(";");
        const changed = signature(previous) !== signature(centers);
        if (changed) {
          await chrome.storage.local.set({ serviceCenters: centers });
          queueEvent("service_centers", { payload: { service_centers: centers } });
        }
        return { ok: true, changed, count: centers.length };
      }
      // Fallback, когда дропдаун СЦ ещё не отрисован: читаем OData напрямую.
      case "SERVICE_CENTERS_LIST": {
        try {
          const { token, serviceCenterId } = await getContext();
          const centers = await odataAll(token, "/odata/servicecenters", {
            select: "Id,Name,Code,Address,AddressString,Description,Comment",
            orderby: "Name asc"
          });
          return { ok: true, serviceCenterId: serviceCenterId || null, centers };
        } catch (err) {
          return {
            ok: false,
            serviceCenterId: null,
            centers: [],
            error: String(err && err.message ? err.message : err)
          };
        }
      }
      // Код текущего СЦ для локальной генерации QR привязки мессенджера.
      // В ответе только цифры поля Code — никаких токенов и ключей.
      case "MESSENGER_QR_CODE":
        return await getMessengerQrCode();
      // QR-вход в веб-клиент: модалка шлёт только команду, все запросы
      // к локальному API делает service worker. Наружу — только публичный
      // HTTPS-адрес в QR и пара одноразовых идентификаторов внутри него.
      case "WEB_LOGIN_START":
        try {
          return await requestWebLogin({
            configUrl: chrome.runtime.getURL(LOCAL_CONFIG_PATH),
            localApi: ENDPOINTS.localApi,
            fetchImpl: fetch,
            timeoutMs: REMOTE_TIMEOUT_MS,
            deviceId: await webClientDeviceId()
          });
        } catch (err) {
          // Сообщение фиксированное: в error никогда не попадает ответ API.
          return {
            ok: false,
            error: String(err && err.message ? err.message : WEB_LOGIN_START_ERROR)
          };
        }
      case "WEB_LOGIN_STATUS":
        try {
          return await requestWebLoginStatus({
            localApi: ENDPOINTS.localApi,
            fetchImpl: fetch,
            sessionId: msg.sessionId,
            claimToken: msg.claimToken,
            timeoutMs: REMOTE_TIMEOUT_MS
          });
        } catch (err) {
          return {
            ok: false,
            status: "unavailable",
            error: String(err && err.message ? err.message : WEB_LOGIN_START_ERROR)
          };
        }
      // Обратная связь: только пользовательский текст, без данных CrmFix.
      // UI (плавающая кнопка/панель) удалён; кейс оставлен для совместимости
      // с бэкендом на случай внешнего вызова протокола.
      case "FEEDBACK_SUBMIT": {
        const res = await sendFeedback({
          category: msg.category,
          message: msg.message,
          contact: msg.contact
        });
        return res && res.ok
          ? { ok: true, id: res.id }
          : { ok: false, error: (res && res.error) || "Не удалось отправить сообщение." };
      }
      // Проверка рассылок по требованию (без кнопки в интерфейсе).
      case "BROADCASTS_CHECK":
        return await performBroadcastsCheck();

      // ---------- обновление: конверт {ok:true,data} / {ok:false,error} ----------
      case "UPDATE_STATUS":
        return { ok: true, data: await readUpdateStatus() };
      case "UPDATE_CHECK":
        return await checkForExtensionUpdate();
      case "UPDATE_APPLY":
        return await applyExtensionUpdate({ confirm: msg.confirm });
      default:
        return { ok: false, error: `Неизвестная команда: ${msg.type}` };
    }
  };

  run()
    .then((result) => sendResponse(result))
    .catch((err) => {
      queueEvent("error", {
        parser: String((msg && msg.parser) || ""),
        payload: { command: String((msg && msg.type) || "") }
      });
      // Статус и вид ошибки передаём наверх, чтобы content-скрипт не путал
      // «токен истёк» (401/403) с временным сбоем CrmFix (5xx/408/429) и сетью.
      // Поле apiRetryable — только для безопасного повторного запроса, а не
      // для бесконечных таймеров.
      const status = Number(err && err.status) || 0;
      const kind =
        (err && err.kind) ||
        (status === 401 || status === 403
          ? "auth"
          : status === 408 || status === 429 || status >= 500
            ? "transient"
            : "error");
      sendResponse({
        ok: false,
        error: String(err && err.message ? err.message : err),
        apiStatus: status,
        apiKind: kind,
        apiRetryable: kind === "transient"
      });
    });

  return true;
  };
}
/**
 * Постоянный id этого компьютера для авторизации веб-клиента. Сервер привязывает
 * его к сотруднику после первого входа: повторный QR не требует кода
 * приглашения. Сам id не секрет и не даёт доступа без локального подтверждения.
 */
async function webClientDeviceId() {
  try {
    const stored = await chrome.storage.local.get({ cfWebClientDeviceId: "" });
    const existing = typeof stored.cfWebClientDeviceId === "string" ? stored.cfWebClientDeviceId : "";
    if (existing) return existing;
    const created = `device-${crypto.randomUUID()}`;
    await chrome.storage.local.set({ cfWebClientDeviceId: created });
    return created;
  } catch (_) {
    return "";
  }
}


export { createMessageRouter };
