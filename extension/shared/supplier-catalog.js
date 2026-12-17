// Чистое ядро динамического реестра поставщиков.
//
// Модуль не знает про chrome API, сеть и конкретные сайты: он только
// нормализует записи, объединяет источники по приоритету и ищет по уже
// собранному каталогу. Адаптеры принимают массивы аргументом, чтобы слой
// парсеров и CrmFix оставались независимыми.
//
// РЕЕСТР = только реальные парсеры (listParsers()). Справочник CrmFix НЕ
// является источником реестра: его строки не создают карточки и не влияют на
// включение. CRM- Id/Name связывается с ключом парсера отдельно — в записи
// `supplierLinks` (поле «Поставщик в CrmFix» в карточке реестра).
// PARSER_ALIASES ниже нужны только для чтения старых связок, где вместо ключа
// парсера сохранилось CRM-имя; в реестр они ничего не добавляют.

const SOURCE_RANK = { crmfix: 3, parser: 2, local: 1 };

/**
 * Устаревшие псевдонимы «ключ парсера → имя в справочнике CrmFix».
 * Используются ТОЛЬКО при миграции старых supplierLinks: если там вместо
 * ключа парсера записано CRM-имя, мы всё равно находим реальный парсер.
 * Псевдоним НЕ добавляет запись в реестр и НЕ меняет флаг включения парсера.
 */
export const PARSER_ALIASES = Object.freeze({
  moba: Object.freeze({ crmfixName: "Моба", label: "Moba", origin: "https://novosibirsk.moba.ru" }),
  liberti: Object.freeze({ crmfixName: "Либерти", label: "Либерти", origin: "https://liberti.ru" }),
  partsdirect: Object.freeze({ crmfixName: "PartsDirect", label: "PartsDirect", origin: "https://www.partsdirect.ru" }),
  mlservice: Object.freeze({ crmfixName: "Mos lcd", label: "ML Service (MOS-LCD)", origin: "https://mlservice.pro" }),
  remag: Object.freeze({ crmfixName: "Remag", label: "Remag", origin: "https://remag-opt.ru" })
});

// Псевдонимы экспорта для вызывающих, которые ищут карту по старому имени.
export const PARSER_CRM_ALIASES = PARSER_ALIASES;
export const parserCrmAliasMap = PARSER_ALIASES;

// Поля, которые можно «одолжить» у дубликата более низкого приоритета.
// Это не меняет главный источник записи, но сохраняет key/parser/origin,
// без которых поставщик теряется в UI.
const FILLABLE_FIELDS = [
  "id",
  "key",
  "name",
  "label",
  "crmfixName",
  "origin",
  "parser",
  "discoveredAt"
];

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function text(value) {
  if (value == null) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

// Ё → е, регистронезависимость и устойчивость к двойным пробелам/NBSP.
function normName(value) {
  return text(value)
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .replace(/ё/g, "е");
}

// Ключ origin для сравнения: без завершающих слешей и безучёта регистра.
function normOrigin(value) {
  return text(value).replace(/\/+$/, "").toLowerCase();
}

// Обратный индекс псевдонимов: и ключ парсера, и CRM-имя ведут к одному ключу.
const ALIAS_INDEX = new Map();
for (const [key, alias] of Object.entries(PARSER_ALIASES)) {
  for (const value of [key, alias.crmfixName, alias.label, alias.origin]) {
    const normalized = normName(value) || normOrigin(value);
    if (normalized && !ALIAS_INDEX.has(normalized)) ALIAS_INDEX.set(normalized, key);
  }
}

/** Ключ реального парсера по любому из его имён/адресов. */
function knownParserKey(value) {
  const raw = text(value);
  if (!raw) return "";
  if (Object.prototype.hasOwnProperty.call(PARSER_ALIASES, raw)) return raw;
  return ALIAS_INDEX.get(normName(raw)) || ALIAS_INDEX.get(normOrigin(raw)) || "";
}

function parserKeyForNormalized(s) {
  return knownParserKey(s.parser) ||
    knownParserKey(s.key) ||
    knownParserKey(s.crmfixName) ||
    knownParserKey(s.label) ||
    knownParserKey(s.name) ||
    knownParserKey(s.origin) ||
    "";
}

/**
 * Признак того, что запись действительно представляет реальный парсер, а не
 * просто совпала по имени. Один key/parser недостаточно: старые связки имеют
 * parser без CRM-имени, и их флаг «отключено» должен уважаться как раньше.
 */
function hasParserAliasEvidence(s, parserKey) {
  if (!parserKey) return false;
  if (s.source === "parser") return true;
  const alias = PARSER_ALIASES[parserKey];
  if (!alias) return false;
  if (normOrigin(s.origin) && normOrigin(s.origin) === normOrigin(alias.origin)) return true;
  const names = [s.name, s.crmfixName].map(normName).filter(Boolean);
  return names.includes(normName(alias.crmfixName));
}

function verifiedParserKeyNormalized(s) {
  const key = parserKeyForNormalized(s);
  return key && hasParserAliasEvidence(s, key) ? key : "";
}

function compositeKey(supplier) {
  return `${normName(supplier.name)}|${normOrigin(supplier.origin)}`;
}

function hasIdentity(supplier) {
  return Boolean(
    supplier.id || supplier.key || supplier.parser || supplier.name || supplier.origin
  );
}

function rankOf(supplier) {
  return SOURCE_RANK[supplier.source] || 0;
}

/** Нормализовать одну запись любого источника. Чистая функция. */
export function normalizeSupplier(raw) {
  const s = isObject(raw) ? raw : {};
  const id = text(s.id != null ? s.id : s.Id);
  const explicitParser = text(s.parser);
  const keyRaw = text(s.key);
  const sourceRaw = text(s.source).toLowerCase();
  const source =
    sourceRaw || (id ? "crmfix" : explicitParser || keyRaw ? "parser" : "local");

  const parser = explicitParser || (source === "parser" ? keyRaw : "");
  const key = keyRaw || parser || id;
  const name =
    text(s.name) ||
    text(s.Name) ||
    text(s.label) ||
    text(s.crmfixName) ||
    parser ||
    key ||
    id;
  const capabilities = isObject(s.capabilities) ? s.capabilities : {};

  return {
    id,
    key,
    name,
    label: text(s.label) || name,
    crmfixName: text(s.crmfixName) || text(s.Name) || name,
    origin: text(s.origin),
    parser,
    marketplace:
      s.marketplace === undefined ? Boolean(capabilities.marketplace) : Boolean(s.marketplace),
    internal: Boolean(s.internal),
    enabled: s.enabled === undefined ? true : Boolean(s.enabled),
    source,
    discoveredAt: text(s.discoveredAt != null ? s.discoveredAt : s.discovered)
  };
}

/**
 * Стабильный ключ записи. Для проверенного парсера это всегда ключ парсера —
 * даже если запись пришла из справочника с CRM Id: так отключение псевдонима
 * не меняет идентичность реального источника.
 */
export function supplierKey(supplier) {
  const s = normalizeSupplier(supplier);
  const verified = verifiedParserKeyNormalized(s);
  if (verified) return verified;
  if (s.id) return s.id;
  if (s.parser || s.key) return s.parser || s.key;
  return `${normName(s.name)}|${normOrigin(s.origin)}`;
}

/**
 * Все варианты идентичности записи: id, key, parser, name, CRM-псевдоним,
 * origin. Нужны, чтобы сопоставлять каталог со старыми supplierLinks, где
 * вместо id мог сохраниться парсер, название или адрес сайта. Порядок — от
 * самого надёжного признака к менее надёжному; вызывающий может использовать
 * его как приоритет при поиске существующей связки.
 */
export function supplierIdentityKeys(supplier) {
  const s = normalizeSupplier(supplier);
  const result = [];
  const add = (value) => {
    const raw = text(value);
    if (raw && !result.includes(raw)) result.push(raw);
  };
  add(s.id);
  add(s.key);
  add(s.parser);
  add(s.name);
  add(s.crmfixName);
  add(normName(s.name));
  add(s.origin);
  add(normOrigin(s.origin));
  const parserKey = verifiedParserKeyNormalized(s);
  if (parserKey) {
    const alias = PARSER_ALIASES[parserKey];
    add(alias.crmfixName);
    add(normName(alias.crmfixName));
    add(alias.label);
    add(alias.origin);
    add(normOrigin(alias.origin));
  }
  return result;
}

/**
 * Единый предикат «поставщик включён». Чистая функция: не знает ни про chrome,
 * ни про сеть.
 *
 * Инвариант: явный false по ключу реального парсера выигрывает всегда; флаг,
 * записанный под CRM-псевдонимом (Id/Name из справочника), не отключает сам
 * парсер. Поэтому отключение строки справочника не превращает маркет в
 * «Нет активных поставщиков», пока реальные парсеры включены.
 */
export function isSupplierEnabled(supplier, prefs, links) {
  const s = normalizeSupplier(supplier);
  const key = supplierKey(s);
  const parserKey = parserKeyForNormalized(s);
  const verified = Boolean(parserKey && hasParserAliasEvidence(s, parserKey));
  const flags = isObject(prefs) ? prefs : {};
  const flagFalse = (value) =>
    Object.prototype.hasOwnProperty.call(flags, value) && flags[value] === false;

  // Явное отключение реального парсера — безусловно.
  if (parserKey && flagFalse(parserKey)) return false;
  // Явный false под каноническим ключом записи. Для проверенного парсера
  // канонический ключ — ключ парсера, поэтому CRM Id/Name здесь не учитываются.
  if (flagFalse(key) && !(verified && key !== parserKey)) return false;

  if (!Array.isArray(links)) return true;

  const identities = new Set(supplierIdentityKeys(s).map((value) => normName(value)));
  return links.some((link) => {
    if (!isObject(link)) return false;
    const sameParser = verified && (
      knownParserKey(link.parser) === parserKey || knownParserKey(link.key) === parserKey
    );
    // Отключённая legacy-связка с CRM-псевдонимом не должна убирать реальный
    // парсер: решение принимает флаг самого парсера, а не имя из справочника.
    if (link.enabled === false && !sameParser) return false;
    return supplierIdentityKeys(link).some((value) => identities.has(normName(value)));
  });
}

/** Множество ключей включённых поставщиков из уже собранного списка. */
export function enabledSupplierKeys(prefs, suppliers, links) {
  const result = new Set();
  for (const supplier of Array.isArray(suppliers) ? suppliers : []) {
    if (!hasIdentity(normalizeSupplier(supplier))) continue;
    if (!isSupplierEnabled(supplier, prefs, links)) continue;
    result.add(supplierKey(supplier));
  }
  return result;
}

/**
 * Адаптер справочника CrmFix OData ({ Id, Name }).
 * ВАЖНО: результат используется ТОЛЬКО как Options для поля связки
 * «Поставщик в CrmFix». Это НЕ строки реестра и НЕ парсеры: у записи нет
 * `parser`/`key`, поэтому `mergeSuppliers()` её в каталог не добавит.
 */
export function fromCrmFix(list) {
  return (Array.isArray(list) ? list : [])
    .filter(isObject)
    .map((raw) => {
      const id = text(raw.Id != null ? raw.Id : raw.id);
      const name = text(raw.Name != null ? raw.Name : raw.name || raw.crmfixName || raw.label);
      if (!id && !name) return null;
      return {
        id,
        name,
        crmfixName: text(raw.crmfixName || raw.Name || name),
        source: "crmfix",
        enabled: raw.enabled === undefined ? true : Boolean(raw.enabled)
      };
    })
    .filter(Boolean);
}

/** Адаптер сводки зарегистрированных парсеров (listParsers()). */
export function fromParsers(list) {
  return (Array.isArray(list) ? list : [])
    .filter(isObject)
    .map((raw) => {
      const key = text(raw.key);
      if (!key) return null;
      const label = text(raw.label || raw.name || key);
      const capabilities = isObject(raw.capabilities) ? raw.capabilities : {};
      return {
        key,
        parser: key,
        name: label,
        label,
        crmfixName: text(raw.crmfixName || label),
        origin: text(raw.origin),
        internal: Boolean(raw.internal),
        marketplace:
          raw.marketplace === undefined
            ? Boolean(capabilities.marketplace)
            : Boolean(raw.marketplace),
        source: "parser",
        enabled: raw.enabled === undefined ? true : Boolean(raw.enabled)
      };
    })
    .filter(Boolean);
}

function mergePair(a, b) {
  // Приоритет источников определяет «главную» запись, но для реального
  // парсера главной остаётся его запись: CRM name — лишь псевдоним.
  const aParser = verifiedParserKeyNormalized(a);
  const bParser = verifiedParserKeyNormalized(b);
  let winner = rankOf(b) > rankOf(a) ? b : a;
  let loser = winner === a ? b : a;
  const preferA = Boolean(aParser && (!bParser || (a.source === "parser" && b.source !== "parser")));
  const preferB = Boolean(bParser && (!aParser || (b.source === "parser" && a.source !== "parser")));
  if (preferA && !preferB) {
    winner = a;
    loser = b;
  } else if (preferB && !preferA) {
    winner = b;
    loser = a;
  }
  const merged = { ...winner };

  for (const field of FILLABLE_FIELDS) {
    // Не «одолживаем» CRM Id у проверенного парсера: иначе ключ записи
    // снова станет Id справочника и поломает сопоставление с ключами парсеров.
    if (field === "id" && parserKeyForNormalized(winner) && winner.source === "parser") continue;
    if (!text(merged[field]) && text(loser[field])) merged[field] = loser[field];
  }
  merged.internal = a.internal || b.internal;
  merged.marketplace = a.marketplace || b.marketplace;
  // Отключение пользователя не должно «оживать» при обновлении каталога.
  merged.enabled = a.enabled && b.enabled;
  return merged;
}

function unregister(map, key, index) {
  if (key && map.get(key) === index) map.delete(key);
}

/**
 * Объединить источники. В реестр попадают ТОЛЬКО реальные парсеры: строки
 * справочника CrmFix (`source: "crmfix"`) здесь отбрасываются — они живут в
 * `supplierLinks` как поле связки, а не как карточки поставщиков.
 *
 * Дедуп парсеров: ключ парсера, затем id, затем normName(name) + origin.
 * Разные origin без псевдонима не склеиваются — маркетплейсный парсер
 * остаётся отдельной записью.
 */
export function mergeSuppliers(...arrays) {
  const result = [];
  const byId = new Map();
  const byAlias = new Map();
  const byComposite = new Map();

  for (const array of arrays) {
    if (!Array.isArray(array)) continue;
    for (const raw of array) {
      if (!isObject(raw)) continue;
      // Строка CRM-справочника — это значение поля связки, а не поставщик
      // реестра. Она не должна создавать карточку со звеном «Нет активных…».
      if (normalizeSupplier(raw).source === "crmfix") continue;
      const current = normalizeSupplier(raw);
      if (!hasIdentity(current)) continue;
      const currentAlias = verifiedParserKeyNormalized(current);

      let index = currentAlias && byAlias.has(currentAlias) ? byAlias.get(currentAlias) : -1;
      if (index < 0 && current.id && byId.has(current.id)) index = byId.get(current.id);
      if (index < 0) {
        const found = byComposite.get(compositeKey(current));
        const existing = found === undefined ? null : result[found];
        // Разные id — разные поставщики, даже если Names совпали.
        const sameIdentity =
          existing && (!current.id || !existing.id || existing.id === current.id);
        if (sameIdentity) index = found;
      }

      if (index < 0) {
        index = result.length;
        result.push(current);
      } else {
        const previous = result[index];
        result[index] = mergePair(previous, current);
        unregister(byId, previous.id, index);
        unregister(byAlias, verifiedParserKeyNormalized(previous), index);
        unregister(byComposite, compositeKey(previous), index);
      }

      const stored = result[index];
      if (stored.id) byId.set(stored.id, index);
      const storedAlias = verifiedParserKeyNormalized(stored);
      if (storedAlias) byAlias.set(storedAlias, index);
      byComposite.set(compositeKey(stored), index);
    }
  }
  return result;
}

/**
 * Поиск по name/label/crmfixName/origin/parser (+ key/id как подсказка).
 * По умолчанию выключенные скрыты, внутренние (маркетплейсы) видны.
 */
export function filterSuppliers(list, options = {}) {
  const opts = isObject(options) ? options : {};
  const includeDisabled =
    opts.includeDisabled === undefined ? false : Boolean(opts.includeDisabled);
  const includeInternal = opts.includeInternal === undefined ? true : Boolean(opts.includeInternal);
  const query = normName(opts.query);
  const result = [];

  for (const raw of Array.isArray(list) ? list : []) {
    if (!isObject(raw)) continue;
    const supplier = normalizeSupplier(raw);
    if (!hasIdentity(supplier)) continue;
    if (!includeDisabled && !supplier.enabled) continue;
    if (!includeInternal && supplier.internal) continue;
    if (query) {
      const haystack = [
        supplier.name,
        supplier.label,
        supplier.crmfixName,
        supplier.origin,
        supplier.parser,
        supplier.key,
        supplier.id,
        ...supplierIdentityKeys(supplier)
      ]
        .map(normName)
        .join(" ");
      if (!haystack.includes(query)) continue;
    }
    result.push(supplier);
  }
  return result;
}

/** Вернуть новый массив, изменив только enabled у найденного поставщика. */
export function setSupplierEnabled(list, keyOrId, enabled) {
  const source = Array.isArray(list) ? list : [];
  const wanted = text(keyOrId);
  const wantedNorm = normName(wanted);
  if (!wanted) return source.slice();

  return source.map((raw) => {
    if (!isObject(raw)) return raw;
    const supplier = normalizeSupplier(raw);
    const candidates = [
      supplier.id,
      supplier.key,
      supplier.parser,
      supplier.name,
      supplier.crmfixName,
      supplierKey(supplier),
      ...supplierIdentityKeys(supplier)
    ];
    const matched = candidates.some((candidate) => {
      const value = text(candidate);
      return value === wanted || (wantedNorm && normName(value) === wantedNorm);
    });
    return matched ? { ...raw, enabled: Boolean(enabled) } : raw;
  });
}
