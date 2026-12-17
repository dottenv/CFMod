// Вкладки поставщиков: удержание сессий вместо автологина.
//
// Антибот не даёт логиниться автоматически, поэтому расширение работает иначе:
//   • если вкладки поставщика нет — открываем её в фоне;
//   • дубли одной и той же вкладки закрываем: держим ровно одну на поставщика;
//   • складываем вкладки в свёрнутую группу Chrome, чтобы не мешали;
//   • периодически перезагружаем НЕАКТИВНЫЕ вкладки, чтобы сайт продлевал
//     сессию своим собственным трафиком.
//
// Модуль чистый: никаких chrome.*, сети и таймеров. Логика планирования
// (какие вкладки открыть/закрыть/перезагрузить/сгруппировать) вынесена сюда,
// чтобы её можно было покрыть тестами без браузера. Chrome API трогает
// background/suppliers.js.

/** Имя будильника, который периодически обновляет сессии поставщиков. */
export const KEEPALIVE_ALARM = "cfmod-supplier-tabs";

/** Заголовок и цвет свёрнутой группы вкладок поставщиков в Chrome. */
export const SUPPLIER_GROUP_TITLE = "Поставщики";
export const SUPPLIER_GROUP_COLOR = "cyan";

/** Интервал обновления сессий по умолчанию, минуты. */
export const DEFAULT_KEEPALIVE_MINUTES = 10;

/**
 * Предохранитель: сколько минут не открывать вкладку сайта повторно, если её
 * уже пытались открыть, а вкладка так и не появилась.
 *
 * Без него сайт, который уводит вкладку на чужой домен (логин, антибот,
 * заглушка провайдера), выглядел как «вкладки нет» — и каждый цикл открывал
 * ещё одну. Теперь попытка запоминается, и следующий проход её уважает.
 */
export const REOPEN_GUARD_MINUTES = 15;

/** Минимальный и максимальный интервал, минуты. */
export const MIN_KEEPALIVE_MINUTES = 1;
export const MAX_KEEPALIVE_MINUTES = 1440;

/** Настройки удержания вкладок с безопасными значениями по умолчанию. */
export function normalizeKeepAlive(settings) {
  const source = settings && typeof settings === "object" ? settings : {};
  const enabled = source.supplierKeepAlive !== false;
  const raw = Number(source.supplierKeepAliveMinutes);
  const minutes = Number.isFinite(raw) && raw > 0
    ? Math.min(Math.max(Math.round(raw), MIN_KEEPALIVE_MINUTES), MAX_KEEPALIVE_MINUTES)
    : DEFAULT_KEEPALIVE_MINUTES;
  return { enabled, minutes };
}

/** origin вида https://host без пути; "" для невалидных/не http(s) адресов. */
export function originOf(url) {
  try {
    const parsed = new URL(String(url || ""));
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    return parsed.origin;
  } catch (_) {
    return "";
  }
}

/**
 * Ключ вкладки поставщика: origin без ведущего `www.`.
 * Сайты редиректят partsdirect.ru ↔ www.partsdirect.ru, и без нормализации
 * расширение каждый цикл открывало ещё одну «недостающую» вкладку.
 */
export function originKey(url) {
  const origin = originOf(url);
  if (!origin) return "";
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    return `${parsed.protocol}//${host}${parsed.port ? `:${parsed.port}` : ""}`;
  } catch (_) {
    return origin;
  }
}

/**
 * Многозвенные публичные суффиксы: для них регистрируемый домен — три метки,
 * иначе `shop.example.co.uk` схлопнулся бы до `co.uk` и склеил разных
 * поставщиков.
 */
const MULTI_PART_SUFFIXES = new Set([
  "co.uk", "org.uk", "ac.uk", "com.br", "com.tr", "co.jp", "com.au", "co.kr",
  "com.cn", "co.in", "com.ua", "co.nz", "com.sg", "com.mx", "com.pl", "com.es",
  "com.ar", "com.co", "co.il", "com.hk"
]);

/**
 * Ключ сайта для сопоставления вкладок с поставщиком: без протокола, порта и
 * `www.`, приведённый к регистрируемому домену (`novosibirsk.moba.ru` →
 * `moba.ru`).
 *
 * Сравнивать только origin нельзя: сайт уводит вкладку на вход/городской
 * поддомен или на https, и тогда «вкладки нет» — расширение открывало ещё одну
 * вкладку каждый цикл, и они плодились бесконечно.
 */
export function siteKey(url) {
  const origin = originOf(url);
  if (!origin) return "";
  let host = "";
  try {
    host = new URL(origin).hostname.toLowerCase();
  } catch (_) {
    return "";
  }
  host = host.replace(/^www\./, "");
  if (!host) return "";
  // IP-адреса (IPv4 и IPv6) не режем по точкам.
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":")) return host;
  const parts = host.split(".").filter(Boolean);
  if (parts.length <= 2) return parts.join(".");
  const tail2 = parts.slice(-2).join(".");
  if (MULTI_PART_SUFFIXES.has(tail2)) return parts.slice(-3).join(".");
  return tail2;
}

/**
 * Уникальные цели (по origin) из связок поставщиков.
 * Берём только включённые связки с валидным http(s)-адресом.
 */
export function supplierTargets(links) {
  const seen = new Set();
  const out = [];
  for (const link of Array.isArray(links) ? links : []) {
    if (!link || link.enabled === false) continue;
    const origin = originOf(link.origin);
    const key = originKey(origin);
    if (!origin || !key || seen.has(key)) continue;
    seen.add(key);
    out.push({
      parser: String(link.parser || ""),
      label: String(link.label || link.name || link.parser || origin),
      origin
    });
  }
  return out;
}

/**
 * Вкладки того же сайта, что и заданный origin: без учёта `www.`, протокола и
 * поддомена (сайт сам редиректит на город/вход и на https).
 */
export function tabsForOrigin(tabs, origin) {
  const target = siteKey(origin);
  if (!target) return [];
  return (Array.isArray(tabs) ? tabs : []).filter((tab) => {
    if (!tab || tab.id == null) return false;
    const key = siteKey(tab.url) || siteKey(tab.pendingUrl);
    return key === target;
  });
}

/**
 * Что сделать с вкладками на текущем шаге.
 * @returns {{ open: object[], close: number[], unpin: number[], reload: number[], group: number[] }}
 *   open   — цели, для которых вкладки нет;
 *   close  — лишние дубли (на поставщика оставляем одну вкладку);
 *   unpin  — id закреплённых вкладок: закреплённые Chrome не даёт группировать;
 *   reload — id неактивных вкладок для обновления сессии;
 *   group  — id неактивных вкладок, которые нужно сложить в свёрнутую группу.
 * Активную вкладку (ту, что пользователь сейчас смотрит) не перезагружаем,
 * не закрываем, не снимаем с закрепления и не прячем в свёрнутую группу.
 */
export function planTabActions(tabs, targets, options = {}) {
  const list = Array.isArray(tabs) ? tabs : [];
  const source = options && typeof options === "object" ? options : {};
  const attempts = source.attempts && typeof source.attempts === "object" ? source.attempts : {};
  const nowAt = Number.isFinite(source.now) ? source.now : Date.now();
  const guardMs = Number.isFinite(source.guardMs) ? source.guardMs : REOPEN_GUARD_MINUTES * 60_000;
  const open = [];
  const close = [];
  const unpin = [];
  const reload = [];
  const group = [];
  const matched = [];
  const guarded = [];
  const seen = new Set();

  for (const target of Array.isArray(targets) ? targets : []) {
    const origin = originOf(target && target.origin);
    const key = siteKey(origin);
    if (!origin || !key || seen.has(key)) continue;
    seen.add(key);

    const matches = tabsForOrigin(list, origin);
    if (!matches.length) {
      // Предохранитель: сайт недавно открывали, а вкладка не совпала с целью.
      // Повторное открытие — только после окна ожидания.
      const lastAttempt = Number(attempts[key]);
      if (Number.isFinite(lastAttempt) && lastAttempt > 0 && nowAt - lastAttempt < guardMs) {
        guarded.push({ parser: target.parser || "", label: target.label || "", origin, attemptedAt: lastAttempt });
        continue;
      }
      open.push({ parser: target.parser || "", label: target.label || "", origin });
      continue;
    }
    matched.push(key);

    // Активные вкладки в разных окнах не закрываем: пользователь может
    // работать сразу в двух. Остальные дубли удаляем.
    const actives = matches.filter((t) => t.active);
    const keep = actives.length
      ? actives
      : [matches.find((t) => t.pinned) || matches[0]];
    const keepIds = new Set(keep.map((t) => t.id));
    for (const tab of matches) {
      if (!keepIds.has(tab.id) && !tab.active) close.push(tab.id);
    }
    for (const tab of keep) {
      // Активную вкладку не трогаем вообще: её нельзя сворачивать в группу,
      // и пользователь как раз работает в ней.
      if (tab.active) continue;
      if (tab.pinned) unpin.push(tab.id);
      if (tab.status !== "loading") reload.push(tab.id);
      group.push(tab.id);
    }
  }

  return { open, close, unpin, reload, group, matched, guarded };
}

/**
 * id осиротевших вкладок: вкладка лежит в группе поставщиков, но её сайта
 * больше нет среди целей (поставщика отключили, адрес сменили).
 *
 * Без уборки такие вкладки остаются висеть навсегда: держать сессию
 * отключённого поставщика незачем, а группу они засоряют.
 * Активную вкладку не закрываем — в ней может работать пользователь.
 */
export function orphanTabIds(tabs, targets, groupIds) {
  const groups = new Set((Array.isArray(groupIds) ? groupIds : []).filter((id) => Number.isInteger(id) && id >= 0));
  if (!groups.size) return [];
  const keys = new Set(
    (Array.isArray(targets) ? targets : [])
      .map((target) => siteKey(target && target.origin))
      .filter(Boolean)
  );
  const orphans = [];
  for (const tab of Array.isArray(tabs) ? tabs : []) {
    if (!tab || tab.id == null || tab.active) continue;
    if (!groups.has(Number(tab.groupId))) continue;
    const key = siteKey(tab.url) || siteKey(tab.pendingUrl);
    if (!key || keys.has(key)) continue;
    orphans.push(tab.id);
  }
  return orphans;
}

/**
 * Решение по группировке для каждого окна.
 * @returns {{ windowId: number, tabIds: number[], groupId: number|null }[]}
 *   groupId — существующая группа, к которой нужно присоединить вкладки,
 *   либо null — группы ещё нет и её надо создать.
 *
 * Раньше группа пересоздавалась на каждом цикле: если среди вкладок окна была
 * хоть одна не в группе (только что открытая вкладка, вкладка вне группы),
 * вызывался `chrome.tabs.group` без `groupId`, а он всегда создаёт НОВУЮ
 * группу. Старая оставалась с остальными вкладками, и групп становилось всё
 * больше. Теперь берём группу большинства и присоединяем к ней.
 */
export function groupPlan(entries) {
  const byWindow = new Map();
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || entry.id == null || entry.windowId == null) continue;
    if (!byWindow.has(entry.windowId)) byWindow.set(entry.windowId, []);
    byWindow.get(entry.windowId).push(entry);
  }

  const plan = [];
  for (const [windowId, tabs] of byWindow) {
    const tabIds = [...new Set(tabs.map((tab) => tab.id).filter((id) => id != null))];
    if (!tabIds.length) continue;
    const counts = new Map();
    for (const tab of tabs) {
      const id = Number(tab.groupId);
      if (!Number.isInteger(id) || id < 0) continue;
      counts.set(id, (counts.get(id) || 0) + 1);
    }
    let groupId = null;
    let best = 0;
    for (const [id, count] of [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])) {
      if (count > best) {
        groupId = id;
        best = count;
      }
    }
    plan.push({ windowId, tabIds, groupId });
  }
  return plan;
}
