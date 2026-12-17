// Общие, НЕ привязанные к поставщику утилиты парсеров.
// Никаких селекторов, endpoints и названий сайтов — только работа с сетью,
// HTML, деньгами, количеством, изображениями и формами входа.
//
// Site-специфичные части живут в ./moba.js, ./liberti.js, ./partsdirect.js и
// ./mlservice.js. Этот модуль imports-безопасен в Node (chrome/DOMParser не
// трогаются на верхнем уровне).

import { parseDmyToUtc as parseDmyToUtcImpl } from "../../shared/reconcile.js";

export { parseDmyToUtcImpl as parseDmyToUtc };

/** Некоторые сайты кладут вложенные объекты в виде JSON-строки. */
export function jsonObject(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch (_) {
    return null;
  }
}

const ID_KEYS = [
  "productId", "product_id", "basketItemId", "cartItemId", "itemId",
  "id", "offerId", "offer_id", "variantId", "variant_id",
  "firstVariantId", "first_variant_id"
];
const NESTED_ID_KEYS = ["product", "offer", "variant", "data"];

/**
 * Достаём настоящий id из любого известного представления. Пустая строка,
 * нулевое число и undefined — отсутствие id, а не валидное значение: раньше
 * `offer.productId ?? offer.id` пропускал "" дальше и ломал добавление в корзину.
 * Работает и с целым offer, и с отдельным полем; вложенные объекты обходим
 * по явно перечисленным ключам, чтобы не подобрать случайный id из метаданных.
 */
export function idOf(value, seen) {
  if (value == null) return null;
  if (typeof value === "number") return Number.isFinite(value) && value !== 0 ? value : null;
  if (typeof value === "string") {
    const s = value.trim();
    return s && s !== "0" ? s : null;
  }
  if (typeof value !== "object") return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = idOf(item, seen);
      if (found != null) return found;
    }
    return null;
  }
  const visited = seen || new Set();
  if (visited.has(value)) return null;
  visited.add(value);
  for (const key of ID_KEYS) {
    const found = idOf(value[key], visited);
    if (found != null) return found;
  }
  for (const key of NESTED_ID_KEYS) {
    const found = idOf(value[key], visited);
    if (found != null) return found;
  }
  return null;
}

/**
 * Явный логический признак (boolean, 0/1, строковые true/false/да/нет).
 * Возвращает null, если значение не является флагом: так парсеры не выдумывают
 * «в наличии» там, где сайт ничего не сообщил.
 */
export function flagOf(value) {
  if (typeof value === "boolean") return value;
  if (value === 0 || value === 1) return Boolean(value);
  if (typeof value === "string") {
    const s = value.trim().toLowerCase();
    if (s === "false" || s === "0" || s === "no" || s === "нет") return false;
    if (s === "true" || s === "1" || s === "yes" || s === "да") return true;
  }
  return null;
}

/** Конечное число или null. Булевы флаги не являются остатком. */
export function numOrNull(value) {
  if (value == null || value === "" || typeof value === "boolean") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Отменённые/возвращённые заказы не должны попадать в сверку — иначе
 * расширение предлагает оприходовать позиции, которых поставщик не пришлёт.
 */
const CANCELLED_RE = /отмен[её]н|отмена|аннулирован|отказ|cancel(?:l?ed)?|refunded|returned|возврат|deleted/i;

export function orderStatus(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

export function isCancelled(value) {
  return CANCELLED_RE.test(orderStatus(value));
}

export function money(text) {
  return Number(String(text || "").replace(/[^\d]/g, "")) || 0;
}

export function qtyFrom(text) {
  const m = String(text || "").replace(/\u00a0/g, " ").match(/(\d+)\s*шт/);
  return m ? Number(m[1]) || 1 : 1;
}

export function parseHtml(html) {
  // DOMParser создаёт инертный документ, но Chrome всё равно пишет в ошибки
  // расширения CSP-нарушения из-за inline-обработчиков в чужой разметке.
  const clean = String(html || "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  return new DOMParser().parseFromString(clean, "text/html");
}

export async function getPage(url, label) {
  const res = await fetch(url, { credentials: "include", redirect: "follow" });
  if (!res.ok) throw new Error(`${label}: HTTP ${res.status}`);
  const html = await res.text();

  // Форму входа узнаём по полю пароля — это работает и когда сайт отдаёт
  // страницу логина прямо по адресу личного кабинета, без редиректа.
  const looksLikeLogin =
    /<input[^>]+type\s*=\s*["']?password/i.test(html) ||
    /<input[^>]+name\s*=\s*["']?(USER_LOGIN|USER_PASSWORD|PASSWORD|AUTH_FORM)["']?/i.test(html) ||
    /\/login|авторизац|войти в личный кабинет/i.test(res.url || "");

  return { html, looksLikeLogin, url: res.url || url };
}

/** JSON API (для сайтов вроде mlservice.pro, где NEXT.js отдаёт пустую вёрстку). */
export async function getJson(url, label) {
  const res = await fetch(url, {
    credentials: "include",
    redirect: "follow",
    headers: { Accept: "application/json" }
  });
  if (res.status === 401 || res.status === 403) {
    throw new Error(`${label}: сессия истекла. Войдите в личный кабинет на ${safeOrigin(url)}.`);
  }
  if (!res.ok) throw new Error(`${label}: HTTP ${res.status}`);
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (_) {
    throw new Error(`${label}: сайт вернул не JSON.`);
  }
}

function safeOrigin(url) {
  try {
    return new URL(url).origin;
  } catch (_) {
    return String(url || "");
  }
}

/**
 * Сайты по-разному называют склад у позиции корзины. Собираем все частые
 * варианты в единые поля, чтобы UI мог подписать строку складом.
 */
export function warehouseOf(raw) {
  if (!raw || typeof raw !== "object") return {};
  const nested = [raw.warehouse, raw.store, raw.storage, raw.stock, raw.filial, raw.basket?.warehouse];
  let warehouseId = raw.warehouseId ?? raw.storeId ?? raw.storageId ?? null;
  let warehouseName = raw.warehouseName ?? raw.storeName ?? raw.storageName ?? "";
  for (const value of nested) {
    if (!value || typeof value !== "object") continue;
    if (warehouseId == null) warehouseId = value.id ?? value.warehouseId ?? value.storeId ?? null;
    if (!warehouseName) warehouseName = value.name ?? value.label ?? value.title ?? value.address ?? "";
  }
  return {
    warehouseId: warehouseId ?? null,
    warehouseName: String(warehouseName || "").trim()
  };
}

export function formatDmy(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()}`;
}

export async function mapLimit(list, limit, worker) {
  const out = new Array(list.length);
  let next = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(limit, list.length)) }, async () => {
    while (true) {
      const i = next++;
      if (i >= list.length) return;
      out[i] = await worker(list[i], i);
    }
  });
  await Promise.all(runners);
  return out;
}

export function itemOf(node, selectors, attr) {
  for (const sel of selectors) {
    const el = node && node.querySelector ? node.querySelector(sel) : null;
    if (el) return attr ? el.getAttribute(attr) : el.textContent;
  }
  return null;
}

/** Достаём JSON-объект из inline-<script> по маркеру (скобки считаем вручную). */
export function extractEmbeddedJson(html, marker) {
  const src = String(html || "");
  const start = src.indexOf(marker);
  if (start < 0) return null;
  // Маркер может уже содержать открывающую скобку (например,
  // `payload: {"products"`). В таком случае начинаем от неё, иначе первой
  // найденной скобкой станет первый товар внутри массива.
  const markerBrace = marker.indexOf("{");
  const searchFrom = markerBrace >= 0 ? start + markerBrace : start + marker.length;
  const from = src.indexOf("{", searchFrom);
  if (from < 0) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = from; i < src.length; i += 1) {
    const ch = src[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(src.slice(from, i + 1));
        } catch (_) {
          return null;
        }
      }
    }
  }
  return null;
}

export function absUrl(href, origin) {
  if (!href) return "";
  try {
    return new URL(href, origin).toString();
  } catch (_) {
    return String(href);
  }
}

/**
 * На сайтах поставщиков фото бывает строкой, объектом {url|src} или массивом.
 * Приводим любое из этих представлений к абсолютной URL-ссылке.
 */
export function firstImageUrl(value, origin) {
  if (!value) return "";
  if (typeof value === "string") return absUrl(value, origin);
  if (Array.isArray(value)) {
    for (const item of value) {
      const url = firstImageUrl(item, origin);
      if (url) return url;
    }
    return "";
  }
  if (typeof value === "object") {
    return firstImageUrl(
      value.url || value.src || value.href || value.image || value.original ||
      value.big || value.full || value.preview || value.thumb || value.middle,
      origin
    );
  }
  return "";
}

export function imageOf(raw, origin) {
  if (!raw || typeof raw !== "object") return "";
  for (const key of [
    "image", "imageUrl", "image_url", "img", "photo", "picture",
    "thumbnail", "thumb", "preview", "cover", "images", "photos"
  ]) {
    const url = firstImageUrl(raw[key], origin);
    if (url) return url;
  }
  return "";
}

/** Фото из DOM-карточки: обычный src, отложенная загрузка или srcset. */
export function imgSrc(el, origin) {
  if (!el) return "";
  const direct =
    el.getAttribute("src") || el.getAttribute("data-src") ||
    el.getAttribute("data-original") || el.getAttribute("data-lazy-src");
  if (direct && !/^data:image\/(gif|svg)/i.test(direct)) return absUrl(direct, origin);
  const srcset = el.getAttribute("srcset") || el.getAttribute("data-srcset");
  if (srcset) return absUrl(srcset.split(",")[0].trim().split(/\s+/)[0], origin);
  const source = el.querySelector("source[srcset], source[data-srcset]");
  return source ? imgSrc(source, origin) : "";
}

export async function jsonPost(url, body, label) {
  const res = await fetch(url, {
    method: "POST",
    credentials: "include",
    redirect: "follow",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch (_) {
      data = null;
    }
  }
  if (res.status === 401 || res.status === 403) {
    throw new Error(`${label}: сессия истекла. Войдите в личный кабинет.`);
  }
  if (!res.ok) {
    const detail = data && (data.detail || data.message || data.error) || "";
    throw new Error(`${label}: HTTP ${res.status}${detail ? ` — ${detail}` : ""}`);
  }
  return data;
}

export async function formPost(url, params, label) {
  const res = await fetch(url, {
    method: "POST",
    credentials: "include",
    redirect: "follow",
    headers: {
      Accept: "application/json, text/plain, */*",
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8"
    },
    body: new URLSearchParams(params).toString()
  });
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch (_) {
      data = null;
    }
  }
  if (!res.ok) throw new Error(`${label}: HTTP ${res.status}`);
  if (data && (data.status === "error" || data.error)) {
    throw new Error(`${label}: ${data.error || "ошибка корзины"}`);
  }
  return data || {};
}

/** Раскрывает обёртки вида { data: ... }, которые встречаются у Moba/ML. */
export function unwrapData(value) {
  if (value && typeof value === "object" && Object.prototype.hasOwnProperty.call(value, "data")) {
    return value.data;
  }
  return value;
}

// ---------- bitrix sessid ----------

/** Достаём bitrix_sessid из html (общий приём для Либерти и PartsDirect). */
export function bitrixSessid(html, label) {
  const src = String(html || "");
  const m =
    src.match(/["']?bitrix_sessid["']?\s*[:=]\s*["']([^"']+)["']/i) ||
    src.match(/bitrix_sessid\\?"\s*:\s*\\?"([^"']+)/i);
  if (!m) throw new Error(`${label}: не найдена сессия формы. Обновите страницу сайта.`);
  return m[1];
}

/** Читаем страницу и возвращаем sessid. */
export async function fetchBitrixSessid(url, label) {
  const page = await getPage(url, label);
  return bitrixSessid(page.html, label);
}

// ---------- аутентификация (универсальные механизмы) ----------

const BLOCKER_RE = {
  captcha: /капч|captcha|recaptcha|hcaptcha|код\s+с\s+картинки|не\s+робот|антибот|slider\s+captcha/i,
  twoFactor:
    /двухфактор|2fa|otp|одноразов\w*\s+(?:код|пароль)|код\s+подтвержд|sms[\s-]?код|смс[\s-]?код|подтвердите\s+вход/i
};

function visibleText(doc) {
  return String((doc && doc.body && doc.body.textContent) || "")
    .replace(/\s+/g, " ")
    .trim();
}

function detectLoginBlocker(doc, text) {
  const controls = [...(doc && doc.querySelectorAll ? doc.querySelectorAll("input,textarea,select,button") : [])]
    .map((node) =>
      [node.name, node.id, node.type, node.className, node.placeholder, node.value].filter(Boolean).join(" ")
    )
    .join(" ");

  if (BLOCKER_RE.captcha.test(controls) || BLOCKER_RE.captcha.test(text)) {
    return "капча/антибот — автологин невозможен, войдите вручную";
  }
  if (BLOCKER_RE.twoFactor.test(controls) || BLOCKER_RE.twoFactor.test(text)) {
    return "двухфакторная защита — введите код вручную";
  }
  return null;
}

function loginErrorFromText(text) {
  const m = String(text || "").match(
    /неверн(?:ый|ая|ые|о)?\s+(?:логин|пароль|email|данные)[^.!?]{0,100}|ошибка\s+авторизац[^.!?]{0,100}|не\s+удалось\s+войти[^.!?]{0,100}|invalid\s+(?:login|password|credentials)[^.!?]{0,100}|authentication\s+failed[^.!?]{0,100}/i
  );
  return m ? m[0].trim() : null;
}

function findLoginForm(doc) {
  const forms = [...(doc && doc.querySelectorAll ? doc.querySelectorAll("form") : [])];
  for (const form of forms) {
    const controls = [...form.querySelectorAll("input,select,textarea")];
    const password = controls.find((c) => c.type === "password");
    if (!password) continue;

    const names = (c) => `${c.name || ""} ${c.id || ""} ${c.placeholder || ""}`.toLowerCase();
    const login =
      controls.find((c) => c !== password && /user_login|login|email|username|phone|tel|почта/.test(names(c))) ||
      controls.find((c) => c !== password && ["text", "email", "tel"].includes(c.type));
    if (!login || !login.name || !password.name) continue;

    return { form, login, password };
  }
  return null;
}

function serializeLoginForm(found, { login, password, currentUrl } = {}) {
  if (!found || !found.form || !found.login || !found.password) {
    throw new Error("Не удалось разобрать форму входа на сайте поставщика.");
  }
  const { form, login: loginField, password: passwordField } = found;
  if (!login || !password || !currentUrl) {
    throw new Error("Недостаточно данных для отправки формы входа.");
  }
  const params = new URLSearchParams();

  for (const control of [...form.querySelectorAll("input,select,textarea")]) {
    if (!control.name || control.disabled) continue;
    if (control === loginField) {
      params.set(control.name, login);
      continue;
    }
    if (control === passwordField) {
      params.set(control.name, password);
      continue;
    }
    if ((control.type === "checkbox" || control.type === "radio") && !control.checked) continue;
    if (/remember|запомнить/i.test(control.name)) {
      params.set(control.name, control.value && control.value !== "on" ? control.value : "Y");
      continue;
    }
    params.append(control.name, control.value || "");
  }

  const submits = [
    ...form.querySelectorAll('button, input[type="submit"], input[type="button"]')
  ].filter((node) => !node.disabled && (!node.type || ["submit", "button"].includes(node.type)));
  const submit =
    submits.find((node) => /войти|вход|login|sign\s*in|submit/i.test(`${node.value || ""} ${node.textContent || ""}`)) ||
    submits[0];
  if (submit && submit.name && !params.has(submit.name)) {
    params.set(submit.name, submit.value || (submit.textContent || "").trim() || "Войти");
  }

  const action = new URL(form.getAttribute("action") || currentUrl, currentUrl).toString();
  const method = String(form.getAttribute("method") || "post").toUpperCase();
  return { action, method, params };
}

/** Проверка доступа через HTML-личный кабинет (Moba, Либерти, PartsDirect). */
export async function checkHtmlAuth(ctx) {
  const url = ctx.authUrl || `${ctx.origin}/`;
  const page = await getPage(url, ctx.label);
  return { authorized: !page.looksLikeLogin, error: null };
}

/** Проверка доступа через JSON API /api/users/me (ML Service). */
export async function checkApiAuth(ctx) {
  const res = await fetch(`${ctx.origin}/api/users/me`, {
    credentials: "include",
    redirect: "follow",
    headers: { Accept: "application/json" }
  });
  if (res.status === 401 || res.status === 403) return { authorized: false, error: null };
  if (!res.ok) throw new Error(`${ctx.label}: HTTP ${res.status}`);
  const me = await res.json().catch(() => ({}));
  return { authorized: Boolean(me && !me.is_guest && (me.id || me.email)), error: null };
}

/** Вход через HTML-форму с поиском CSRF/hidden полей и проверкой капчи. */
export async function loginWithForm(ctx, credentials = {}) {
  const url = ctx.loginUrl || `${ctx.origin}/`;
  const page = await getPage(url, ctx.label);
  const doc = parseHtml(page.html);
  const text = visibleText(doc);

  const blocked = detectLoginBlocker(doc, text);
  if (blocked) throw new Error(`${ctx.label}: ${blocked}.`);

  const found = findLoginForm(doc);
  if (!found) throw new Error(`${ctx.label}: не найдена форма входа — нужен ручной логин.`);

  const { action, method, params } = serializeLoginForm(found, {
    login: credentials.login,
    password: credentials.password,
    currentUrl: page.url
  });

  let res;
  if (method === "GET") {
    const target = new URL(action);
    for (const [key, value] of params) target.searchParams.append(key, value);
    res = await fetch(target.toString(), {
      method: "GET",
      credentials: "include",
      redirect: "follow",
      headers: { Accept: "text/html,application/xhtml+xml" }
    });
  } else {
    res = await fetch(action, {
      method: "POST",
      credentials: "include",
      redirect: "follow",
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8"
      },
      body: params.toString()
    });
  }
  if (!res.ok) throw new Error(`${ctx.label}: страница входа ответила HTTP ${res.status}`);

  const resultDoc = parseHtml(await res.text());
  const resultText = visibleText(resultDoc);
  const blockedAfter = detectLoginBlocker(resultDoc, resultText);
  if (blockedAfter) throw new Error(`${ctx.label}: ${blockedAfter}.`);

  const authError = loginErrorFromText(resultText);
  if (authError) throw new Error(`${ctx.label}: ${authError}`);
  if (findLoginForm(resultDoc)) {
    throw new Error(`${ctx.label}: автологин не прошёл — сайт снова показал форму входа. Проверьте логин и пароль.`);
  }

  return { ok: true, method: "form", url: res.url };
}

/** Вход через JSON POST /api/auth/login + подтверждение /api/users/me. */
export async function loginWithApi(ctx, credentials = {}) {
  const endpoint = ctx.loginEndpoint || `${ctx.origin}/api/auth/login`;
  const res = await fetch(endpoint, {
    method: "POST",
    credentials: "include",
    redirect: "follow",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ email: credentials.login, password: credentials.password })
  });

  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch (_) {
      data = null;
    }
  }

  if (data && (data.requires_2fa || data.two_factor_required || data.mfa_required)) {
    throw new Error(`${ctx.label}: двухфакторная защита — введите код вручную.`);
  }
  if (data && (data.captcha || data.requires_captcha)) {
    throw new Error(`${ctx.label}: капча — автологин невозможен, войдите вручную.`);
  }

  if (!res.ok) {
    const detail =
      (data && typeof data.detail === "string" && data.detail) ||
      (data && data.detail && JSON.stringify(data.detail)) ||
      (data && data.message) ||
      text.slice(0, 200) ||
      `HTTP ${res.status}`;
    throw new Error(`${ctx.label}: ${detail}`);
  }

  const meRes = await fetch(`${ctx.origin}/api/users/me`, {
    credentials: "include",
    redirect: "follow",
    headers: { Accept: "application/json" }
  });
  if (meRes.ok) {
    const me = await meRes.json().catch(() => ({}));
    if (me && !me.is_guest && (me.id || me.email)) {
      return { ok: true, method: "api", url: endpoint };
    }
  }
  throw new Error(`${ctx.label}: вход выполнен, но сессия не подтвердилась. Проверьте учётные данные.`);
}

export function optionValueByLabel(field, kind) {
  const options = Array.isArray(field && field.options) ? field.options : [];
  const patterns = {
    pickup: /самовывоз|самообслуж|pickup/i,
    delivery: /доставк|курьер|delivery/i,
    cash: /нал|cash/i,
    card: /карт|online|sbp|card/i,
    invoice: /безнал|сч[её]т|юрид|legal|invoice/i
  };
  const re = patterns[kind];
  if (!re) return null;
  const found = options.find((o) => o && !o.disabled && re.test(String(o.label || o.description || "")));
  return found ? found.value : null;
}

/** Единый формат результата оформления заказа через API поставщика. */
export function orderResult(data, label) {
  const unwrapped = unwrapData(data);
  const source = (unwrapped && unwrapped.order) || unwrapped || {};
  const number = source.number ?? source.orderNumber ?? null;
  return {
    ok: true,
    supplier: "api",
    orderId: source.id ?? source.orderId ?? null,
    orderNumber: number,
    orderUrl: (data && data.url) || (unwrapped && unwrapped.url) || source.url || "",
    total: source.total ?? source.totalPrice ?? null,
    message: `Заказ оформлен у ${label}${number ? `, № ${number}` : ""}.`
  };
}
