/**
 * Хранилище DECISIONS.localStorage === "json-atomic":
 * JSON-файл, in-memory состояние, mutex, запись во временный файл + atomic rename.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { createMutex } from "./mutex.js";
import { KP_PRICING_DEFAULT, normalizeKpPricing } from "./kp-pricing.js";
import { newId } from "./util.js";

function emptyState(deviceId) {
  return {
    v: 1,
    revision: 0,
    tasks: {},
    appliedClients: {},
    qrSessions: {},
    authSessions: {},
    // Аккаунты веб-клиента и привязанные устройства (QR-верификация).
    users: {},
    devices: {},
    userInvites: {},
    lastSyncAt: null,
    lastError: null,
    kpPricing: { ...KP_PRICING_DEFAULT, discountTiers: KP_PRICING_DEFAULT.discountTiers.map((x) => ({ ...x })), lineRules: { _default: { ...KP_PRICING_DEFAULT.lineRules._default }, workRules: {} } },
    // График работы: табель смен по месяцам, сервисам и сотрудникам.
    schedule: { updatedAt: null, months: {}, templates: [] },
    // Web Push: ключи VAPID и подписки браузеров создаются локально,
    // секреты в репозиторий не попадают.
    webPush: { vapid: null, subscriptions: [] },
    outbox: [],
    deviceId: deviceId || newId(),
    // Курьер: справочник СЦ/сотрудников от расширения, задания и команды
    // на оприходование, которые выполняет расширение (у него токен CRM).
    courier: {
      directory: { updatedAt: null, serviceCenters: [], employees: [] },
      jobs: {},
      commands: {}
    },
    cache: {
      announcements: [],
      releases: [],
      commands: [],
      commandIds: [],
      orders: [],
      lastPollAt: null,
      lastManifestError: null,
      appliedReleaseVersion: null
    }
  };
}

function normalizeState(parsed, preferredDeviceId) {
  const base = emptyState(preferredDeviceId);
  if (!parsed || typeof parsed !== "object") return base;
  return {
    ...base,
    ...parsed,
    v: 1,
    revision: Number.isInteger(parsed.revision) && parsed.revision >= 0 ? parsed.revision : 0,
    tasks: parsed.tasks && typeof parsed.tasks === "object" ? parsed.tasks : {},
    appliedClients:
      parsed.appliedClients && typeof parsed.appliedClients === "object"
        ? parsed.appliedClients
        : {},
    qrSessions:
      parsed.qrSessions && typeof parsed.qrSessions === "object" ? parsed.qrSessions : {},
    // Сессии прежней схемы («просто QR», без пользователя) недействительны:
    // хранилище чистится при загрузке, вход выполняется заново.
    authSessions: Object.fromEntries(
      Object.entries(parsed.authSessions && typeof parsed.authSessions === "object" ? parsed.authSessions : {}).filter(
        ([, session]) => session && typeof session === "object" && typeof session.userId === "string" && session.userId
      )
    ),
    users: parsed.users && typeof parsed.users === "object" ? parsed.users : {},
    devices: parsed.devices && typeof parsed.devices === "object" ? parsed.devices : {},
    userInvites:
      parsed.userInvites && typeof parsed.userInvites === "object" ? parsed.userInvites : {},
    kpPricing: normalizeKpPricing(parsed.kpPricing),
    schedule: {
      updatedAt:
        typeof parsed.schedule?.updatedAt === "string" ? parsed.schedule.updatedAt : null,
      months:
        parsed.schedule?.months && typeof parsed.schedule.months === "object"
          ? parsed.schedule.months
          : {},
      templates: Array.isArray(parsed.schedule?.templates)
        ? parsed.schedule.templates.filter(
            (item) => item && typeof item.id === "string" && typeof item.name === "string" && item.shift
          )
        : []
    },
    webPush: {
      vapid:
        parsed.webPush?.vapid &&
        typeof parsed.webPush.vapid === "object" &&
        typeof parsed.webPush.vapid.publicKey === "string" &&
        typeof parsed.webPush.vapid.privateKey === "object"
          ? parsed.webPush.vapid
          : null,
      subscriptions: Array.isArray(parsed.webPush?.subscriptions)
        ? parsed.webPush.subscriptions.filter(
            (item) => item && typeof item.endpoint === "string" && item.keys && typeof item.keys === "object"
          )
        : []
    },
    outbox: Array.isArray(parsed.outbox) ? parsed.outbox : [],
    courier: {
      ...base.courier,
      ...(parsed.courier && typeof parsed.courier === "object" ? parsed.courier : {}),
      directory: {
        ...base.courier.directory,
        ...(parsed.courier?.directory && typeof parsed.courier.directory === "object"
          ? parsed.courier.directory
          : {})
      },
      jobs: parsed.courier?.jobs && typeof parsed.courier.jobs === "object" ? parsed.courier.jobs : {},
      commands:
        parsed.courier?.commands && typeof parsed.courier.commands === "object"
          ? parsed.courier.commands
          : {}
    },
    cache: {
      ...base.cache,
      ...(parsed.cache && typeof parsed.cache === "object" ? parsed.cache : {}),
      // Старые state.json не знают об этом поле: дефолт не должен терять остальной кеш.
      orders: Array.isArray(parsed.cache?.orders) ? parsed.cache.orders : []
    },
    deviceId:
      typeof parsed.deviceId === "string" && parsed.deviceId
        ? parsed.deviceId
        : base.deviceId
  };
}

export async function createStore({ file, deviceId } = {}) {
  if (!file) throw new Error("Не задан путь к файлу состояния");
  const stateFile = path.resolve(file);
  const withLock = createMutex();
  const listeners = new Set();
  let state = null;
  let loadPromise = null;

  async function persist(draft) {
    const dir = path.dirname(stateFile);
    await fs.mkdir(dir, { recursive: true });
    const tmp = path.join(dir, `.${path.basename(stateFile)}.${newId()}.tmp`);
    const handle = await fs.open(tmp, "w");
    try {
      await handle.writeFile(JSON.stringify(draft), "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await fs.rename(tmp, stateFile);
    } catch (error) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw error;
    }
  }

  async function load() {
    try {
      const raw = await fs.readFile(stateFile, "utf8");
      state = normalizeState(JSON.parse(raw), deviceId);
    } catch (error) {
      if (error?.code !== "ENOENT") {
        await fs
          .rename(stateFile, `${stateFile}.corrupt-${Date.now()}`)
          .catch(() => {});
      }
      state = normalizeState(null, deviceId);
      await persist(state);
    }
  }

  function ensureLoaded() {
    if (!loadPromise) loadPromise = load();
    return loadPromise;
  }

  function emit(type, payload) {
    for (const listener of [...listeners]) {
      try {
        listener(type, payload);
      } catch {
        /* слушатели не должны ломать мутацию */
      }
    }
  }

  async function read() {
    await ensureLoaded();
    return structuredClone(state);
  }

  /**Mutator получает глубокую копию и массив событий для realtime. */
  async function update(mutator) {
    await ensureLoaded();
    return withLock(async () => {
      const draft = structuredClone(state);
      const events = [];
      const result = await mutator(draft, events);
      await persist(draft);
      state = draft;
      for (const event of events) emit(event.type, event.payload);
      return result;
    });
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return { read, update, subscribe, emit, ensureLoaded, file: stateFile };
}
