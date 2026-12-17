/** Сборка server-local: хранилище, сервисы, HTTP-сервер. */
import { createHttpApp } from "./app.js";
import { config as defaultConfig } from "./config.js";
import { createCourier } from "./courier.js";
import { createMainClient } from "./main-client.js";
import { createOutbox } from "./outbox.js";
import { createAccounts } from "./accounts.js";
import { createRealtime } from "./realtime.js";
import { createSchedule } from "./schedule.js";
import { createStore } from "./storage.js";
import { createTodoService } from "./todo.js";
import { createUpdates } from "./updates.js";
import { createWebPush } from "./web-push.js";
import { safeLog } from "./util.js";

export async function createLocalServer(options = {}) {
  const config = options.config ?? defaultConfig;
  const logger = options.logger ?? (() => {});
  const store =
    options.store ??
    (await createStore({ file: options.dataFile ?? config.dataFile, deviceId: options.deviceId }));
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  let knownRevision = 0;
  const realtime = createRealtime({
    heartbeatMs: config.limits.sseHeartbeatMs,
    getRevision: () => knownRevision
  });

  const todo = createTodoService({ store });
  const outbox = createOutbox({
    store,
    fetchImpl,
    baseUrl: config.mainBaseUrl,
    extensionVersion: config.installedVersion,
    logger
  });
  const mainClient = createMainClient({
    store,
    outbox,
    fetchImpl,
    baseUrl: config.mainBaseUrl,
    pollIntervalMs: config.mainPollIntervalMs,
    installedVersion: config.installedVersion,
    logger
  });
  const accounts = createAccounts({ store, ttlMs: config.limits.qrTtlMs });
  const courier = createCourier({ store });
  const schedule = createSchedule({ store });
  const updates = createUpdates({
    store,
    mainClient,
    config,
    fetchImpl,
    baseUrl: config.mainBaseUrl,
    logger
  });
  const push = createWebPush({ store, fetchImpl, logger });

  const app = createHttpApp({
    config,
    store,
    todo,
    realtime,
    accounts,
    mainClient,
    outbox,
    updates,
    courier,
    schedule,
    push,
    logger
  });

  // revision для начального SSE-события читается из store до приёма соединений.
  await store.ensureLoaded();
  knownRevision = (await store.read()).revision;

  const unsubscribe = store.subscribe((type, payload) => {
    if (type === "revision" && payload?.revision !== undefined) knownRevision = payload.revision;
    realtime.publish(type, payload);
  });

  async function start() {
    if (app.server.listening) return;
    await new Promise((resolve, reject) => {
      app.server.once("error", reject);
      app.server.listen(config.port, config.host, resolve);
    });
    safeLog(logger, "server.start", { status: 200 });
    mainClient.start(config.mainPollEnabled, config.mainPollIntervalMs);
    if (config.outboxEnabled) outbox.start(config.outboxIntervalMs);
  }

  async function stop() {
    mainClient.stop();
    outbox.stop();
    unsubscribe();
    if (!app.server.listening) return;
    await new Promise((resolve) => {
      app.server.close(resolve);
      app.server.closeIdleConnections?.();
      app.server.closeAllConnections?.();
    });
  }

  return {
    ...app,
    store,
    todo,
    realtime,
    accounts,
    courier,
    schedule,
    push,
    mainClient,
    outbox,
    updates,
    start,
    stop
  };
}
