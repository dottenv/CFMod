// Прайс-лист CrmFix для «Коммерческого предложения» в «Маркете».
//
// Модель ищется по части названия в /odata/models (регистр не важен: OData
// здесь чувствителен к регистру, поэтому используем tolower). Категория
// прайса берётся из текущего СЦ (PriceCategoryId), услуги — /api/prices.
// Для Apple это потолок цены: поднять выше прайса нельзя, только дать скидку.
// Если модель не найдена, ищем по ВСЕМУ прайс-листу СЦ (кэш на 10 минут).

import { API, odata, odataAll, odataString } from "./crmfix-api.js";
import { normName } from "../shared/reconcile.js";

/** Apple или Android по названию модели. */
export function platformOfModel(name) {
  const value = String(name || "");
  return /iphone|ipad|ipod|apple|macbook|watch|airpods/i.test(value) ? "apple" : "android";
}

// Русские названия брендов и лишние слова, которые мешают поиску.
// Без \b: в JS граница слова считается только для ASCII, кириллица её не даёт.
const MODEL_ALIASES = Object.freeze([
  [/айфон/gi, "iphone"],
  [/айпад/gi, "ipad"],
  [/эпл/gi, "apple"],
  [/самсунг/gi, "samsung"],
  [/сяоми|ксиоми/gi, "xiaomi"],
  [/редми/gi, "redmi"],
  [/хуавей/gi, "huawei"],
  [/хонор/gi, "honor"],
  [/макбук/gi, "macbook"]
]);

/** Нормализация модельного запроса: ё→е, бренд-алиасы, без лишних слов. */
export function normalizeModelQuery(value) {
  let text = String(value ?? "").toLocaleLowerCase("ru-RU").replace(/ё/g, "е");
  for (const [pattern, replacement] of MODEL_ALIASES) text = text.replace(pattern, replacement);
  text = text
    .replace(/^(apple|samsung|xiaomi|huawei|honor|realme|oppo|vivo|oneplus)\s+(?=\S)/i, (m) => m)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text;
}

/** Слова запроса: каждый токен длиннее 1 символа должен найтись в названии. */
function queryTokens(query) {
  return normalizeModelQuery(query).split(" ").filter((token) => token.length > 1);
}

/** Чем больше, тем лучше: точное имя модели важнее частичного совпадения. */
export function modelMatchScore(name, query) {
  const model = normName(name);
  const q = normalizeModelQuery(query);
  if (!model || !q) return 0;
  const tokens = queryTokens(q);
  if (!tokens.every((token) => model.includes(token))) return 0;
  let score = tokens.reduce((sum, token) => sum + (model.includes(token) ? 10 : 0), 0);
  if (model === q) score += 100;
  else if (model.startsWith(q)) score += 50;
  else if (model.endsWith(q)) score += 30;
  else if (model.includes(q)) score += 10;
  // Короткое имя ближе к запросу: «iPhone 13» лучше «iPhone 13 Pro Max».
  score -= Math.min(20, Math.max(0, model.length - q.length) / 5);
  return score;
}

/** Первая модель по запросу; точное совпадение важнее частичного. */
export async function findModelByName(token, query, { odataAllImpl = odataAll } = {}) {
  const q = normalizeModelQuery(query);
  if (!token || !q) return null;
  const rows = await odataAllImpl(token, "/odata/models", {
    select: "Id,Name,IsGroup,ParentId",
    filter: `Deleted eq false and IsGroup eq false and contains(tolower(Name),${odataString(q)})`,
    orderby: "Name asc"
  });
  const scored = (Array.isArray(rows) ? rows : [])
    .filter((row) => row && row.Id && row.Name)
    .map((row) => ({ row, score: modelMatchScore(row.Name, q) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);
  return scored.length ? scored[0].row : null;
}

/** Категория прайса текущего СЦ: именно её показывает кнопка «Прайс-лист». */
export async function priceCategoryForServiceCenter(token, serviceCenterId, { odataImpl = odata } = {}) {
  if (!token || !serviceCenterId) return "";
  const sc = await odataImpl(
    token,
    `/odata/servicecenters/${encodeURIComponent(serviceCenterId)}?$select=PriceCategoryId`
  );
  return String((sc && sc.PriceCategoryId) || "");
}

function priceUrl({ modelId = "", modelGroupId = "", priceCategoryId, serviceCenterId }) {
  const params = new URLSearchParams({
    modelGroupId,
    modelId,
    priceCategoryId,
    serviceCenterId,
    isSale: "false"
  });
  return `${API}/api/prices?${params.toString()}`;
}

function normalizeService(item) {
  return {
    id: String(item.id || ""),
    serviceId: String(item.serviceId || ""),
    modelId: String(item.modelId || ""),
    modelName: String(item.modelName || ""),
    name: String(item.serviceName || "").trim(),
    price: Number(item.price) || 0,
    cityPrice: Number(item.cityPrice) || 0,
    categoryPrice: Number(item.categoryPrice) || 0,
    partCost: Number(item.partCost) || 0,
    warranty: Number(item.warranty) || 0
  };
}

/**
 * Полный прайс-лист СЦ с кэшем в памяти service worker.
 * 30 тысяч строк загружаются один раз на 10 минут, а не на каждый поиск.
 */
const FULL_PRICE_TTL_MS = 10 * 60 * 1000;
const fullPriceCache = new Map();

export async function fullPriceList({
  token,
  serviceCenterId,
  priceCategoryId,
  fetchImpl = globalThis.fetch,
  now = Date.now
} = {}) {
  const key = `${serviceCenterId}|${priceCategoryId}`;
  const cached = fullPriceCache.get(key);
  if (cached && now() - cached.at < FULL_PRICE_TTL_MS) return cached.services;

  const response = await fetchImpl(priceUrl({ priceCategoryId, serviceCenterId }), {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }
  });
  if (!response || !response.ok) throw new Error(`Прайс-лист недоступен (${(response && response.status) || 0}).`);
  const data = await response.json().catch(() => null);
  const services = (Array.isArray(data) ? data : []).map(normalizeService).filter((item) => item.name);
  fullPriceCache.set(key, { at: now(), services });
  return services;
}

/**
 * Мягкое совпадение слова: точное вхождение или общий префикс без последней
 * буквы («дисплей» ↔ «дисплея», «аккумулятор» ↔ «аккумулятора»).
 */
export function tokenMatches(haystack, token) {
  if (haystack.includes(token)) return true;
  if (token.length < 4) return false;
  const stem = token.slice(0, -1);
  return haystack.split(" ").some((word) => word.startsWith(stem));
}

/** Поиск услуг по всему прайсу: все слова запроса должны найтись. */
export function searchServices(services, query, limit = 40) {
  const tokens = queryTokens(query);
  if (!tokens.length) return [];
  const out = [];
  for (const service of Array.isArray(services) ? services : []) {
    const haystack = normName(`${service.name} ${service.modelName}`);
    if (!tokens.every((token) => tokenMatches(haystack, token))) continue;
    out.push(service);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Услуги и цены для модели. Если модель не найдена, возвращает совпадения
 * по всему прайс-листу с названием модели у каждой услуги.
 */
export async function listModelPrices({
  token,
  serviceCenterId,
  modelQuery,
  fetchImpl,
  odataImpl = odata,
  odataAllImpl = odataAll,
  now = Date.now
} = {}) {
  const model = await findModelByName(token, modelQuery, { odataAllImpl });
  const priceCategoryId = await priceCategoryForServiceCenter(token, serviceCenterId, { odataImpl });
  if (!priceCategoryId) return { ok: false, error: "У СЦ не настроена категория прайса." };

  if (!model) {
    if (typeof fetchImpl !== "function") {
      return { ok: false, error: "Модель не найдена. Уточните название." };
    }
    // Модель не нашлась: идём по всему прайсу, чтобы запрос «аккумулятор
    // iphone» всё равно дал результат.
    try {
      const all = await fullPriceList({ token, serviceCenterId, priceCategoryId, fetchImpl, now });
      const found = searchServices(all, modelQuery, 60);
      if (!found.length) {
        return { ok: false, error: "Модель не найдена. Уточните название." };
      }
      return { ok: true, model: null, platform: "", services: [], matches: found };
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error) };
    }
  }

  const response = await fetchImpl(priceUrl({
    modelId: model.Id,
    priceCategoryId,
    serviceCenterId
  }), {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }
  });
  if (!response || !response.ok) {
    return { ok: false, error: `Прайс-лист недоступен (${(response && response.status) || 0}).` };
  }
  const data = await response.json().catch(() => null);
  const services = (Array.isArray(data) ? data : [])
    .map(normalizeService)
    .filter((item) => item.name && item.price > 0);

  return {
    ok: true,
    platform: platformOfModel(model.Name),
    model: { id: String(model.Id), name: String(model.Name) },
    services,
    matches: []
  };
}
