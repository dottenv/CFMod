/** HTTP-слой server-local на встроенном node:http. */
import { timingSafeEqual } from "node:crypto";
import http from "node:http";
import { EMPTY_PUBLIC_URLS, readPublicUrls } from "./public-urls.js";
import {
  CourierCommandResultSchema,
  CourierDirectorySchema,
  CourierJobsSchema,
  CourierJobStatusSchema,
  OrdersIndexSchema,
  ScheduleBulkSchema,
  ScheduleTemplateSchema,
  validate
} from "./schemas.js";
import { HttpError, isLocalHostHeader, readJson, safeLog, sendJson } from "./util.js";
import { normalizeKpPricing } from "./kp-pricing.js";

function setCors(req, res) {
  const origin = req.headers.origin;
  res.setHeader("Access-Control-Allow-Origin", origin || "*");
  res.setHeader("Access-Control-Allow-Credentials", "true");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  // Cache-Control: EventSource/SSE-клиенты шлют no-cache; без него preflight падает.
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, Cache-Control");
  res.setHeader("Vary", "Origin");
}

/** Локальный процесс: локальный Host без признака публичного туннеля. */
function isLocalProcess(req) {
  if (!isLocalHostHeader(req?.headers?.host)) return false;
  const forwarded = req?.headers?.["x-forwarded-proto"] ?? req?.headers?.["X-Forwarded-Proto"];
  if (typeof forwarded === "string") {
    const protocol = forwarded.split(",")[0].trim().toLowerCase();
    if (protocol === "https" || protocol === "wss") return false;
  }
  return true;
}

function equalSecret(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || !left || !right) return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function isPublicRoute(pathname, method) {
  if (pathname === "/api/health" && method === "GET") return true;
  // Публичный ключ нужен браузеру до входа, чтобы создать push-подписку.
  if (pathname === "/api/push/vapid" && method === "GET") return true;
  // Только публичные адреса туннелей: они и так видны в QR и веб-клиенте.
  if (pathname === "/api/public-urls" && method === "GET") return true;
  // Опрос сессии и выход не требуют cookie по определению.
  if (pathname === "/api/auth/session" && method === "GET") return true;
  if (pathname === "/api/auth/login" && method === "POST") return true;
  if (pathname === "/api/auth/logout" && method === "POST") return true;
  if (pathname === "/api/auth/setup" && method === "GET") return true;
  if (pathname === "/api/auth/qr/start" && (method === "GET" || method === "POST")) return true;
  if (pathname === "/api/auth/verify/start" && (method === "GET" || method === "POST")) return true;
  if (pathname === "/api/auth/qr/status" && method === "GET") return true;
  if (pathname === "/api/auth/verify/status" && method === "GET") return true;
  // Host confirm проверяется внутри accounts.confirm (только локальный процесс).
  if (pathname === "/api/auth/qr/confirm" && method === "POST") return true;
  if (pathname === "/api/auth/verify/confirm" && method === "POST") return true;
  // Код приглашения и первичный вход проверяются внутри accounts.
  if (pathname === "/api/auth/qr/link" && method === "POST") return true;
  if (pathname === "/api/auth/qr/recover" && method === "POST") return true;
  return false;
}

function isBearerRoute(pathname, method) {
  if (pathname === "/api/sync" && (method === "GET" || method === "POST")) return true;
  if (pathname === "/api/stream" && method === "GET") return true;
  if (pathname === "/api/orders" && method === "GET") return true;
  if (pathname === "/api/orders/index" && method === "POST") return true;
  // Курьер: расширение пишет справочник и задания и забирает команды.
  if (/^\/api\/courier\/(directory|jobs)$/.test(pathname) && method === "POST") return true;
  // Чтение справочника и графика нужно панели расширения (токен без cookie).
  if (pathname === "/api/courier/directory" && method === "GET") return true;
  if (pathname === "/api/schedule" && method === "GET") return true;
  // Настройки движка КП: веб-клиент и расширение читают/пишут один и тот же
  // kpPricing. Без этого маршрута расширение получало 403 на GET и POST.
  if (pathname === "/api/kp-pricing" && (method === "GET" || method === "POST" || method === "PUT")) return true;
  if (pathname === "/api/courier/commands" && method === "GET") return true;
  if (/^\/api\/courier\/commands\/[^/]+\/result$/.test(pathname) && method === "POST") return true;
  return false;
}

/**
 * Актуальные адреса без перезапуска сервера. Установщик может обновить
 * installer.local.json после старта; расширение в этот момент уже работает.
 * Если файла нет, остаётся снимок, прочитанный при запуске.
 */
function currentPublicUrls(config) {
  if (!config?.publicUrlsFile) return config?.publicUrls ?? EMPTY_PUBLIC_URLS;
  return readPublicUrls(config.publicUrlsFile, {
    extensionDir: config.extensionDir,
    fallback: config.publicUrls
  });
}

/**
 * Справочник для графика дополняется аккаунтами из раздела «Люди»:
 * сотрудник, заведённый в веб-клиенте, не обязан быть в штате сервиса.
 * Если аккаунт сопоставлен с сотрудником CRM, строка CRM заменяется
 * аккаунтом: id аккаунта сохраняет смены, а ФИО, должность и сервис берутся
 * из CRM. Остальные совпадения по имени не дублируют строку справочника,
 * а аккаунт без сервиса попадает в единственный центр, если он один.
 */
function mergeDirectoryAccounts(directory, users, matches = new Map()) {
  const centers = Array.isArray(directory?.serviceCenters) ? directory.serviceCenters : [];
  const employees = Array.isArray(directory?.employees) ? directory.employees : [];
  const norm = (value) => String(value ?? "").trim().replace(/\s+/g, " ").toLocaleLowerCase("ru");
  const matchedEmployeeIds = new Set();
  const matchedNames = new Set();
  for (const person of matches.values()) {
    if (person?.id) matchedEmployeeIds.add(person.id);
    if (norm(person?.name)) matchedNames.add(norm(person.name));
  }
  const baseEmployees = employees.filter((person) => !matchedEmployeeIds.has(person.id));
  const knownNames = new Set(baseEmployees.map((person) => norm(person.name)));
  for (const name of matchedNames) knownNames.add(name);
  const centerIds = new Set(centers.map((center) => center.id));
  const extra = [];
  for (const user of Array.isArray(users) ? users : []) {
    if (!user || user.disabled) continue;
    const match = matches.get(user.id);
    const name = String(match?.name || user.name || "").trim();
    if (!name || norm(name) === norm("Администратор")) continue;
    if (!match && knownNames.has(norm(name))) continue;
    knownNames.add(norm(name));
    const wantedCenter = match?.serviceCenterId || user.serviceCenterId || "";
    const center = centerIds.has(wantedCenter)
      ? wantedCenter
      : centers.length === 1
        ? centers[0].id
        : "";
    extra.push({
      id: user.id,
      name,
      serviceCenterId: center,
      position: match?.position || (user.role === "admin" ? "Администратор" : "Сотрудник")
    });
  }
  return { ...directory, employees: [...baseEmployees, ...extra] };
}

const TEXT_TOKENS = /[\p{L}\p{N}]+/gu;

function textTokens(value) {
  return String(value ?? "").toLowerCase().match(TEXT_TOKENS) ?? [];
}

function digitsOf(value) {
  return String(value ?? "").replace(/\D/g, "");
}

/** Опечатка в одну вставку/удаление/замену — дешёвая «резинка» для модели и статуса. */
function oneEditAway(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) {
    let differences = 0;
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] !== b[i] && ++differences > 1) return false;
    }
    return true;
  }
  const [shorter, longer] = a.length < b.length ? [a, b] : [b, a];
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < shorter.length && j < longer.length) {
    if (shorter[i] === longer[j]) {
      i += 1;
      j += 1;
      continue;
    }
    if (skipped) return false;
    skipped = true;
    j += 1;
  }
  return true;
}

function scoreOrder(order, queryTokens, queryDigits) {
  const fields = [order.num, order.model, order.status].map((value) =>
    typeof value === "string" ? value.toLowerCase() : ""
  );
  if (!queryTokens.length && !queryDigits) return 1;
  const words = new Set(fields.flatMap(textTokens));
  const numDigits = digitsOf(order.num);
  // Номер заказа может прийти и с ведущими нулями, и без них: «01818» и
  // «1818» — тот же заказ. Сравниваем обе формы, чтобы поиск не терял его.
  const numNoLeading = numDigits.replace(/^0+/, "");
  let score = 0;

  const digitsMatch = (query) => {
    const raw = String(query || "");
    if (!raw) return false;
    if (numDigits.includes(raw)) return true;
    const compact = raw.replace(/^0+/, "");
    return compact.length >= 2 && Boolean(numNoLeading.includes(compact));
  };

  for (const token of queryTokens) {
    let tokenScore = 0;
    if (words.has(token)) tokenScore += 20;
    fields.forEach((field, index) => {
      if (field.includes(token)) tokenScore += index === 0 ? 8 : 6;
    });
    if (/^\d+$/.test(token) && digitsMatch(token)) tokenScore += 12;
    if (!tokenScore && token.length >= 3) {
      for (const word of words) {
        if (
          word.length >= 3 &&
          (word.includes(token) || token.includes(word) || oneEditAway(word, token))
        ) {
          tokenScore = 4;
          break;
        }
      }
    }
    if (!tokenScore) return 0; // все токены запроса должны найти хоть что-то
    score += tokenScore;
  }
  if (queryDigits && digitsMatch(queryDigits)) score += 10;
  return score;
}

export function createHttpApp({
  config,
  store,
  todo,
  realtime,
  accounts,
  mainClient,
  updates,
  outbox,
  courier,
  schedule,
  push = null,
  logger = () => {}
}) {
  async function extensionToken() {
    const fromEnv = process.env.CFMOD_EXT_TOKEN;
    if (typeof fromEnv === "string" && fromEnv) return fromEnv;
    if (typeof config?.extensionApiToken === "string" && config.extensionApiToken) {
      return config.extensionApiToken;
    }
    const state = await store.read();
    return typeof state.extToken === "string" && state.extToken ? state.extToken : "";
  }

  /** false — ответ 401/403 уже отправлен. */
  async function authorize(req, res, pathname, method) {
    if (isPublicRoute(pathname, method) || isLocalProcess(req)) return true;
    if (await accounts.isAuthorized(req)) return true;

    const match = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization ?? "").trim());
    if (match && equalSecret(match[1].trim(), await extensionToken())) {
      if (isBearerRoute(pathname, method)) return true;
      sendJson(res, 403, { ok: false, error: "Недостаточно прав для этого маршрута" });
      return false;
    }
    sendJson(res, 401, { ok: false, error: "Требуется авторизация" });
    return false;
  }

  /** Администратор или ответ об отказе (null). */
  async function requireAdmin(req, res) {
    const user = await accounts.currentUser(req);
    if (!user) {
      sendJson(res, 401, { ok: false, error: "Требуется авторизация" });
      return null;
    }
    if (user.role !== "admin") {
      sendJson(res, 403, { ok: false, error: "Доступно только администратору" });
      return null;
    }
    return user;
  }

  /** Администратор или управляющий: единая проверка для всех правок графика. */
  async function requireScheduleEditor(req, res) {
    const user = await accounts.currentUser(req);
    if (!user) {
      sendJson(res, 401, { ok: false, error: "Требуется авторизация" });
      return null;
    }
    if (user.role !== "admin" && user.role !== "manager") {
      sendJson(res, 403, { ok: false, error: "Нет прав на изменение графика" });
      return null;
    }
    return user;
  }

  async function bodyOrEmpty(req) {
    try {
      return (await readJson(req)) || {};
    } catch (_) {
      return {};
    }
  }

  async function handle(req, res) {
    setCors(req, res);
    try {
      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }

      const url = new URL(req.url || "/", config.endpoints.localApi);
      const pathname = url.pathname;
      const method = req.method;

      if (!(await authorize(req, res, pathname, method))) return;

      if (pathname === "/api/health" && method === "GET") {
        sendJson(res, 200, {
          ok: true,
          service: config.service,
          version: config.version,
          time: new Date().toISOString()
        });
        return;
      }

      if (pathname === "/api/public-urls" && method === "GET") {
        sendJson(res, 200, { ok: true, ...currentPublicUrls(config) });
        return;
      }

      if (pathname === "/api/status" && method === "GET") {
        const [state, outboxStatus] = await Promise.all([store.read(), outbox.status()]);
        sendJson(res, 200, {
          ok: true,
          service: config.service,
          version: config.version,
          revision: state.revision,
          lastSyncAt: state.lastSyncAt,
          outbox: outboxStatus,
          deviceId: state.deviceId,
          publicUrls: currentPublicUrls(config),
          main: {
            lastPollAt: state.cache.lastPollAt,
            lastError: state.cache.lastManifestError
          }
        });
        return;
      }

      if (pathname === "/api/sync" && method === "GET") {
        sendJson(res, 200, await todo.getSync({
          since: url.searchParams.get("since") ?? 0,
          limit: url.searchParams.get("limit") ?? undefined
        }));
        return;
      }

      if (pathname === "/api/sync" && method === "POST") {
        const body = await readJson(req);
        const result = await todo.postSync(body);
        if (push) {
          const clientIds = Array.isArray(body?.changes)
            ? body.changes.map((change) => change?.clientId).filter(Boolean)
            : [];
          // Отправка не задерживает ответ клиенту; ошибки пуш-сервиса не ломают sync.
          void push
            .notifyTaskChanges({ tasks: result.changedTasks ?? [], clientIds })
            .catch((reason) => safeLog(logger, "push.notify-error", { error: reason?.name || "error" }));
        }
        sendJson(res, 200, result);
        return;
      }

      if (pathname === "/api/orders/index" && method === "POST") {
        const parsed = validate(OrdersIndexSchema, await readJson(req));
        if (!parsed.ok) throw new HttpError(400, `Некорректный индекс заказов: ${parsed.error}`);
        const unique = new Map();
        for (const order of parsed.data.orders) {
          if (!unique.has(order.id)) unique.set(order.id, order);
        }
        const orders = [...unique.values()];
        await store.update((draft) => {
          draft.cache.orders = orders;
        });
        sendJson(res, 200, { ok: true, count: orders.length });
        return;
      }

      if (pathname === "/api/orders" && method === "GET") {
        const parsedLimit = Number(url.searchParams.get("limit") ?? 50);
        const limit = Number.isFinite(parsedLimit)
          ? Math.min(Math.max(Math.trunc(parsedLimit), 1), 200)
          : 50;
        const query = String(url.searchParams.get("q") ?? "");
        const queryTokens = textTokens(query);
        const queryDigits = digitsOf(query);
        const state = await store.read();
        const orders = (Array.isArray(state.cache.orders) ? state.cache.orders : [])
          .map((order) => ({ order, score: scoreOrder(order, queryTokens, queryDigits) }))
          .filter((item) => item.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, limit)
          .map((item) => item.order);
        sendJson(res, 200, { ok: true, orders });
        return;
      }

      // ---------- Коммерческое предложение: глобальные правила цены на сервере ----------
      // kpPricing (множители/пороги/скидки/маржа/условия) хранится на CFMod-сервере,
      // чтобы не настраивать на каждом рабочем компьютере. Читать/писать может любой
      // подключённый к серверу рабочий; единый источник правды.
      if (pathname === '/api/kp-pricing' && method === 'GET') {
        const state = await store.read();
        sendJson(res, 200, { ok: true, kpPricing: normalizeKpPricing(state.kpPricing) });
        return;
      }
      if (pathname === '/api/kp-pricing' && (method === 'POST' || method === 'PUT')) {
        const body = await readJson(req);
        const kpPricing = body && body.kpPricing !== undefined ? body.kpPricing : body;
        const normalized = normalizeKpPricing(kpPricing);
        await store.update((draft, events) => { draft.kpPricing = normalized; events.push({ type: "kp_pricing", payload: normalized }); });
        const state = await store.read();
        sendJson(res, 200, { ok: true, kpPricing: state.kpPricing ?? null });
        return;
      }

      // ---------- Курьер ----------
      if (pathname === "/api/courier/directory" && method === "GET") {
        // График и справочник видят и аккаунты из «Людей», а не только штат сервиса.
        // Аккаунты с коротким именем подтягивают полное ФИО и сервис из CRM.
        const directory = await courier.readDirectory();
        const matches = await accounts.syncDirectory(directory);
        const users = await accounts.listUsers();
        sendJson(res, 200, mergeDirectoryAccounts(directory, users, matches));
        return;
      }

      if (pathname === "/api/courier/directory" && method === "POST") {
        const parsed = validate(CourierDirectorySchema, await readJson(req));
        if (!parsed.ok) throw new HttpError(400, `Некорректный справочник курьера: ${parsed.error}`);
        const saved = await courier.saveDirectory(parsed.data);
        await accounts.syncDirectory(saved);
        sendJson(res, 200, saved);
        return;
      }

      if (pathname === "/api/courier/jobs" && method === "POST") {
        const parsed = validate(CourierJobsSchema, await readJson(req));
        if (!parsed.ok) throw new HttpError(400, `Некорректные задания курьера: ${parsed.error}`);
        sendJson(res, 200, await courier.upsertJobs(parsed.data.jobs));
        return;
      }

      if (pathname === "/api/courier/jobs" && method === "GET") {
        sendJson(res, 200, await courier.listJobs({
          serviceCenterId: url.searchParams.get("serviceCenterId") || "",
          status: url.searchParams.get("status") || ""
        }));
        return;
      }

      let courierMatch = pathname.match(/^\/api\/courier\/jobs\/([^/]+)\/status$/);
      if (courierMatch && method === "POST") {
        const parsed = validate(CourierJobStatusSchema, await readJson(req));
        if (!parsed.ok) throw new HttpError(400, `Некорректный статус: ${parsed.error}`);
        const result = await courier.setJobStatus(decodeURIComponent(courierMatch[1]), parsed.data);
        sendJson(res, result.ok ? 200 : 409, result);
        return;
      }

      if (pathname === "/api/courier/commands" && method === "GET") {
        sendJson(res, 200, await courier.listCommands({ take: url.searchParams.get("take") === "1" }));
        return;
      }

      courierMatch = pathname.match(/^\/api\/courier\/commands\/([^/]+)\/result$/);
      if (courierMatch && method === "POST") {
        const parsed = validate(CourierCommandResultSchema, await readJson(req));
        if (!parsed.ok) throw new HttpError(400, `Некорректный результат команды: ${parsed.error}`);
        sendJson(res, 200, await courier.commandResult(decodeURIComponent(courierMatch[1]), parsed.data));
        return;
      }

      // ---------- График работы: табель смен ----------
      // Читают все сотрудники сервиса, правит администратор/управляющий.
      if (pathname === "/api/schedule" && method === "GET") {
        sendJson(res, 200, await schedule.readMonth(String(url.searchParams.get("month") || ""), {
          serviceCenterId: url.searchParams.get("serviceCenterId") || ""
        }));
        return;
      }

      if (pathname === "/api/schedule" && (method === "PUT" || method === "POST")) {
        if (!(await requireScheduleEditor(req, res))) return;
        sendJson(res, 200, await schedule.setShift(await readJson(req)));
        return;
      }

      // Множественное редактирование: одна транзакция на все выделенные ячейки.
      if (pathname === "/api/schedule/bulk" && method === "POST") {
        if (!(await requireScheduleEditor(req, res))) return;
        const parsed = validate(ScheduleBulkSchema, await readJson(req));
        if (!parsed.ok) throw new HttpError(400, `Некорректные ячейки графика: ${parsed.error}`);
        sendJson(res, 200, await schedule.setShifts(parsed.data));
        return;
      }

      if (pathname === "/api/schedule/templates" && method === "GET") {
        sendJson(res, 200, await schedule.listTemplates());
        return;
      }

      if (pathname === "/api/schedule/templates" && (method === "PUT" || method === "POST")) {
        if (!(await requireScheduleEditor(req, res))) return;
        const parsed = validate(ScheduleTemplateSchema, await readJson(req));
        if (!parsed.ok) throw new HttpError(400, `Некорректный шаблон смены: ${parsed.error}`);
        sendJson(res, 200, await schedule.saveTemplate(parsed.data));
        return;
      }

      if (pathname === "/api/schedule/templates" && method === "DELETE") {
        if (!(await requireScheduleEditor(req, res))) return;
        const id = url.searchParams.get("id") || "";
        sendJson(res, 200, await schedule.removeTemplate(id));
        return;
      }

      // ---------- Web Push: подписки браузера и тестовая отправка ----------
      if (pathname === "/api/push/vapid" && method === "GET") {
        if (!push) {
          sendJson(res, 503, { ok: false, error: "Push-сервис недоступен" });
          return;
        }
        sendJson(res, 200, { ok: true, publicKey: await push.publicKey() });
        return;
      }

      if (pathname === "/api/push/status" && method === "GET") {
        if (!push) {
          sendJson(res, 503, { ok: false, error: "Push-сервис недоступен" });
          return;
        }
        sendJson(res, 200, await push.status());
        return;
      }

      if (pathname === "/api/push/subscribe" && method === "POST") {
        if (!push) {
          sendJson(res, 503, { ok: false, error: "Push-сервис недоступен" });
          return;
        }
        const user = await accounts.currentUser(req);
        if (!user) {
          sendJson(res, 401, { ok: false, error: "Требуется авторизация" });
          return;
        }
        sendJson(res, 200, await push.subscribe(await readJson(req), user));
        return;
      }

      if (pathname === "/api/push/unsubscribe" && method === "POST") {
        if (!push) {
          sendJson(res, 503, { ok: false, error: "Push-сервис недоступен" });
          return;
        }
        sendJson(res, 200, await push.unsubscribe(await readJson(req)));
        return;
      }

      if (pathname === "/api/push/test" && method === "POST") {
        if (!push) {
          sendJson(res, 503, { ok: false, error: "Push-сервис недоступен" });
          return;
        }
        const user = await accounts.currentUser(req);
        if (!user) {
          sendJson(res, 401, { ok: false, error: "Требуется авторизация" });
          return;
        }
        sendJson(res, 200, await push.sendTest(user));
        return;
      }

      if (pathname === "/api/tasks" && method === "GET") {
        sendJson(res, 200, await todo.listTasks({
          status: url.searchParams.get("status") || undefined,
          q: url.searchParams.get("q") || undefined,
          assignee: url.searchParams.get("assignee") ?? undefined,
          limit: url.searchParams.get("limit") ?? undefined
        }));
        return;
      }

      if (pathname === "/api/tasks" && method === "POST") {
        const result = await todo.createTask(await readJson(req));
        if (push && result.task) {
          void push.notifyTaskChanges({ tasks: [result.task] }).catch(() => {});
        }
        sendJson(res, 201, result);
        return;
      }

      let match = pathname.match(/^\/api\/tasks\/([^/]+)\/status$/);
      if (match && method === "POST") {
        const body = await readJson(req);
        sendJson(res, 200, await todo.setStatus(decodeURIComponent(match[1]), body.status));
        return;
      }

      match = pathname.match(/^\/api\/tasks\/([^/]+)$/);
      if (match && method === "PATCH") {
        const result = await todo.patchTask(decodeURIComponent(match[1]), await readJson(req));
        if (push && result.task) {
          void push.notifyTaskChanges({ tasks: [result.task] }).catch(() => {});
        }
        sendJson(res, 200, result);
        return;
      }
      if (match && method === "DELETE") {
        sendJson(res, 200, await todo.deleteTask(decodeURIComponent(match[1])));
        return;
      }

      if (pathname === "/api/stream" && method === "GET") {
        realtime.handleStream(req, res);
        return;
      }

      if (pathname === "/api/events" && method === "GET") {
        const result = await realtime.waitForChange({
          since: url.searchParams.get("since") ?? 0,
          timeout: url.searchParams.get("timeout") ?? 25
        });
        sendJson(res, 200, result);
        return;
      }

      // ---------- Авторизация: аккаунты и QR-верификация устройства ----------
      if (pathname === "/api/auth/setup" && method === "GET") {
        sendJson(res, 200, await accounts.setup());
        return;
      }

      if (pathname === "/api/auth/session" && method === "GET") {
        const user = await accounts.currentUser(req);
        sendJson(res, 200, { ok: true, authorized: Boolean(user), user });
        return;
      }

      if (pathname === "/api/auth/login" && method === "POST") {
        sendJson(res, 200, await accounts.loginWithPassword(await bodyOrEmpty(req), req, res));
        return;
      }

      if (pathname === "/api/auth/logout" && method === "POST") {
        sendJson(res, 200, await accounts.logout(req, res));
        return;
      }

      if (
        (pathname === "/api/auth/qr/start" || pathname === "/api/auth/verify/start") &&
        (method === "GET" || method === "POST")
      ) {
        // Алиас qr — для расширения. Старт из расширения только локальный:
        // публичный туннель не должен чеканить коды подтверждения.
        if (pathname === "/api/auth/qr/start" && !isLocalProcess(req)) {
          throw new HttpError(403, "QR-вход разрешён только локально");
        }
        const body = method === "POST" ? await bodyOrEmpty(req) : {};
        sendJson(res, 200, await accounts.start({
          deviceId: body.deviceId,
          deviceLabel: body.deviceLabel
        }));
        return;
      }

      if (
        (pathname === "/api/auth/qr/status" || pathname === "/api/auth/verify/status") &&
        method === "GET"
      ) {
        // Новый веб шлёт `session`, старые клиенты — `sessionId`; поддерживаем оба.
        const session = url.searchParams.get("session") || url.searchParams.get("sessionId");
        sendJson(res, 200, await accounts.status(
          session,
          url.searchParams.get("claimToken"),
          res,
          req,
          { peek: url.searchParams.get("peek") === "1" }
        ));
        return;
      }

      if (
        (pathname === "/api/auth/qr/confirm" || pathname === "/api/auth/verify/confirm") &&
        method === "POST"
      ) {
        const body = await bodyOrEmpty(req);
        const result = await accounts.confirm(body.sessionId, {
          req,
          deviceId: body.deviceId,
          deviceLabel: body.deviceLabel
        });
        sendJson(res, result.ok ? 200 : 403, result);
        return;
      }

      if (pathname === "/api/auth/qr/link" && method === "POST") {
        const body = await bodyOrEmpty(req);
        sendJson(res, 200, await accounts.linkWithInvite(body.sessionId, body.claimToken, body.code));
        return;
      }

      if (pathname === "/api/auth/qr/recover" && method === "POST") {
        const body = await bodyOrEmpty(req);
        sendJson(res, 200, await accounts.recoverAdmin(body.sessionId, body.claimToken, { req }));
        return;
      }

      // ---------- Пользователи (только администратор) ----------
      if (pathname === "/api/users" && method === "GET") {
        if (!(await requireAdmin(req, res))) return;
        sendJson(res, 200, { ok: true, users: await accounts.listUsers() });
        return;
      }

      if (pathname === "/api/users" && method === "POST") {
        if (!(await requireAdmin(req, res))) return;
        const body = await bodyOrEmpty(req);
        sendJson(res, 201, await accounts.createUser({
          name: body.name,
          role: body.role,
          login: body.login,
          password: body.password,
          serviceCenterId: body.serviceCenterId
        }));
        return;
      }

      let usersMatch = pathname.match(/^\/api\/users\/([^/]+)\/invite$/);
      if (usersMatch && method === "POST") {
        if (!(await requireAdmin(req, res))) return;
        sendJson(res, 200, await accounts.issueInvite(decodeURIComponent(usersMatch[1])));
        return;
      }

      usersMatch = pathname.match(/^\/api\/users\/([^/]+)$/);
      if (usersMatch && method === "PATCH") {
        if (!(await requireAdmin(req, res))) return;
        sendJson(res, 200, await accounts.patchUser(
          decodeURIComponent(usersMatch[1]),
          await bodyOrEmpty(req)
        ));
        return;
      }

      if (pathname === "/api/broadcasts" && method === "GET") {
        sendJson(res, 200, await mainClient.getBroadcasts());
        return;
      }

      if (pathname === "/api/releases/check" && method === "GET") {
        sendJson(res, 200, await mainClient.getReleaseCheck());
        return;
      }

      if (pathname === "/api/updates/apply" && method === "POST") {
        const body = await readJson(req);
        if (body.confirmed !== true) {
          throw new HttpError(409, "Требуется подтверждение пользователя");
        }
        const result = await updates.applyUpdate(body);
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }

      sendJson(res, 404, { ok: false, error: "Маршрут не найден" });
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      const message = error instanceof HttpError ? error.message : "Внутренняя ошибка local API";
      safeLog(logger, "http.error", { status });
      sendJson(res, status, { ok: false, error: message });
    }
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.writableEnded) {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: "Внутренняя ошибка local API" }));
      }
    });
  });

  return { server, handle };
}
