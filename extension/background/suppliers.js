
import { parserInfo, listParsers } from "../modules/suppliers/index.js";
import {
  fromParsers,
  mergeSuppliers,
  supplierKey,
  supplierIdentityKeys,
  isSupplierEnabled,
  enabledSupplierKeys
} from "../shared/supplier-catalog.js";
import { effectiveOrderOptions } from "../shared/order-options.js";
import { normName } from "../shared/reconcile.js";
import { normalizeKeepAlive, supplierTargets } from "../shared/supplier-tabs.js";
import { createKeepAliveRunner } from "../shared/supplier-keepalive.js";
import { getSettings } from "./settings.js";
import { defaultSupplierLinks } from "./supplier-links.js";
import { invokeParser } from "./parser-call.js";
import { ensureCrmfixSession, hasCrmfixSession } from "./session.js";

export const SUPPLIER_CATALOG_KEY = "cfSupplierCatalog";
export const SUPPLIER_CATALOG_VERSION = 2;
export const SUPPLIER_PREFS_KEY = "cfSupplierPrefs";
// Кэш каталога хранится целиком: { at, version, suppliers }. Память проверяется
// той же функцией, что и localStorage — просроченный массив никогда не отдаём.
let supplierCatalogCache = null;
// Только миграция ключей пользовательских флагов из старого кэша. Эти Id НЕ
// возвращаются в реестр и не добавляют поставщиков — они нужны лишь чтобы
// переключатель не потерял уже сохранённый выбор при смене формата кэша.
export const supplierLegacyPrefKeys = new Map();
/** Найти поставщика по парсеру и origin (из актуальных настроек). */
export async function resolveSupplierByParser(parserKey, origin) {
  const settings = await getSettings();
  const suppliers = await activeSuppliers(settings);
  const match = suppliers.find(
    (s) => s.parser === parserKey && (!origin || s.origin === origin || s.origin === (parserInfo(parserKey) || {}).origin)
  );
  if (!match) return null;
  return {
    parser: match.parser,
    label: match.label,
    origin: match.origin,
    fulfillment: match.fulfillment,
    payment: match.payment,
    warehouseId: match.warehouseId,
    warehouseName: match.warehouseName
  };
}

/** Признаки записи в нормализованном виде — для сопоставления со связками. */
function identityValues(supplier) {
  return new Set(supplierIdentityKeys(supplier).map((value) => normName(value)));
}

/**
 * Найти в supplierLinks существующую запись для поставщика каталога.
 * Сначала сравниваем надёжные признаки (id/key/parser), затем имя и origin —
 * так старые связки не дублируются при повторном включении.
 */
export function findSupplierLinkIndex(links, supplier, target) {
  const strong = new Set(
    [
      supplier && supplier.id,
      supplier && supplier.key,
      supplier && supplier.parser,
      target
    ]
      .map((value) => normName(value))
      .filter(Boolean)
  );
  const values = identityValues(supplier);
  if (target) values.add(normName(target));
  const findBy = (candidates) =>
    links.findIndex((link) => {
      if (!link) return false;
      for (const value of identityValues(link)) {
        if (candidates.has(value)) return true;
      }
      return false;
    });
  const index = findBy(strong);
  return index >= 0 ? index : findBy(values);
}

/**
 * Поставщики, с которыми работает сверка. Название и адрес сайта берутся из
 * настроек (из CRM), а не из жёстко заданных констант — расширение может
 * стоять у разных сервисов с разными поставщиками.
 * Единственный фильтр включения — isSupplierEnabled(): его используют поиск,
 * склады, сбор заказов и удержание вкладок.
 */
export async function activeSuppliers(settings) {
  const prefs = await getSupplierPrefs();
  const links = Array.isArray(settings.supplierLinks)
    ? settings.supplierLinks
    : defaultSupplierLinks();
  const result = [];
  for (const link of links) {
    // Парсер нужен классам адаптеров, но он не признак включения:
    // решение принимает только общий предикат.
    if (!link || !link.parser) continue;
    if (!isSupplierEnabled(link, prefs, links)) continue;
    const parser = parserInfo(link.parser);
    const order = effectiveOrderOptions(settings, link);
    const index = result.length;
    result.push({
      key: link.id || `${link.parser}:${normName(link.name)}:${index}`,
      parser: link.parser,
      label: link.name || (parser && parser.label) || link.parser,
      crmfixName: link.name || (parser && parser.label) || link.parser,
      origin: link.origin || (parser && parser.origin) || "",
      // Уже разрешённые варианты оформления — адаптеры заказа не читают
      // настройки напрямую, а получают готовые значения.
      fulfillment: order.fulfillment,
      payment: order.payment,
      warehouseId: String(link.warehouseId || ""),
      warehouseName: String(link.warehouseName || "")
    });
  }
  return result;
}

// ---------- динамический каталог поставщиков ----------
//
// Единственный источник реестра — реальные парсеры (listParsers()). Справочник
// CrmFix не заполняет каталог: он читается отдельно (CRM_SUPPLIERS) только для
// списка поля «Поставщик в CrmFix» внутри связки supplierLinks. Поэтому
// отключение или смена CRM-строки не может выключить парсер.

/** Флаги включения пользователя: { [supplierKey]: boolean }. */
export async function getSupplierPrefs() {
  try {
    const stored = await chrome.storage.local.get({ [SUPPLIER_PREFS_KEY]: {} });
    const prefs = stored && stored[SUPPLIER_PREFS_KEY];
    return prefs && typeof prefs === "object" && !Array.isArray(prefs) ? prefs : {};
  } catch (_) {
    return {};
  }
}

export async function saveSupplierPrefs(prefs) {
  const clean = {};
  for (const [key, enabled] of Object.entries(prefs || {})) {
    if (key && typeof enabled === "boolean") clean[key] = enabled;
  }
  await chrome.storage.local.set({ [SUPPLIER_PREFS_KEY]: clean });
  return clean;
}

/**
 * Чистая проверка пригодности кэша каталога. Старый кэш наполнялся
 * CRM-справочником и мог содержать Bridge / Hydroflex / «Основной склад» с
 * source:"crmfix" — такой набор не годится в принципе. Требуем версию и
 * подлинную парсерную идентичность КАЖДОЙ записи: source:"parser" и непустые
 * parser/key, оба из списка реальных парсеров (listParsers()).
 */
export function isValidSupplierCatalogCache(cache, parserKeys = listParsers().map((p) => p.key)) {
  if (!cache || typeof cache !== "object" || Array.isArray(cache)) return false;
  if (cache.version !== SUPPLIER_CATALOG_VERSION) return false;
  if (!Array.isArray(cache.suppliers)) return false;
  const known = new Set(parserKeys);
  return cache.suppliers.every((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
    if (entry.source !== "parser") return false;
    const parser = typeof entry.parser === "string" ? entry.parser.trim() : "";
    const key = typeof entry.key === "string" ? entry.key.trim() : "";
    return Boolean(parser && key && known.has(parser) && known.has(key));
  });
}

/**
 * Запомнить соответствие parser/key → CRM-Id из негодного кэша. Используется
 * ТОЛЬКО при записи флага включения, чтобы старый UI не потерял сохранённый
 * выбор. Ни в каталог, ни в ответы сообщений эти строки не попадают.
 */
function rememberLegacyPrefKeys(cache) {
  if (!cache || !Array.isArray(cache.suppliers)) return;
  for (const entry of cache.suppliers) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    if (!id) continue;
    for (const value of [entry.parser, entry.key]) {
      const parser = typeof value === "string" ? value.trim() : "";
      if (parser) supplierLegacyPrefKeys.set(parser, id);
    }
  }
}

/**
 * Собрать реестр ТОЛЬКО из реальных парсеров и наложить пользовательские флаги.
 * CRM-справочник сюда не попадает: он нужен лишь для поля связки и читается
 * отдельным сообщением CRM_SUPPLIERS.
 */
export async function buildSupplierCatalog() {
  const parserSummaries = listParsers().map(({ key, label, crmfixName, origin, internal, marketplace, capabilities }) => ({
    key,
    label,
    crmfixName,
    origin,
    internal,
    marketplace,
    capabilities
  }));
  const merged = mergeSuppliers(fromParsers(parserSummaries));
  const prefs = await getSupplierPrefs();
  // links сюда не передаём: реестр показывает все записи, а флаг включения
  // пользователя определяет только чекбокс «Использовать».
  const enabledKeys = enabledSupplierKeys(prefs, merged);
  const result = merged.map((supplier) => {
    const key = supplierKey(supplier);
    if (enabledKeys.has(key)) return { ...supplier, enabled: true };
    if (Object.prototype.hasOwnProperty.call(prefs, key)) return { ...supplier, enabled: false };
    return supplier;
  });
  const cache = { at: Date.now(), version: SUPPLIER_CATALOG_VERSION, suppliers: result };
  supplierCatalogCache = cache;
  try {
    await chrome.storage.local.set({ [SUPPLIER_CATALOG_KEY]: cache });
  } catch (_) {
    /* кэш — только оптимизация, без него работаем из памяти */
  }
  return result;
}

/** Каталог из кэша; при негодном кэше — удалить его и собрать заново. */
export async function getSupplierCatalog() {
  if (isValidSupplierCatalogCache(supplierCatalogCache)) {
    return supplierCatalogCache.suppliers;
  }
  supplierCatalogCache = null;
  let cached = null;
  try {
    const stored = await chrome.storage.local.get({ [SUPPLIER_CATALOG_KEY]: null });
    cached = stored && stored[SUPPLIER_CATALOG_KEY];
    if (isValidSupplierCatalogCache(cached)) {
      supplierCatalogCache = {
        at: cached.at,
        version: SUPPLIER_CATALOG_VERSION,
        suppliers: cached.suppliers
      };
      return supplierCatalogCache.suppliers;
    }
  } catch (_) {
    /* читаем живые источники ниже */
  }
  // Устаревший кэш больше не используется: стираем и пересобираем из парсеров.
  if (cached && typeof cached === "object") {
    rememberLegacyPrefKeys(cached);
    try {
      await chrome.storage.local.remove(SUPPLIER_CATALOG_KEY);
    } catch (_) {
      /* ниже ключ всё равно будет перезаписан свежим каталогом */
    }
  }
  return await buildSupplierCatalog();
}

// ---------- доступ к сайтам поставщиков ----------
//
// Автологин убран: сайты с антиботом не пускают программный вход, а хранение
// паролей в расширении — лишний риск. Вместо этого расширение держит вкладки
// поставщиков открытыми и периодически обновляет их сессии
// (см. keepSupplierTabsAlive ниже).

export function safeError(err) {
  return String((err && err.message) || err || "").slice(0, 500);
}

const SUPPLIER_LOGIN_HINT =
  "Откройте вкладку поставщика и войдите в личный кабинет — расширение держит вкладки открытыми и периодически обновляет сессию.";

export function authFailure(supplier, error, extra = {}) {
  return {
    key: supplier.key,
    label: supplier.label,
    origin: supplier.origin,
    authorized: false,
    error: String(error || "не удалось проверить"),
    ...extra
  };
}

export async function checkSupplierAuthOnce(supplier) {
  let env;
  try {
    env = await invokeParser(supplier, "auth.isAuthorized", { key: supplier.key });
  } catch (err) {
    return authFailure(supplier, safeError(err));
  }
  if (env.ok && env.data) {
    return { ...env.data, key: supplier.key, label: supplier.label, origin: supplier.origin };
  }
  return authFailure(supplier, (env && env.error) || "не удалось проверить");
}

/**
 * Проверяет доступ к сайту поставщика. Вход — только вручную, в его вкладке:
 * если сайт просит логин, добавляем подсказку, а не пытаемся логиниться сами.
 */
export async function ensureSupplierAuth(supplier) {
  const auth = await checkSupplierAuthOnce(supplier);
  if (auth.authorized) return auth;
  return {
    ...auth,
    error: [auth.error, SUPPLIER_LOGIN_HINT].filter(Boolean).join(" · ")
  };
}

// Проверка доступа ко всем активным поставщикам. Вызывается сверкой и ручной
// проверкой из UI; результат кладётся в localStorage для вкладки «Поставщики».
export async function checkAuth() {
  await ensureCrmfixSession();
  const settings = await getSettings();
  const suppliers = [];

  for (const supplier of await activeSuppliers(settings)) {
    try {
      suppliers.push(await ensureSupplierAuth(supplier));
    } catch (err) {
      suppliers.push(authFailure(supplier, safeError(err)));
    }
  }

  await chrome.storage.local.set({ authStatus: { at: Date.now(), suppliers } });
  return suppliers;
}

export function authByKey(authList) {
  const map = new Map();
  for (const auth of authList || []) map.set(auth.key, auth);
  return map;
}

// ---------- удержание сессий поставщиков вкладками ----------

// Один проход за раз, предохранитель от повторного открытия и уборка
// осиротевших вкладок живут в исполняемом модуле shared/supplier-keepalive.js:
// он принимает chrome API объектом, поэтому цикл покрыт поведенческими тестами
// с подменой браузера (tests/supplier-keepalive-runner.test.mjs и
// tests/supplier-keepalive-chrome.test.mjs).
//
// Исполнитель создаётся лениво: модуль импортируют и тесты каталога, где
// chrome ещё не объявлен.
let keepAliveRunner = null;

function getKeepAliveRunner() {
  if (keepAliveRunner) return keepAliveRunner;
  keepAliveRunner = createKeepAliveRunner({
    tabs: {
      query: (queryInfo) => chrome.tabs.query(queryInfo),
      create: (props) => chrome.tabs.create(props),
      remove: (id) => chrome.tabs.remove(id),
      update: (id, props) => chrome.tabs.update(id, props),
      reload: (id) => chrome.tabs.reload(id),
      group: (props) => chrome.tabs.group(props)
    },
    tabGroups:
      typeof chrome.tabGroups?.query === "function"
        ? {
            query: (info) => chrome.tabGroups.query(info),
            update: (id, props) => chrome.tabGroups.update(id, props)
          }
        : null,
    storage: {
      get: (defaults) => chrome.storage.local.get(defaults),
      set: (value) => chrome.storage.local.set(value)
    }
  });
  return keepAliveRunner;
}

/**
 * Открывает недостающие вкладки поставщиков, закрывает дубли и осиротевшие
 * вкладки, складывает вкладки в свёрнутую группу и перезагружает неактивные,
 * чтобы сайты продлевали сессии своим обычным трафиком.
 * Активную вкладку (которую пользователь сейчас смотрит) не трогаем.
 *
 * Один цикл за раз обеспечивает исполнитель: будильник, модалка настроек и
 * старт воркера могут сработать одновременно, и два параллельных прохода
 * видели «вкладки нет» и открывали по своей — вкладки плодились.
 */
export function keepSupplierTabsAlive(options = {}) {
  return runKeepSupplierTabsAlive(options);
}

async function runKeepSupplierTabsAlive({ force = false } = {}) {
  // Не открываем вкладки поставщиков и не перезагружаем их, пока пользователь
  // не вошёл в CrmFix: иначе система «оживает» уже на форме авторизации.
  if (!(await hasCrmfixSession())) {
    return { ok: true, skipped: true, reason: "crmfix-not-logged-in" };
  }
  const settings = await getSettings();
  const { enabled, minutes } = normalizeKeepAlive(settings);
  if (!enabled && !force) return { ok: true, skipped: true };

  const targets = supplierTargets(await activeSuppliers(settings));
  if (!targets.length) {
    return { ok: true, opened: 0, closed: 0, grouped: 0, reloaded: 0, guarded: 0, minutes };
  }

  const result = await getKeepAliveRunner().run({ targets });
  return { ok: true, ...result, minutes };
}
