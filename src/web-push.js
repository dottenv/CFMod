/**
 * Web Push для веб-клиента CFMod.
 *
 * Ключи VAPID создаются один раз и хранятся в локальном state.json рядом с
 * остальными данными сервера. Публичный ключ отдаётся браузеру, приватный
 * используется только для подписи токена VAPID — наружу он не попадает. Отправка идёт
 * напрямую в push-сервис браузера (Endpoint из подписки), поэтому дополнительный
 * аккаунт или внешний сервис не нужен.
 */
import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  createSign,
  generateKeyPairSync,
  hkdfSync,
  randomBytes
} from "node:crypto";
import { PushSubscriptionSchema } from "./schemas.js";
import { HttpError, newId, nowIso, safeLog } from "./util.js";

const VAPID_SUBJECT = process.env.CFMOD_VAPID_SUBJECT || "mailto:cfmod@localhost";

function b64url(value) {
  return Buffer.from(value).toString("base64url");
}

function rawPublicKey(jwk) {
  return Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x, "base64url"),
    Buffer.from(jwk.y, "base64url")
  ]);
}

function originOf(endpoint) {
  try {
    return new URL(endpoint).origin;
  } catch {
    return "";
  }
}

function emptyConfig() {
  return { vapid: null, subscriptions: [] };
}

function normalizeConfig(value) {
  const base = emptyConfig();
  if (!value || typeof value !== "object") return base;
  const vapid =
    value.vapid &&
    typeof value.vapid === "object" &&
    typeof value.vapid.publicKey === "string" &&
    typeof value.vapid.privateKey === "object"
      ? { publicKey: value.vapid.publicKey, privateKey: value.vapid.privateKey }
      : null;
  return {
    vapid,
    subscriptions: Array.isArray(value.subscriptions)
      ? value.subscriptions.filter(
          (item) => item && typeof item.endpoint === "string" && item.keys && typeof item.keys === "object"
        )
      : []
  };
}

function signVapidToken(privateJwk, audience) {
  const header = { alg: "ES256" };
  const payload = {
    aud: audience,
    exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
    sub: VAPID_SUBJECT
  };
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const key = createPrivateKey({ key: privateJwk, format: "jwk" });
  const signature = createSign("SHA256").update(input).sign(key);
  return `${input}.${signature.toString("base64url")}`;
}

/** RFC 8291: aes128gcm-шифрование одного небольшого сообщения. */
function encryptPayload(subscription, payload) {
  const uaPublic = Buffer.from(subscription.keys.p256dh, "base64url");
  const auth = Buffer.from(subscription.keys.auth, "base64url");
  if (uaPublic.length !== 65 || auth.length !== 32) {
    throw new HttpError(400, "Некорректный ключ подписки");
  }

  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const salt = randomBytes(16);
  const ikm = Buffer.from(
    hkdfSync("sha256", shared, salt, Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, auth]), 32)
  );
  const cek = Buffer.from(
    hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16)
  );
  const nonce = Buffer.from(
    hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12)
  );

  const recordSize = Buffer.alloc(4);
  recordSize.writeUInt32BE(4096);
  const header = Buffer.concat([salt, recordSize, Buffer.from([asPublic.length]), asPublic]);
  const plain = Buffer.concat([Buffer.from(JSON.stringify(payload), "utf8"), Buffer.from([2])]);
  const cipher = createCipheriv("aes-128-gcm", cek, nonce, { authTagLength: 16 });
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  return Buffer.concat([header, encrypted]);
}

function normalizedName(value) {
  return String(value ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .toLocaleLowerCase("ru");
}

export function createWebPush({ store, fetchImpl = globalThis.fetch, logger = () => {} } = {}) {
  if (!store) throw new Error("createWebPush: нужен store");

  async function config() {
    const state = await store.read();
    const current = normalizeConfig(state.webPush);
    if (current.vapid) return current;
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const privateJwk = privateKey.export({ format: "jwk" });
    const publicJwk = publicKey.export({ format: "jwk" });
    const vapid = {
      publicKey: b64url(rawPublicKey(publicJwk)),
      privateKey: {
        kty: privateJwk.kty,
        crv: privateJwk.crv,
        x: privateJwk.x,
        y: privateJwk.y,
        d: privateJwk.d
      }
    };
    return store.update((draft) => {
      draft.webPush = { ...normalizeConfig(draft.webPush), vapid };
      return draft.webPush;
    });
  }

  async function publicKey() {
    const current = await config();
    return current.vapid.publicKey;
  }

  async function status() {
    const state = await store.read();
    const current = normalizeConfig(state.webPush);
    return { ok: true, configured: Boolean(current.vapid), subscriptions: current.subscriptions.length };
  }

  async function subscribe(body, user) {
    const parsed = PushSubscriptionSchema.safeParse(body);
    if (!parsed.success) throw new HttpError(400, "Некорректная push-подписка");
    if (!user) throw new HttpError(401, "Требуется авторизация");
    await config();
    const subscription = {
      id: newId(),
      endpoint: parsed.data.endpoint,
      keys: { p256dh: parsed.data.keys.p256dh, auth: parsed.data.keys.auth },
      expirationTime: parsed.data.expirationTime ?? null,
      clientId: String(body.clientId ?? "").slice(0, 100),
      userId: String(user.id ?? ""),
      userName: String(user.name ?? ""),
      createdAt: nowIso()
    };
    await store.update((draft) => {
      const current = normalizeConfig(draft.webPush);
      const others = current.subscriptions.filter((item) => item.endpoint !== subscription.endpoint);
      const existing = current.subscriptions.find((item) => item.endpoint === subscription.endpoint);
      if (existing) subscription.id = existing.id;
      draft.webPush = { ...current, subscriptions: [...others, subscription] };
      return { ok: true };
    });
    return { ok: true };
  }

  async function unsubscribe(body) {
    const endpoint = String(body?.endpoint ?? "");
    if (!endpoint) throw new HttpError(400, "Не указана push-подписка");
    await store.update((draft) => {
      const current = normalizeConfig(draft.webPush);
      draft.webPush = {
        ...current,
        subscriptions: current.subscriptions.filter((item) => item.endpoint !== endpoint)
      };
      return { ok: true };
    });
    return { ok: true };
  }

  async function removeSubscription(endpoint) {
    await unsubscribe({ endpoint });
  }

  async function send(subscription, payload, { ttl = 60, urgency = "normal" } = {}) {
    const current = await config();
    if (!current.vapid || !current.subscriptions.some((item) => item.endpoint === subscription.endpoint)) {
      return { sent: false, reason: "unknown" };
    }
    const audience = originOf(subscription.endpoint);
    if (!audience) return { sent: false, reason: "invalid-endpoint" };
    const token = signVapidToken(current.vapid.privateKey, audience);
    const body = encryptPayload(subscription, payload);
    try {
      const response = await fetchImpl(subscription.endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Encoding": "aes128gcm",
          "Content-Length": String(body.length),
          TTL: String(ttl),
          Urgency: urgency,
          Authorization: `vapid t=${token},k=${current.vapid.publicKey}`,
          "Crypto-Key": `p256ecdsa=${current.vapid.publicKey}`
        },
        body,
        signal: AbortSignal.timeout(10_000)
      });
      if (response.status === 404 || response.status === 410) {
        await removeSubscription(subscription.endpoint);
        return { sent: false, reason: "gone", status: response.status };
      }
      if (!response.ok) {
        safeLog(logger, "push.send-error", { status: response.status });
        return { sent: false, status: response.status };
      }
      return { sent: true, status: response.status };
    } catch (reason) {
      safeLog(logger, "push.send-failed", { error: errorName(reason) });
      return { sent: false, reason: "network" };
    }
  }

  function errorName(reason) {
    return reason?.name || reason?.code || "error";
  }

  /** Рассылка по имени исполнителя задачи. clientIds — инициаторы правки, им не шлём. */
  async function notifyTaskChanges({ tasks = [], clientIds = [] } = {}) {
    const state = await store.read();
    const current = normalizeConfig(state.webPush);
    if (!current.vapid || current.subscriptions.length === 0) return { sent: 0 };
    const ignored = new Set(clientIds.filter(Boolean));
    const byName = new Map();
    for (const subscription of current.subscriptions) {
      const name = normalizedName(subscription.userName);
      if (!name) continue;
      if (!byName.has(name)) byName.set(name, []);
      byName.get(name).push(subscription);
    }

    const targets = new Map();
    for (const task of tasks) {
      if (!task || task.deleted || !task.assignee) continue;
      const recipients = byName.get(normalizedName(task.assignee)) ?? [];
      for (const subscription of recipients) {
        if (ignored.has(subscription.clientId)) continue;
        targets.set(subscription.endpoint, {
          subscription,
          payload: {
            title: "Назначена задача",
            body: String(task.title ?? "Задача").slice(0, 300),
            url: "/",
            tag: `task-${task.id}`,
            taskId: task.id
          }
        });
      }
    }
    if (targets.size === 0) return { sent: 0 };
    const results = await Promise.allSettled(
      Array.from(targets.values()).map((target) =>
        send(target.subscription, target.payload, { ttl: 120, urgency: "high" })
      )
    );
    return {
      sent: results.filter((result) => result.status === "fulfilled" && result.value?.sent).length
    };
  }

  async function sendTest(user) {
    const state = await store.read();
    const current = normalizeConfig(state.webPush);
    const name = normalizedName(user?.name);
    const targets = current.subscriptions.filter(
      (subscription) => !name || normalizedName(subscription.userName) === name
    );
    if (!targets.length) return { sent: 0 };
    const results = await Promise.allSettled(
      targets.map((subscription) =>
        send(subscription, {
          title: "CFMod",
          body: "Push-уведомления включены и работают.",
          url: "/",
          tag: "cfmod-test"
        })
      )
    );
    return { sent: results.filter((result) => result.status === "fulfilled" && result.value?.sent).length };
  }

  return { config, publicKey, status, subscribe, unsubscribe, send, notifyTaskChanges, sendTest };
}
