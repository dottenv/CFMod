// Точка сборки service worker: подписки chrome.*, будильники и bootstrap.
// Сама логика живёт в доменных модулях background/*.js.

import { BROADCAST_DEFAULT_URL } from "../shared/endpoints.js";
import { createKernel } from "../core/registry.js";
import { createLogger } from "../core/logger.js";
import { AUTOLOAD_MODULES } from "../modules/autoload.js";
import { initBackendClient } from "../shared/backend-client.js";
import { KEEPALIVE_ALARM } from "../shared/supplier-tabs.js";
import {
  AUTO_CHECK_ALARM,
  notifyCrmfix,
  getSettings,
  saveSettings,
  syncAlarm,
  syncKeepAliveAlarm
} from "./settings.js";
import {
  BROADCASTS_ALARM,
  BROADCAST_URLS_KEY,
  BROADCASTS_NOTIFY_PREFIX,
  performBroadcastsCheck,
  syncBroadcastsAlarm
} from "./broadcasts.js";
import { keepSupplierTabsAlive } from "./suppliers.js";
import { processCourierCommands, pushCourierJobs, syncCourierDirectory } from "./courier.js";
import { watchOrderStatuses, pushOrdersIndex, writeTaskSyncMarker } from "./orders.js";
import { runApply, runCheck, handleNotificationButton, handleNotificationClick } from "./reconcile.js";
import {
  readRemoteSettings,
  ensureRemoteSync,
  pullRemoteTasks,
  queueRemoteUpsert,
  queueRemoteDelete
} from "./remote.js";
import { hasCrmfixSession } from "./session.js";
import { configureTodoEffects, cleanupCompletedTasks, TODO_CLEANUP_ALARM } from "./todo.js";
import { createMessageRouter } from "./messages.js";

// Побочные эффекты todo-мутаций живут в orders/remote; связываем их здесь,
// в точке сборки, чтобы todo.js не импортировал их напрямую.
configureTodoEffects({ writeTaskSyncMarker, queueRemoteUpsert, queueRemoteDelete });

const REMOTE_SYNC_ALARM = "cfmod-remote-sync";
// Короткий fallback-опрос на случай, если SSE-канал не доставил ревизию.
const REMOTE_RESYNC_ALARM = "cfmod-remote-resync";
// Следим за статусами заказов и обновляем индекс для веб-планера.
const ORDER_STATUS_WATCH_ALARM = "cfmod-order-status-watch";
const ORDERS_INDEX_ALARM = "cfmod-orders-index";
// Курьер: выполнение команд прихода из веб-клиента.
const COURIER_ALARM = "cfmod-courier";

chrome.notifications.onClicked.addListener(async (notificationId) => {
  if (!notificationId.startsWith(BROADCASTS_NOTIFY_PREFIX)) return;
  await chrome.notifications.clear(notificationId);
  const id = notificationId.slice(BROADCASTS_NOTIFY_PREFIX.length);
  const stored = await chrome.storage.local.get({ [BROADCAST_URLS_KEY]: {} });
  const urls = stored[BROADCAST_URLS_KEY] || {};
  await chrome.tabs.create({ url: urls[id] || BROADCAST_DEFAULT_URL });
});

// Уведомления сверки: кнопки «Провести»/«Открыть CrmFix» и клик по плашке.
chrome.notifications.onButtonClicked.addListener(handleNotificationButton);
chrome.notifications.onClicked.addListener(handleNotificationClick);


/**
 * Два будильника remote-канала:
 *   cfmod-remote-sync  — редкая проверка конфига/доступности (раз в 5 минут);
 *   cfmod-remote-resync — короткий fallback-опрос (раз в 0.5 минуты), только
 *                         pull, без health-запроса и без проверки сессии CRM.
 * Основной канал — SSE /api/stream, эти alarms страхуют пропущенные события.
 */
async function syncRemoteAlarm() {
  const current = await chrome.alarms.get(REMOTE_SYNC_ALARM);
  if (!current || current.periodInMinutes !== 5) {
    await chrome.alarms.create(REMOTE_SYNC_ALARM, { periodInMinutes: 5, delayInMinutes: 1 });
  }
  const resync = await chrome.alarms.get(REMOTE_RESYNC_ALARM);
  if (!resync || resync.periodInMinutes !== 0.5) {
    await chrome.alarms.create(REMOTE_RESYNC_ALARM, { periodInMinutes: 0.5, delayInMinutes: 0.5 });
  }
}

/** Два фоновых наблюдателя: статусы заказов и индекс для веб-планера. */
async function syncOrderAutomationAlarms() {
  const watch = await chrome.alarms.get(ORDER_STATUS_WATCH_ALARM);
  if (!watch || watch.periodInMinutes !== 2) {
    await chrome.alarms.create(ORDER_STATUS_WATCH_ALARM, {
      periodInMinutes: 2,
      delayInMinutes: 0.5
    });
  }
  const index = await chrome.alarms.get(ORDERS_INDEX_ALARM);
  if (!index || index.periodInMinutes !== 5) {
    await chrome.alarms.create(ORDERS_INDEX_ALARM, { periodInMinutes: 5, delayInMinutes: 1 });
  }
}


// ---------- авто-проверка ----------


/**
 * Сообщить открытым вкладкам CrmFix, что автосверка нашла расхождения:
 * контент-скрипт показывает подтверждение прямо на странице, без системного
 * уведомления.
 */
async function notifyCrmfixReconcileReady(state) {
  if (!state || !(Number(state.issues) > 0)) return;
  await notifyCrmfix({ type: "CFMOD_RECONCILE_READY" });
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === REMOTE_SYNC_ALARM) {
    try { await ensureRemoteSync(); } catch (_) { /* офлайн — тихо */ }
    return;
  }
  if (alarm.name === REMOTE_RESYNC_ALARM) {
    // Fallback-опрос не зависит от сессии CRM и не дёргает health-канал.
    try {
      const settings = await readRemoteSettings();
      if (settings.enabled) await pullRemoteTasks();
    } catch (_) { /* офлайн — тихо */ }
    return;
  }
  if (alarm.name === BROADCASTS_ALARM) {
    // Рассылки — не фон до входа: не дёргаем remote-канал на форме логина.
    if (!(await hasCrmfixSession())) return;
    try { await performBroadcastsCheck(); } catch (_) { /* офлайн — тихо */ }
    return;
  }
  if (alarm.name === KEEPALIVE_ALARM) {
    if (!(await hasCrmfixSession())) return;
    try { await keepSupplierTabsAlive(); } catch (_) { /* нет вкладок/доступа — тихо */ }
    return;
  }
  if (alarm.name === ORDER_STATUS_WATCH_ALARM) {
    if (!(await hasCrmfixSession())) return;
    try { await watchOrderStatuses(); } catch (_) { /* офлайн — тихо */ }
    return;
  }
  if (alarm.name === ORDERS_INDEX_ALARM) {
    if (!(await hasCrmfixSession())) return;
    try { await pushOrdersIndex(); } catch (_) { /* нет конфига/сервера — тихо */ }
    return;
  }
  if (alarm.name === TODO_CLEANUP_ALARM) {
    try { await cleanupCompletedTasks(); } catch (_) { /* storage/remote недоступны — повторим */ }
    return;
  }
  if (alarm.name === COURIER_ALARM) {
    if (!(await hasCrmfixSession())) return;
    try {
      const stored = await chrome.storage.local.get({ cfCourierDirectoryAt: 0 });
      if (Date.now() - Number(stored.cfCourierDirectoryAt) >= 6 * 60 * 60 * 1000) {
        const sync = await syncCourierDirectory();
        if (sync && sync.ok) await chrome.storage.local.set({ cfCourierDirectoryAt: Date.now() });
      }
    } catch (_) { /* справочник обновится позже */ }
    try { await processCourierCommands(); } catch (_) { /* повторит следующий будильник */ }
    return;
  }
  if (alarm.name !== AUTO_CHECK_ALARM) return;
  if (!(await hasCrmfixSession())) return;
  try {
    const settings = await getSettings();
    // Режим обязателен и выбирается в настройках: курьер или автономный приход.
    const autonomous = settings.checkMode === "autonomous" && settings.disableAutoApply !== true;
    // Автосверка сама выполняет приход только в автономном режиме.
    const state = autonomous
      ? await runApply()
      : await runCheck({ notify: true });
    // Расхождения есть — просим открытые вкладки CrmFix подтвердить их на месте.
    await notifyCrmfixReconcileReady(state);
    // Недостающие позиции становятся заданиями курьера в веб-клиенте.
    await pushCourierJobs(state).catch(() => {});
    // Автономный режим дожимает команды прихода.
    if (autonomous) await processCourierCommands().catch(() => {});
  } catch (_) {
    /* нет доступа к CrmFix — просто ждём следующего раза */
  }
});


/**
 * Разовая чистка старых данных автологина: логины/пароли в связках больше не
 * используются. Пароли хранились в открытом виде в chrome.storage.local —
 * при первом запуске перезаписываем связки уже без них.
 */
async function purgeLegacyCredentials() {
  try {
    const stored = await chrome.storage.local.get({ settings: null });
    const links = stored.settings && stored.settings.supplierLinks;
    if (!Array.isArray(links)) return;
    const hasCredentials = links.some(
      (l) => l && (l.login || l.password || Object.prototype.hasOwnProperty.call(l, "autoLogin"))
    );
    if (hasCredentials) await saveSettings({ supplierLinks: links });
  } catch (_) {
    /* настройки ещё не готовы — почистим при следующем запуске */
  }
}


let modulesKernel = null;
let modulesStartPromise = null;

/**
 * Автозагрузка модулей. Идемпотентна: повторный вызов возвращает тот же старт,
 * поэтому bootstrap, onInstalled и ручная диагностика не плодят экземпляры.
 */
async function startModules() {
  if (modulesStartPromise) return modulesStartPromise;
  modulesStartPromise = (async () => {
    modulesKernel = createKernel({
      modules: AUTOLOAD_MODULES,
      logger: createLogger({ level: "warn", scope: "cfmod" })
    });
    const report = await modulesKernel.start();
    return report;
  })();
  return modulesStartPromise;
}


async function bootstrap() {
  // Модули стартуют первыми и не блокируют основной сценарий: ошибка одного
  // из них остаётся в отчёте, а расширение продолжает работать локально.
  await startModules().catch(() => {});
  await purgeLegacyCredentials();
  const settings = await getSettings();
  await syncAlarm(settings);
  await syncKeepAliveAlarm(settings);
  // Готовые задачи планера чистим раз в час и сразу при старте.
  await chrome.alarms.create(TODO_CLEANUP_ALARM, { periodInMinutes: 60, delayInMinutes: 5 });
  try { await cleanupCompletedTasks(); } catch (_) { /* повторит будильник */ }
  // Курьер: команды прихода проверяем раз в минуту; справочник обновляем
  // не чаще раза в 6 часов, чтобы не дёргать CRM на каждом тике.
  await chrome.alarms.create(COURIER_ALARM, { periodInMinutes: 1, delayInMinutes: 1 });
  await syncBroadcastsAlarm();
  await syncRemoteAlarm();
  await syncOrderAutomationAlarms();
  await initBackendClient();
  // Авто-режим: адрес из конфига инсталлятора, проба сервера и первая
  // синхронизация. Ждём завершения, иначе воркер MV3 может остановиться
  // посреди запроса; очередь пережила перезапуск и уйдёт следующим батчем.
  try {
    await ensureRemoteSync();
  } catch (_) {
    /* конфиг ещё не записан или сервер недоступен — тихий локальный режим */
  }
}

chrome.runtime.onStartup.addListener(bootstrap);
chrome.runtime.onInstalled.addListener(bootstrap);
bootstrap();

// Роутер сообщений регистрируется здесь, а не внутри messages.js:
// все подписки chrome.* собраны в точке сборки.
const handleMessage = createMessageRouter({ startModules });
chrome.runtime.onMessage.addListener(handleMessage);
