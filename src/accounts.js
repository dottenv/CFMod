/**
 * Авторизация веб-клиента: аккаунты, приглашения, пароль и QR-верификация устройства.
 *
 * Схема:
 *   • Расширение на рабочем компьютере — доверенный локальный процесс: только
 *     оно подтверждает код. Публичный туннель подтверждать не может.
 *   • Первый подтверждённый код создаёт администратора: других пользователей
 *     ещё нет.
 *   • Дальше сотрудник входит по логину и паролю. Логин и пароль задаёт
 *     администратор в разделе «Люди»; роль хранится в аккаунте.
 *   • QR-вход на новом устройстве не привязывается к администратору сам:
 *     нужен одноразовый код приглашения этого сотрудника. Известное
 *     устройство входит под своим сотрудником без кода.
 *   • Устройство, подтверждённое расширением, привязывается к сотруднику
 *     после ввода кода приглашения.
 *   • Cookie — только идентификатор сессии; сам токен, пароль и код
 *     приглашения в хранилище не попадают, лежат только их хеши.
 */
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { LIMITS } from "./constants.js";
import { hashValue, HttpError, isLocalHostHeader, newId } from "./util.js";

/** Роли аккаунтов: администратор управляет пользователями, сотрудник — нет. */
export const USER_ROLES = ["admin", "manager"];

/** Имя администратора, созданного первым подтверждением. */
export const BOOTSTRAP_ADMIN_NAME = "Администратор";

/** Срок жизни кода приглашения, миллисекунды (24 часа). */
export const INVITE_TTL_MS = 24 * 60 * 60 * 1000;

/** Алфавит кода приглашения: без похожих 0/O, 1/I/L. */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

const LOGIN_RE = /^[\p{L}\p{N}._-]{2,40}$/u;
const PASSWORD_MIN = 4;
const PASSWORD_MAX = 128;

function normalizeName(value, fallback) {
  const name = String(value ?? "").trim().replace(/\s+/g, " ");
  if (!name) return fallback;
  if (name.length > 80) throw new HttpError(400, "Имя длиннее 80 символов");
  return name;
}

function normalizeLogin(value) {
  const login = String(value ?? "").trim().toLocaleLowerCase("ru");
  if (!login) return "";
  if (!LOGIN_RE.test(login)) {
    throw new HttpError(
      400,
      "Логин: от 2 до 40 символов — буквы, цифры, точка, дефис или подчёркивание"
    );
  }
  return login;
}

function normalizePassword(value) {
  const password = String(value ?? "");
  if (password.length < PASSWORD_MIN) {
    throw new HttpError(400, `Пароль короче ${PASSWORD_MIN} символов`);
  }
  if (password.length > PASSWORD_MAX) {
    throw new HttpError(400, "Пароль длиннее 128 символов");
  }
  return password;
}

function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 32);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

function verifyPassword(password, stored) {
  if (typeof stored !== "string") return false;
  const [scheme, saltHex, hashHex] = stored.split("$");
  if (scheme !== "scrypt" || !saltHex || !hashHex) return false;
  try {
    const expected = Buffer.from(hashHex, "hex");
    if (!expected.length) return false;
    const salt = Buffer.from(saltHex, "hex");
    const actual = scryptSync(String(password ?? ""), salt, expected.length);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch (_) {
    return false;
  }
}

/** Публичное представление аккаунта: без служебных полей и хешей. */
export function publicUser(user) {
  if (!user || typeof user !== "object") return null;
  return {
    id: user.id,
    name: user.name,
    role: user.role,
    createdAt: user.createdAt,
    disabled: Boolean(user.disabled),
    login: typeof user.login === "string" ? user.login : "",
    serviceCenterId: typeof user.serviceCenterId === "string" ? user.serviceCenterId : "",
    hasPassword: typeof user.passwordHash === "string" && user.passwordHash.length > 0
  };
}

function isHttpsRequest(req) {
  if (req?.socket?.encrypted === true) return true;
  const forwarded = req?.headers?.["x-forwarded-proto"] ?? req?.headers?.["X-Forwarded-Proto"];
  if (typeof forwarded !== "string") return false;
  return forwarded.split(",")[0].trim().toLowerCase() === "https";
}

function readCookie(req, name) {
  const header = req?.headers?.cookie;
  if (typeof header !== "string") return "";
  const part = header
    .split(";")
    .map((item) => item.trim())
    .find((item) => item.startsWith(`${name}=`));
  return part ? part.slice(name.length + 1) : "";
}

function statusResult(status, expiresAt = 0, extra = {}) {
  const value =
    typeof expiresAt === "string" || expiresAt === 0
      ? expiresAt
      : new Date(expiresAt).toISOString();
  return { ok: true, status, expiresAt: value, ...extra };
}

/**
 * Слова ФИО для сравнения: регистр, «ё» и знаки не важны.
 * «Хромов Сергей» и «Хромов Сергей Дмитриевич» дают вложенные наборы слов.
 */
function personTokens(value) {
  return String(value ?? "")
    .toLocaleLowerCase("ru")
    .replace(/ё/g, "е")
    .match(/[\p{L}\p{N}]+/gu) ?? [];
}

/**
 * Сопоставляет аккаунты из «Людей» с сотрудниками справочника CRM.
 * Короткое имя аккаунта («Хромов Сергей») подходит к полному ФИО из CRM
 * («Хромов Сергей Дмитриевич»), если все слова аккаунта есть в ФИО.
 * Пара выбирается одна на сотрудника: точное совпадение важнее короткого,
 * совпадение сервисного центра важнее остальных.
 *
 * @returns {Map<string, object>} id аккаунта → сотрудник из справочника
 */
export function matchDirectoryAccounts(users, employees) {
  const people = (Array.isArray(employees) ? employees : []).filter(
    (person) => person && person.id && person.name
  );
  const accounts = (Array.isArray(users) ? users : []).filter(
    (user) =>
      user &&
      user.id &&
      !user.disabled &&
      user.name &&
      String(user.name).trim().toLocaleLowerCase("ru") !== BOOTSTRAP_ADMIN_NAME.toLocaleLowerCase("ru")
  );
  const pairs = [];
  for (const user of accounts) {
    const tokens = personTokens(user.name);
    // Одно слово слишком легко совпадает с несколькими людьми.
    if (tokens.length < 2) continue;
    for (const person of people) {
      const personWords = personTokens(person.name);
      if (personWords.length < tokens.length) continue;
      if (!tokens.every((token) => personWords.includes(token))) continue;
      pairs.push({
        userId: user.id,
        person,
        exact: personWords.length === tokens.length,
        centerMatch: Boolean(user.serviceCenterId && user.serviceCenterId === person.serviceCenterId),
        diff: personWords.length - tokens.length,
        tokens: tokens.length
      });
    }
  }
  pairs.sort(
    (a, b) =>
      Number(b.exact) - Number(a.exact) ||
      Number(b.centerMatch) - Number(a.centerMatch) ||
      a.diff - b.diff ||
      b.tokens - a.tokens
  );
  const matches = new Map();
  const usedPeople = new Set();
  for (const pair of pairs) {
    if (matches.has(pair.userId) || usedPeople.has(pair.person.id)) continue;
    matches.set(pair.userId, pair.person);
    usedPeople.add(pair.person.id);
  }
  return matches;
}

function makeCode(makeId) {
  const raw = String(makeId()).replace(/[^a-z0-9]/gi, "").toUpperCase();
  let code = "";
  for (let index = 0; index < 8; index += 1) {
    const char = raw[index];
    const codeIndex = char ? char.charCodeAt(0) % CODE_ALPHABET.length : index % CODE_ALPHABET.length;
    code += CODE_ALPHABET[codeIndex];
  }
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

export function createAccounts({
  store,
  ttlMs = LIMITS.qrTtlMs,
  authTtlMs = LIMITS.authSessionTtlMs,
  inviteTtlMs = INVITE_TTL_MS,
  now = Date.now,
  makeId = newId,
  hash = hashValue,
  cookieName = "cfmod_session"
} = {}) {
  function prune(draft) {
    const current = now();
    for (const [key, session] of Object.entries(draft.qrSessions)) {
      if (session.expiresAt <= current && session.status === "pending") {
        draft.qrSessions[key] = { ...session, status: "expired" };
      }
    }
    for (const [key, session] of Object.entries(draft.authSessions)) {
      if (session.expiresAt <= current || !session.userId) delete draft.authSessions[key];
    }
    for (const [key, invite] of Object.entries(draft.userInvites)) {
      if (invite.expiresAt <= current) delete draft.userInvites[key];
    }
  }

  /** Активен только последний код: новый start аннулирует предыдущие. */
  function cancelPrevious(draft) {
    for (const [key, session] of Object.entries(draft.qrSessions)) {
      if (session.status === "pending" || (session.status === "approved" && !session.cookieIssued)) {
        draft.qrSessions[key] = { ...session, status: "cancelled" };
      }
    }
  }

  function usersOf(draft) {
    return Object.values(draft.users).filter((user) => user && typeof user === "object");
  }

  function activeUser(draft, id) {
    const user = draft.users[id];
    return user && !user.disabled ? user : null;
  }

  function ensureLoginFree(draft, login, exceptId = "") {
    if (!login) return;
    for (const user of usersOf(draft)) {
      if (user.id === exceptId) continue;
      if (String(user.login || "").toLocaleLowerCase("ru") === login) {
        throw new HttpError(409, "Логин уже занят");
      }
    }
  }

  function setSessionCookie(req, res, token) {
    if (!res?.setHeader) return;
    const parts = [
      `${cookieName}=${token}`,
      "HttpOnly",
      "SameSite=Lax",
      "Path=/",
      `Max-Age=${Math.floor(authTtlMs / 1000)}`
    ];
    if (isHttpsRequest(req)) parts.push("Secure");
    res.setHeader("Set-Cookie", parts.join("; "));
  }

  /** Проверка пары sessionId + claimToken для QR-сессии. */
  function readQrSession(draft, sessionId, claimToken) {
    if (typeof sessionId !== "string" || !sessionId || typeof claimToken !== "string" || !claimToken) {
      return { session: null, error: "unavailable" };
    }
    const session = draft.qrSessions[hash("qr-session", sessionId)];
    if (!session) return { session: null, error: "unavailable" };
    if (typeof session.claimHash !== "string" || hash("qr-claim", claimToken) !== session.claimHash) {
      return { session: null, error: "unavailable" };
    }
    if (session.expiresAt <= now()) return { session: null, error: "expired" };
    return { session, error: null };
  }

  function anyPassword(draft) {
    return usersOf(draft).some((user) => typeof user.passwordHash === "string" && user.passwordHash.length > 0);
  }

  /** Сколько пользователей и нужен ли первый администратор. */
  async function setup() {
    const state = await store.read();
    return { ok: true, requiresBootstrap: usersOf(state).length === 0, users: usersOf(state).length };
  }

  /** Новый код верификации. Мостик расширения: старт разрешён только локально. */
  async function start({ deviceId = "", deviceLabel = "" } = {}) {
    const startedAt = now();
    const sessionId = makeId();
    const claimToken = makeId();
    const expiresAt = startedAt + ttlMs;
    await store.update((draft) => {
      prune(draft);
      cancelPrevious(draft);
      draft.qrSessions[hash("qr-session", sessionId)] = {
        status: "pending",
        createdAt: startedAt,
        expiresAt,
        claimHash: hash("qr-claim", claimToken),
        deviceId: String(deviceId || ""),
        deviceLabel: String(deviceLabel || "").slice(0, 80),
        userId: null,
        bootstrap: usersOf(draft).length === 0
      };
    });
    return {
      ok: true,
      sessionId,
      claimToken,
      // Формат QR не меняем: расширение по-прежнему читает только session.
      qrPayload: `cfmod://auth?session=${sessionId}`,
      expiresAt: new Date(expiresAt).toISOString(),
      requiresBootstrap: (await setup()).requiresBootstrap
    };
  }

  /**
   * Подтверждение кода — только локальный процесс расширения.
   * Первое подтверждение создаёт администратора, известное устройство входит
   * под своим сотрудником, незнакомое ждёт код приглашения.
   */
  async function confirm(sessionId, { req, deviceId = "", deviceLabel = "" } = {}) {
    if (!isLocalHostHeader(req?.headers?.host)) {
      throw new HttpError(403, "Подтверждение разрешено только локальному процессу");
    }
    return store.update((draft) => {
      prune(draft);
      if (typeof sessionId !== "string" || !sessionId) return { ok: false, status: "unavailable" };
      const session = draft.qrSessions[hash("qr-session", sessionId)];
      if (!session || session.status !== "pending" || session.expiresAt <= now()) {
        return { ok: false, status: "unavailable" };
      }

      const device = String(deviceId || session.deviceId || "").trim();
      const label = String(deviceLabel || session.deviceLabel || "").slice(0, 80);

      let user = null;
      if (!usersOf(draft).length) {
        // Первый пользователь сервиса — администратор.
        const id = `user-${makeId()}`;
        user = {
          id,
          name: normalizeName("", BOOTSTRAP_ADMIN_NAME),
          role: "admin",
          createdAt: now(),
          disabled: false,
          login: "",
          passwordHash: "",
          serviceCenterId: ""
        };
        draft.users[id] = user;
      } else if (session.userId && activeUser(draft, session.userId)) {
        user = activeUser(draft, session.userId);
      } else if (device && draft.devices[device] && activeUser(draft, draft.devices[device].userId)) {
        user = activeUser(draft, draft.devices[device].userId);
      }

      session.status = "approved";
      session.userId = user ? user.id : null;
      session.bootstrap = false;
      if (device) session.deviceId = device;
      if (label) session.deviceLabel = label;
      if (user && device) {
        draft.devices[device] = { userId: user.id, linkedAt: now(), label };
      }
      return {
        ok: true,
        user: user ? publicUser(user) : null,
        linkRequired: !user,
        requiresBootstrap: !usersOf(draft).length
      };
    });
  }

  /**
   * Опрос статуса: пара sessionId + claimToken. Cookie выдаётся один раз, только
   * если сессия уже привязана к активному пользователю. Новое устройство не
   * привязывается к администратору автоматически: статус link_required ждёт
   * код приглашения.
   */
  async function status(sessionId, claimToken, res, req, options = {}) {
    const peek = Boolean(options && options.peek === true);
    let issuedToken = null;
    let issuedUser = null;

    const result = await store.update((draft) => {
      prune(draft);
      if (typeof sessionId !== "string" || !sessionId || typeof claimToken !== "string" || !claimToken) {
        return { ok: false, status: "unavailable" };
      }
      const session = draft.qrSessions[hash("qr-session", sessionId)];
      if (!session) return { ok: false, status: "unavailable" };
      if (typeof session.claimHash !== "string" || hash("qr-claim", claimToken) !== session.claimHash) {
        return { ok: false, status: "unavailable" };
      }
      if (session.expiresAt <= now()) return statusResult("expired", session.expiresAt);
      if (session.status === "approved") {
        let user = session.userId ? activeUser(draft, session.userId) : null;
        if (!user && session.deviceId && draft.devices[session.deviceId]) {
          const deviceUser = activeUser(draft, draft.devices[session.deviceId].userId);
          if (deviceUser) {
            user = deviceUser;
            session.userId = deviceUser.id;
          }
        }
        if (!user) {
          // Новое устройство: сам по себе вход не привязывается к администратору.
          return statusResult("link_required", session.expiresAt, {
            linkRequired: true,
            // Пока ни у кого нет пароля (старая установка), предлагается
            // явный первичный вход администратором, чтобы задать пароли.
            canRecover: !anyPassword(draft)
          });
        }
        if (session.cookieIssued) return statusResult("used", session.expiresAt, { user: publicUser(user) });
        if (peek) return statusResult("approved", session.expiresAt, { user: publicUser(user) });
        if (!res?.setHeader) return statusResult("approved", session.expiresAt, { user: publicUser(user) });

        const token = makeId();
        if (!token) return statusResult("approved", session.expiresAt, { user: publicUser(user) });
        issuedToken = token;
        issuedUser = user;
        draft.authSessions[hash("auth-token", issuedToken)] = {
          createdAt: now(),
          expiresAt: now() + authTtlMs,
          userId: user.id
        };
        session.cookieIssued = true;
        return statusResult("approved", session.expiresAt, { user: publicUser(user) });
      }
      if (session.status === "cancelled") return statusResult("expired", session.expiresAt);
      return statusResult(session.status, session.expiresAt);
    });

    if (issuedToken && res?.setHeader && issuedUser) {
      setSessionCookie(req, res, issuedToken);
    }
    return result;
  }

  /**
   * Привязка подтверждённой QR-сессии к сотруднику по одноразовому коду
   * приглашения. Код выдаёт администратор; после привязки устройство
   * запоминается и повторный QR входит под этим сотрудником.
   */
  async function linkWithInvite(sessionId, claimToken, codeInput) {
    const code = String(codeInput ?? "").trim().toUpperCase();
    if (!code) throw new HttpError(400, "Введите код приглашения");
    return store.update((draft) => {
      prune(draft);
      const { session, error } = readQrSession(draft, sessionId, claimToken);
      if (!session) {
        throw new HttpError(
          400,
          error === "expired"
            ? "Код входа истёк. Создайте новый QR в расширении."
            : "Код входа не найден. Создайте новый QR в расширении."
        );
      }
      if (session.status !== "approved") {
        throw new HttpError(409, "Сначала подтвердите вход в расширении");
      }
      if (session.cookieIssued) throw new HttpError(409, "Этот вход уже использован");
      if (session.userId && activeUser(draft, session.userId)) {
        return { ok: true, status: "approved", user: publicUser(activeUser(draft, session.userId)) };
      }
      const key = hash("user-invite", code);
      const invite = draft.userInvites[key];
      if (!invite || invite.expiresAt <= now()) {
        throw new HttpError(400, "Код приглашения не подходит или истёк");
      }
      const user = activeUser(draft, invite.userId);
      if (!user) throw new HttpError(400, "Код приглашения не подходит или истёк");
      delete draft.userInvites[key];
      session.userId = user.id;
      if (session.deviceId) {
        draft.devices[session.deviceId] = {
          userId: user.id,
          linkedAt: now(),
          label: session.deviceLabel || ""
        };
      }
      return { ok: true, status: "approved", user: publicUser(user) };
    });
  }

  /**
   * Явный первичный вход администратора для старой установки, где пароли ещё
   * не заданы. QR уже подтверждён локальным расширением; вход перестаёт
   * работать, как только у любого пользователя появляется пароль.
   */
  async function recoverAdmin(sessionId, claimToken) {
    return store.update((draft) => {
      prune(draft);
      const { session, error } = readQrSession(draft, sessionId, claimToken);
      if (!session) {
        throw new HttpError(
          400,
          error === "expired"
            ? "Код входа истёк. Создайте новый QR в расширении."
            : "Код входа не найден. Создайте новый QR в расширении."
        );
      }
      if (session.status !== "approved") {
        throw new HttpError(409, "Сначала подтвердите вход в расширении");
      }
      if (session.cookieIssued) throw new HttpError(409, "Этот вход уже использован");
      if (session.userId && activeUser(draft, session.userId)) {
        return { ok: true, status: "approved", user: publicUser(activeUser(draft, session.userId)) };
      }
      if (anyPassword(draft)) {
        throw new HttpError(409, "Пароли уже заданы — войдите по логину и паролю");
      }
      const first = usersOf(draft)
        .filter((user) => user && !user.disabled)
        .sort((a, b) => Number(a.createdAt || 0) - Number(b.createdAt || 0))[0];
      if (!first) throw new HttpError(404, "Нет активных пользователей");
      session.userId = first.id;
      if (session.deviceId) {
        draft.devices[session.deviceId] = {
          userId: first.id,
          linkedAt: now(),
          label: session.deviceLabel || ""
        };
      }
      return { ok: true, status: "approved", user: publicUser(first) };
    });
  }

  /** Вход по логину и паролю: роль и имя берутся из аккаунта на сервере. */
  async function loginWithPassword(input = {}, req, res) {
    const login = String(input.login ?? "").trim().toLocaleLowerCase("ru");
    const password = String(input.password ?? "");
    const outcome = await store.update((draft) => {
      prune(draft);
      if (!login || !password) return { error: "Введите логин и пароль" };
      const user = usersOf(draft).find(
        (item) => String(item.login || "").toLocaleLowerCase("ru") === login
      );
      if (!user || user.disabled || !verifyPassword(password, user.passwordHash)) {
        return { error: "Неверный логин или пароль" };
      }
      const token = makeId();
      if (!token) return { error: "Не удалось создать сессию" };
      draft.authSessions[hash("auth-token", token)] = {
        createdAt: now(),
        expiresAt: now() + authTtlMs,
        userId: user.id
      };
      return { token, user: publicUser(user) };
    });
    if (outcome.error) throw new HttpError(401, outcome.error);
    setSessionCookie(req, res, outcome.token);
    return { ok: true, user: outcome.user };
  }

  /** Текущий пользователь по cookie; null — сессии нет или она отключена. */
  async function currentUser(req) {
    const token = readCookie(req, cookieName);
    if (!token) return null;
    const state = await store.read();
    const session = state.authSessions[hash("auth-token", token)];
    if (!session || session.expiresAt <= now() || !session.userId) return null;
    const user = state.users[session.userId];
    if (!user || user.disabled) return null;
    return publicUser(user);
  }

  async function isAuthorized(req) {
    return Boolean(await currentUser(req));
  }

  async function canConfirm(req) {
    return isLocalHostHeader(req?.headers?.host);
  }

  async function logout(req, res) {
    const token = readCookie(req, cookieName);
    if (token) {
      await store.update((draft) => {
        delete draft.authSessions[hash("auth-token", token)];
      });
    }
    if (res?.setHeader) {
      const parts = [`${cookieName}=`, "HttpOnly", "SameSite=Lax", "Path=/", "Max-Age=0"];
      if (isHttpsRequest(req)) parts.push("Secure");
      res.setHeader("Set-Cookie", parts.join("; "));
    }
    return { ok: true };
  }

  async function listUsers() {
    const state = await store.read();
    return usersOf(state)
      .map(publicUser)
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  }

  /**
   * Подтягивает ФИО и сервисный центр из справочника CRM в аккаунты «Людей».
   * Логин, пароль, роль и смены остаются на месте: меняется только имя
   * (до полного ФИО) и привязка к сервису. Возвращает найденные пары.
   */
  async function syncDirectory(directory) {
    const employees = Array.isArray(directory?.employees) ? directory.employees : [];
    if (!employees.length) return new Map();
    const state = await store.read();
    const matches = matchDirectoryAccounts(usersOf(state), employees);
    const cleanName = (value) => String(value ?? "").trim().replace(/\s+/g, " ").slice(0, 80);
    const cleanCenter = (value) => String(value ?? "").trim().slice(0, 100);
    let changed = false;
    for (const [userId, person] of matches) {
      const user = state.users[userId];
      if (!user) continue;
      const name = cleanName(person.name);
      const center = cleanCenter(person.serviceCenterId);
      if (name && user.name !== name) changed = true;
      if (center && user.serviceCenterId !== center) changed = true;
    }
    if (changed) {
      await store.update((draft) => {
        for (const [userId, person] of matches) {
          const user = draft.users[userId];
          if (!user) continue;
          const name = cleanName(person.name);
          const center = cleanCenter(person.serviceCenterId);
          if (name) user.name = name;
          if (center) user.serviceCenterId = center;
        }
      });
    }
    return matches;
  }

  /** Приглашение сотрудника: код показывается один раз и хранится хешем. */
  async function issueInvite(userId) {
    return store.update((draft) => {
      prune(draft);
      const user = activeUser(draft, userId);
      if (!user) throw new HttpError(404, "Пользователь не найден");
      const code = makeCode(makeId);
      const expiresAt = now() + inviteTtlMs;
      draft.userInvites[hash("user-invite", code)] = {
        userId: user.id,
        createdAt: now(),
        expiresAt
      };
      return { ok: true, code, expiresAt: new Date(expiresAt).toISOString(), user: publicUser(user) };
    });
  }

  async function createUser({
    name,
    role = "manager",
    login = undefined,
    password = undefined,
    serviceCenterId = ""
  } = {}) {
    const cleanRole = USER_ROLES.includes(role) ? role : "manager";
    const cleanName = normalizeName(name, "");
    if (!cleanName) throw new HttpError(400, "Укажите имя пользователя");
    const cleanLogin = login === undefined ? "" : normalizeLogin(login);
    const cleanPassword = password === undefined ? "" : normalizePassword(password);
    if (cleanLogin && !cleanPassword) throw new HttpError(400, "Укажите пароль для этого логина");
    const passwordHash = cleanPassword ? hashPassword(cleanPassword) : "";
    const center = String(serviceCenterId ?? "").trim().slice(0, 100);
    const created = await store.update((draft) => {
      prune(draft);
      ensureLoginFree(draft, cleanLogin);
      const id = `user-${makeId()}`;
      const user = {
        id,
        name: cleanName,
        role: cleanRole,
        createdAt: now(),
        disabled: false,
        login: cleanLogin,
        passwordHash,
        serviceCenterId: center
      };
      draft.users[id] = user;
      return { ok: true, user: publicUser(user) };
    });
    const invite = await issueInvite(created.user.id);
    return { ...created, invite: { code: invite.code, expiresAt: invite.expiresAt } };
  }

  async function patchUser(userId, patch = {}) {
    return store.update((draft) => {
      prune(draft);
      const user = draft.users[userId];
      if (!user) throw new HttpError(404, "Пользователь не найден");
      if (patch.name !== undefined) user.name = normalizeName(patch.name, user.name);
      if (patch.role !== undefined && USER_ROLES.includes(patch.role)) user.role = patch.role;
      if (patch.serviceCenterId !== undefined) {
        user.serviceCenterId = String(patch.serviceCenterId ?? "").trim().slice(0, 100);
      }
      if (patch.login !== undefined) {
        const login = normalizeLogin(patch.login);
        if (!login) throw new HttpError(400, "Укажите логин");
        ensureLoginFree(draft, login, user.id);
        if (!user.passwordHash && patch.password === undefined) {
          throw new HttpError(400, "Укажите пароль для этого логина");
        }
        user.login = login;
      }
      if (patch.password !== undefined) {
        const password = normalizePassword(patch.password);
        if (!user.login && patch.login === undefined) {
          throw new HttpError(400, "Сначала задайте логин");
        }
        user.passwordHash = hashPassword(password);
      }
      if (patch.disabled !== undefined) {
        const disabled = Boolean(patch.disabled);
        if (disabled) {
          const admins = usersOf(draft).filter((item) => item.role === "admin" && !item.disabled);
          if (user.role === "admin" && admins.length <= 1) {
            throw new HttpError(409, "Нельзя заблокировать последнего администратора");
          }
        }
        user.disabled = disabled;
      }
      return { ok: true, user: publicUser(user) };
    });
  }

  return {
    start,
    status,
    confirm,
    linkWithInvite,
    recoverAdmin,
    loginWithPassword,
    logout,
    setup,
    currentUser,
    isAuthorized,
    canConfirm,
    listUsers,
    syncDirectory,
    createUser,
    patchUser,
    issueInvite
  };
}
