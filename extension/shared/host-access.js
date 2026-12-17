/**
 * Домены поставщиков, доступ к которым выдаётся по требованию.
 *
 * Вместо девяти постоянных `host_permissions` в манифесте остаются только
 * CrmFix и локальный API; сайты поставщиков перечислены в
 * `optional_host_permissions`. Разрешение запрашивается со страницы настроек
 * (жест пользователя) при включении поставщика, а парсер без доступа
 * возвращает понятную ошибку вместо сетевого сбоя.
 */

export const SUPPLIER_HOSTS = Object.freeze([
  { label: "Moba", pattern: "https://*.moba.ru/*" },
  { label: "Liberti", pattern: "https://liberti.ru/*" },
  { label: "Liberti (поддомены)", pattern: "https://*.liberti.ru/*" },
  { label: "MLService", pattern: "https://mlservice.pro/*" },
  { label: "PartsDirect", pattern: "https://www.partsdirect.ru/*" },
  { label: "PartsDirect (без www)", pattern: "https://partsdirect.ru/*" },
  { label: "Remag", pattern: "https://remag-opt.ru/*" },
  { label: "Remag (поддомены)", pattern: "https://*.remag-opt.ru/*" }
]);

function hostOf(origin) {
  try {
    return new URL(String(origin || "")).hostname.toLowerCase();
  } catch (_) {
    return "";
  }
}

/** Паттерн разрешения для адреса парсера: точный хост или wildcard. */
export function originPatternFor(origin) {
  const host = hostOf(origin);
  if (!host) return "";
  const exact = SUPPLIER_HOSTS.find((item) => {
    const patternHost = item.pattern.replace(/^https:\/\//, "").replace(/\/\*$/, "");
    return !patternHost.startsWith("*.") && patternHost === host;
  });
  if (exact) return exact.pattern;
  // Поддомен (например novosibirsk.moba.ru) закрывает wildcard-правило.
  const wildcard = SUPPLIER_HOSTS.find((item) => {
    const patternHost = item.pattern.replace(/^https:\/\//, "").replace(/\/\*$/, "");
    if (!patternHost.startsWith("*.")) return false;
    const base = patternHost.slice(2);
    return host === base || host.endsWith(`.${base}`);
  });
  return wildcard ? wildcard.pattern : "";
}

/** Текст ошибки, когда доступ к сайту не выдан. */
export function missingAccessText(origin) {
  const host = hostOf(origin);
  return host
    ? `Нет доступа к сайту ${host}. Откройте настройки CFMod → «Доступ к сайтам» и выдайте разрешение.`
    : "Нет доступа к сайту поставщика. Откройте настройки CFMod → «Доступ к сайтам».";
}
