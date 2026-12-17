// Загрузчик модулей поставщиков.
//
// Контракт один для всех: ключ, происхождение, возможности и обязательные
// методы. Ошибка одного модуля не мешает остальным: он попадает в failed,
// а реестр продолжает работать. Никаких chrome.* — слой остаётся чистым.

export const PARSER_API_VERSION = 1;

const KEY_RE = /^[a-z][a-z0-9-]{1,31}$/;

const REQUIRED_METHODS = Object.freeze([
  ["auth", "isAuthorized"],
  ["orders", "list"],
  ["offers", "search"],
  ["cart", "get"],
  ["warehouses", "list"],
  ["checkout", "url"]
]);

// host-операции живут в host.js и могут не иметь функции в модуле:
// mlservice отдаёт корзину и склад через вкладку (cart.host/warehouses.hostSet).
const HOST_METHODS = Object.freeze([
  ["cart", "add", "host"],
  ["cart", "remove", "host"],
  ["cart", "setQty", "host"]
]);

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function methodAt(parser, group, method) {
  const holder = parser && parser[group];
  if (!isObject(holder)) return null;
  return typeof holder[method] === "function" ? holder[method] : null;
}

/**
 * Проверка модуля поставщика. Возвращает отчёт, а не бросает исключение:
 * загрузчик сам решает, изолировать модуль или нет.
 * @returns {{ok:boolean, errors:string[], warnings:string[]}}
 */
export function validateParser(parser) {
  const errors = [];
  const warnings = [];

  if (!isObject(parser)) {
    return { ok: false, errors: ["модуль должен быть объектом"], warnings };
  }
  if (typeof parser.key !== "string" || !KEY_RE.test(parser.key)) {
    errors.push("key: ожидается стабильный идентификатор [a-z][a-z0-9-]{1,31}");
  }
  for (const field of ["label", "crmfixName"]) {
    if (typeof parser[field] !== "string" || parser[field].trim() === "") {
      errors.push(`${field}: непустая строка обязательна`);
    }
  }
  if (typeof parser.origin !== "string" || !/^https?:\/\//i.test(parser.origin)) {
    errors.push("origin: абсолютный http(s)-адрес обязателен");
  }
  if (!isObject(parser.capabilities)) errors.push("capabilities: объект обязателен");

  for (const [group, method] of REQUIRED_METHODS) {
    if (!methodAt(parser, group, method)) errors.push(`${group}.${method}: функция обязательна`);
  }

  for (const [group, method, flag] of HOST_METHODS) {
    const holder = parser[group];
    if (methodAt(parser, group, method)) continue;
    if (isObject(holder) && holder[flag] === true) continue;
    if (methodAt(parser, group, method) == null && REQUIRED_METHODS.some(([g, m]) => g === group && m === method)) continue;
    errors.push(`${group}.${method}: функция или ${group}.${flag}: true обязательны`);
  }

  const optional = [
    ["auth", "login"],
    ["warehouses", "set"],
    ["checkout", "prepare"],
    ["checkout", "place"]
  ];
  for (const [group, method] of optional) {
    const holder = parser[group];
    if (isObject(holder) && holder[method] != null && typeof holder[method] !== "function") {
      errors.push(`${group}.${method}: если задан, должен быть функцией`);
    }
  }

  if (parser.api != null && parser.api !== PARSER_API_VERSION) {
    errors.push(`api: поддерживается только версия ${PARSER_API_VERSION}`);
  }

  return { ok: errors.length === 0, errors, warnings };
}

/** Проверенный модуль. Бросает только на этапе загрузки, не в рантайме. */
export function defineParser(parser) {
  const report = validateParser(parser);
  if (!report.ok) {
    throw new TypeError(`Некорректный модуль поставщика: ${report.errors.join("; ")}`);
  }
  return parser;
}

function unwrapModule(entry) {
  if (entry && isObject(entry.default)) return entry.default;
  if (entry && isObject(entry.parser)) return entry.parser;
  return entry;
}

/**
 * Собрать реестр из массива модулей или ES-модулей ({default}).
 * Дубликаты и невалидные модули не прерывают загрузку.
 */
export function createParserRegistry(entries = [], { onError = null } = {}) {
  const byKey = new Map();
  const failed = [];

  for (const entry of entries) {
    const parser = unwrapModule(entry);
    const key = parser && typeof parser.key === "string" ? parser.key : "(без ключа)";
    try {
      const report = validateParser(parser);
      if (!report.ok) throw new Error(report.errors.join("; "));
      if (byKey.has(parser.key)) throw new Error(`дубликат ключа «${parser.key}»`);
      byKey.set(parser.key, parser);
    } catch (err) {
      const error = String((err && err.message) || err);
      failed.push(Object.freeze({ key, error }));
      if (typeof onError === "function") {
        try {
          onError({ key, error });
        } catch (_) {
          /* диагностика не должна ломать загрузку */
        }
      }
    }
  }

  return Object.freeze({
    list: () => [...byKey.values()],
    keys: () => [...byKey.keys()],
    get: (key) => byKey.get(String(key || "")) || null,
    has: (key) => byKey.has(String(key || "")),
    get size() {
      return byKey.size;
    },
    failed: () => failed.slice()
  });
}
