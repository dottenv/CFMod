// Контракт модуля ядра CFMod.
//
// Модуль — это изолированная единица: собственный id, версия, зависимости и
// setup(ctx). Всё, что модулю нужно снаружи, приходит через ctx: хранилище,
// память, события, логгер и require() только для объявленных зависимостей.

export const MODULE_API_VERSION = 1;

const ID_RE = /^[a-z][a-z0-9-]{1,31}$/;
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Проверка описания модуля. Возвращает отчёт, не бросает.
 * @returns {{ok:boolean, errors:string[]}}
 */
export function validateModule(spec) {
  const errors = [];
  if (!isPlainObject(spec)) return { ok: false, errors: ["описание модуля должно быть объектом"] };

  if (typeof spec.id !== "string" || !ID_RE.test(spec.id)) {
    errors.push("id: ожидается [a-z][a-z0-9-]{1,31}");
  }
  if (typeof spec.version !== "string" || !VERSION_RE.test(spec.version)) {
    errors.push("version: ожидается SemVer, например 2.0.0");
  }
  if (typeof spec.label !== "string" || spec.label.trim() === "") {
    errors.push("label: непустая строка обязательна");
  }
  if (spec.api != null && spec.api !== MODULE_API_VERSION) {
    errors.push(`api: поддерживается только версия ${MODULE_API_VERSION}`);
  }
  if (spec.dependsOn != null) {
    if (!Array.isArray(spec.dependsOn) || spec.dependsOn.some((id) => typeof id !== "string")) {
      errors.push("dependsOn: массив идентификаторов");
    } else if (spec.dependsOn.includes(spec.id)) {
      errors.push("dependsOn: модуль не может зависеть от себя");
    }
  }
  if (typeof spec.setup !== "function") {
    errors.push("setup(ctx): функция обязательна");
  }
  if (spec.legacyKeys != null && !isPlainObject(spec.legacyKeys)) {
    errors.push("legacyKeys: объект «логический ключ → старый ключ»");
  }
  return { ok: errors.length === 0, errors };
}

/** Проверенное и замороженное описание модуля. Ошибки — только при загрузке. */
export function defineModule(spec) {
  const report = validateModule(spec);
  if (!report.ok) {
    throw new TypeError(`Некорректный модуль: ${report.errors.join("; ")}`);
  }
  return Object.freeze({
    ...spec,
    api: MODULE_API_VERSION,
    dependsOn: Object.freeze([...(spec.dependsOn || [])]),
    legacyKeys: Object.freeze({ ...(spec.legacyKeys || {}) })
  });
}
