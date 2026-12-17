// Remote-канал: настройки, конфиг инсталлятора, токен и HTTP-вызовы.
// Токен уходит только в заголовке Authorization.
import { ENDPOINTS, LIMITS } from "../shared/endpoints.js";
import { networkErrorText } from "../shared/errors.js";
import { recordChannelStatus } from "./channel-status.js";
import { LOCAL_CONFIG_PATH, readLocalConfig } from "../shared/local-config.js";
import { buildRemoteTask, mergeRemoteTasks, normalizeRemoteSettings } from "../shared/todo/remote-client.js";
import {
  REMOTE_OUTBOX_KEY,
  ackRemoteChanges,
  enqueueRemoteChanges,
  failRemotePush,
  normalizeRemoteOutbox,
  outboxIsDue,
  takeRemoteBatch
} from "../shared/todo/remote-queue.js";
import {
  applyLocalTodoDelete,
  applyLocalTodoUpsert,
  readTodoState
} from "./todo.js";
import { notifyCrmfix } from "./settings.js";

const REMOTE_SETTINGS_KEY = "cfRemoteSettings";
// Отдельный remote-канал: адрес берётся из shared/local-web-url.json.
const REMOTE_SYNC_LIMIT = LIMITS.syncBatch;
// Реалтайм: MV3 service worker не может использовать EventSource, поэтому
// читаем SSE поток вручную через fetch + ReadableStream.getReader().
const REMOTE_STREAM_DEBOUNCE_MS = 250;
const REMOTE_STREAM_RECONNECT_MIN_MS = 1000;
const REMOTE_STREAM_RECONNECT_MAX_MS = 15000;
const REMOTE_STREAM_MAX_BUFFER = 64 * 1024;
const REMOTE_NEW_TASK_NOTIFY_LIMIT = 3;
const REMOTE_TIMEOUT_MS = LIMITS.remoteTimeoutMs;

async function readRemoteSettings() {
  const stored = await chrome.storage.local.get({ [REMOTE_SETTINGS_KEY]: null });
  return normalizeRemoteSettings(stored[REMOTE_SETTINGS_KEY]);
}

async function writeRemoteSettings(patch) {
  const current = await readRemoteSettings();
  const next = normalizeRemoteSettings({ ...current, ...(patch || {}) });
  await chrome.storage.local.set({ [REMOTE_SETTINGS_KEY]: next });
  return next;
}

/** Конфиг remote-канала берём только из файла, записанного инсталлятором. */
async function readRemoteConfig() {
  return await readLocalConfig({
    fetchImpl: fetch,
    configUrl: chrome.runtime.getURL(LOCAL_CONFIG_PATH)
  });
}

/** Адрес remote-канала берём только из файла, записанного инсталлятором. */
async function configuredRemoteBaseUrl() {
  const config = await readRemoteConfig();
  return config.apiPublicUrl;
}

/**
 * Токен локального API уходит только в заголовке Authorization.
 * Ни в логах, ни в ответах на chrome-сообщения он не участвует.
 */
async function remoteApiToken() {
  try {
    const config = await readRemoteConfig();
    return config.extensionApiToken || "";
  } catch (_) {
    return "";
  }
}

function remoteErrorText(err) {
  return String(err && err.message ? err.message : err || "Ошибка синхронизации").slice(0, 300);
}

async function remoteRequest(settings, path, init = {}) {
  const url = `${settings.baseUrl}${path}`;
  const token = await remoteApiToken();
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), REMOTE_TIMEOUT_MS) : null;
  try {
    const response = await fetch(url, {
      ...(init || {}),
      signal: controller ? controller.signal : undefined,
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        ...((init && init.headers && typeof init.headers === "object") || {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      }
    });
    if (!response || !response.ok) throw new Error(`HTTP ${response ? response.status : 0}`);
    const data = await response.json();
    if (!data || data.ok !== true) throw new Error((data && data.error) || "Ошибка сервера синхронизации");
    void recordChannelStatus("remote", { ok: true });
    return data;
  } catch (err) {
    // Таймаут предупреждаем понятным текстом, а не сигналом AbortController.
    const text = networkErrorText(err, { timeoutMs: REMOTE_TIMEOUT_MS });
    void recordChannelStatus("remote", { ok: false, error: text });
    throw new Error(text);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Адрес CFMod-сервера: настройки канала → конфиг инсталлятора → локальный API. */
export async function remoteApiBaseUrl() {
  const settings = await readRemoteSettings();
  return settings.baseUrl || (await configuredRemoteBaseUrl()) || ENDPOINTS.localApi;
}

/**
 * Запрос к CFMod-серверу без ручного выбора адреса — единая точка для
 * курьера, графика и настроек КП. Ошибки уже переведены в понятный текст.
 */
export async function remoteApiRequest(path, init = {}) {
  const baseUrl = await remoteApiBaseUrl();
  if (!baseUrl) throw new Error("Сервер CFMod не настроен");
  return await remoteRequest({ baseUrl }, path, init);
}
// ---------- remote-канал §3 (НЕ stats-бэкенд 127.0.0.1:8000) ----------
// В body уходит только Task из buildRemoteTask: никаких токенов, install_id,
// JWT, комментариев заказа, телеметрии и полей stats-бэкенда.

// ---------- CFMod Todo: remote-канал §3 (НЕ stats-бэкенд 127.0.0.1:8000) ----------
// В body уходит только Task из buildRemoteTask: никаких токенов, install_id,
// JWT, комментариев заказа, телеметрии и полей stats-бэкенда.
// Настройки, конфиг и HTTP-вызовы живут в background/remote.js.

/** Проверка доступности сервера по тому же контракту, что и /api/sync. */
async function remoteServerResponds(baseUrl) {
  if (!baseUrl) return false;
  try {
    const data = await remoteRequest({ baseUrl }, "/api/health", { method: "GET" });
    return Boolean(data && data.ok === true);
  } catch (_) {
    return false;
  }
}

// ---------- remote SSE: один активный поток на воркер ----------
// EventSource в MV3 service worker недоступен. Держим единственный fetch с
// ReadableStream, разбираем event/data вручную и дёргаем pull по ревизии.
let remoteStreamController = null;
let remoteStreamBaseUrl = "";
let remoteStreamOpen = false;
let remoteStreamOpening = false;
let remoteStreamGeneration = 0;
let remoteStreamReconnectTimer = null;
let remoteStreamReconnectAttempt = 0;
let remoteStreamDebounceTimer = null;
let remoteStreamPendingRevision = -1;

/** Разбор одного SSE-блока: строки `event:` и `data:` (комментарии игнорим). */
function parseRemoteStreamBlock(block) {
  let event = "message";
  const data = [];
  for (const line of String(block || "").split(/\r?\n/)) {
    if (!line || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value.trim().slice(0, 64);
    else if (field === "data") data.push(value);
  }
  return { event, data: data.join("\n") };
}

/** Дебаунсизированный pull: несколько ревизий подряд = один запрос. */
function queueRemoteStreamRevision(revision) {
  const value = Number(revision);
  if (!Number.isFinite(value) || value < 0) return;
  remoteStreamPendingRevision = Math.max(remoteStreamPendingRevision, value);
  if (remoteStreamDebounceTimer !== null) clearTimeout(remoteStreamDebounceTimer);
  const generation = remoteStreamGeneration;
  remoteStreamDebounceTimer = setTimeout(() => {
    remoteStreamDebounceTimer = null;
    if (generation !== remoteStreamGeneration) return;
    void applyRemoteStreamRevision();
  }, REMOTE_STREAM_DEBOUNCE_MS);
}

async function applyRemoteStreamRevision() {
  const pending = remoteStreamPendingRevision;
  remoteStreamPendingRevision = -1;
  if (pending < 0) return;
  try {
    const settings = await readRemoteSettings();
    if (!settings.enabled || !settings.auto || !settings.baseUrl) return;
    if (pending <= settings.lastRevision) return;
    await pullRemoteTasks();
  } catch (_) {
    /* канал выключился или сервер пропал — подстрахует resync-будильник */
  }
}

/** Полностью закрыть поток и снять все его таймеры (disable/смена адреса). */
function closeRemoteStream() {
  remoteStreamGeneration += 1;
  remoteStreamOpen = false;
  remoteStreamBaseUrl = "";
  remoteStreamPendingRevision = -1;
  remoteStreamReconnectAttempt = 0;
  if (remoteStreamDebounceTimer !== null) {
    clearTimeout(remoteStreamDebounceTimer);
    remoteStreamDebounceTimer = null;
  }
  if (remoteStreamReconnectTimer !== null) {
    clearTimeout(remoteStreamReconnectTimer);
    remoteStreamReconnectTimer = null;
  }
  const controller = remoteStreamController;
  remoteStreamController = null;
  if (controller && typeof controller.abort === "function") {
    try { controller.abort(); } catch (_) { /* поток уже закрыт */ }
  }
}

/** Переподключение с backoff 1 с → 2 → … → 15 с; таймер всегда один. */
function scheduleRemoteStreamReconnect() {
  if (remoteStreamReconnectTimer !== null) return;
  const delay = Math.min(
    REMOTE_STREAM_RECONNECT_MAX_MS,
    REMOTE_STREAM_RECONNECT_MIN_MS * Math.pow(2, remoteStreamReconnectAttempt)
  );
  remoteStreamReconnectAttempt += 1;
  const generation = remoteStreamGeneration;
  remoteStreamReconnectTimer = setTimeout(() => {
    remoteStreamReconnectTimer = null;
    if (generation !== remoteStreamGeneration) return;
    void syncRemoteStream();
  }, delay);
}

/** Открыть SSE-поток. Guard не допускает двух активных reader одновременно. */
async function openRemoteStream(baseUrl) {
  if (remoteStreamOpening || remoteStreamOpen || typeof fetch !== "function" || !baseUrl) return false;
  // Чтение конфига асинхронно: пока ждём токен, держим отдельный guard,
  // чтобы параллельные вызовы не открыли второй reader.
  remoteStreamOpening = true;
  let token = "";
  try {
    token = await remoteApiToken();
  } finally {
    remoteStreamOpening = false;
  }
  if (remoteStreamOpen || typeof fetch !== "function" || !baseUrl) return false;
  const url = `${baseUrl.replace(/\/+$/, "")}/api/stream`;
  const generation = ++remoteStreamGeneration;
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  remoteStreamOpen = true;
  remoteStreamBaseUrl = baseUrl;
  remoteStreamController = controller;
  // Счётчик backoff сбрасывает только closeRemoteStream(): иначе каждое
  // переподключение начиналось бы заново с 1 с и экспоненты не было бы.
  remoteStreamPendingRevision = -1;
  const isCurrent = () => generation === remoteStreamGeneration && remoteStreamOpen;

  (async () => {
    let reader = null;
    try {
      const response = await fetch(url, {
        method: "GET",
        headers: {
          Accept: "text/event-stream",
          "Cache-Control": "no-cache",
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        },
        ...(controller ? { signal: controller.signal } : {})
      });
      if (!isCurrent()) return;
      if (!response || !response.ok) throw new Error("stream unavailable");
      if (!response.body || typeof response.body.getReader !== "function") throw new Error("stream body missing");
      reader = response.body.getReader();
      const decoder = typeof TextDecoder === "function" ? new TextDecoder() : null;
      let buffer = "";
      while (isCurrent()) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder ? decoder.decode(value, { stream: true }) : String(value || "");
        let match;
        while ((match = /\r?\n\r?\n/.exec(buffer))) {
          const block = buffer.slice(0, match.index);
          buffer = buffer.slice(match.index + match[0].length);
          const event = parseRemoteStreamBlock(block);
          if (event.event !== "revision") continue;
          let payload = null;
          try { payload = JSON.parse(event.data); } catch (_) { /* битый event */ }
          const revision = Number(payload && payload.revision);
          if (Number.isFinite(revision) && revision >= 0) queueRemoteStreamRevision(revision);
        }
        if (buffer.length > REMOTE_STREAM_MAX_BUFFER) buffer = buffer.slice(-REMOTE_STREAM_MAX_BUFFER);
      }
    } catch (_) {
      /* обрыв/закрытие — переподключаемся ниже */
    } finally {
      if (reader && typeof reader.cancel === "function") {
        try { await reader.cancel(); } catch (_) { /* уже закрыт */ }
      }
      if (isCurrent()) {
        remoteStreamOpen = false;
        remoteStreamController = null;
        scheduleRemoteStreamReconnect();
      }
    }
  })();
  return true;
}

/**
 * Сверить поток с настройками: выключен/пустой адрес → закрыть, новый адрес →
 * переподключиться, тот же адрес и живой поток → ничего не делать.
 */
async function syncRemoteStream() {
  const settings = await readRemoteSettings();
  if (!settings.enabled || !settings.auto || !settings.baseUrl) {
    closeRemoteStream();
    return false;
  }
  if (remoteStreamOpen && remoteStreamBaseUrl === settings.baseUrl) return true;
  if (remoteStreamOpen) closeRemoteStream();
  return openRemoteStream(settings.baseUrl);
}

/**
 * Первичная отправка всех локальных задач. Задачи, созданные до включения
 * канала, не имеют записей в outbox, поэтому без этого шага они навсегда
 * оставались только в расширении.
 */
async function pushAllLocalTasks() {
  const state = await readTodoState();
  const tasks = state.tasks.filter((task) => task && task.id);
  if (!tasks.length) return { ok: true, queued: 0, sent: 0 };
  const changes = tasks.map((task) => remoteChangeForTask(task, "upsert"));
  await writeRemoteOutbox(enqueueRemoteChanges(await readRemoteOutbox(), changes));

  let sent = 0;
  // Батч ограничен REMOTE_SYNC_LIMIT: шлём, пока очередь не опустеет.
  for (let batch = 0; batch < 20; batch += 1) {
    const res = await flushRemotePush();
    if (!res.ok) return { ok: false, error: res.error, queued: changes.length, sent };
    sent += Number(res.sent) || 0;
    const next = await readRemoteOutbox();
    if (!next.changes.length) return { ok: true, queued: changes.length, sent };
    // После ошибки очередь ждёт backoff — не крутим её в цикле.
    if (!outboxIsDue(next)) return { ok: false, error: "backoff", queued: changes.length, sent };
  }
  return { ok: false, error: "Слишком много локальных изменений", queued: changes.length, sent };
}

/**
 * Автоматический режим: конфиг заполнен и сервер отвечает → включаем канал;
 * нет конфига или нет ответа → локальная работа без ошибок и частых повторов.
 * Явный auto=false в Todo — ручной отказ, его не перезаписываем.
 */
async function ensureRemoteSync() {
  const current = await readRemoteSettings();
  if (!current.auto) {
    closeRemoteStream();
    return { ok: true, skipped: true, reason: "disabled-by-user", settings: current };
  }
  const baseUrl = await configuredRemoteBaseUrl();
  if (!baseUrl) {
    closeRemoteStream();
    if (current.enabled || current.baseUrl || current.lastError) {
      const next = await writeRemoteSettings({ enabled: false, baseUrl: "", lastError: null });
      clearRemotePushTimer();
      return { ok: true, skipped: true, reason: "not-configured", settings: next };
    }
    return { ok: true, skipped: true, reason: "not-configured", settings: current };
  }
  const reachable = await remoteServerResponds(baseUrl);
  if (!reachable) {
    closeRemoteStream();
    const next = await writeRemoteSettings({
      enabled: false,
      baseUrl,
      lastError: "Сервер синхронизации недоступен"
    });
    clearRemotePushTimer();
    return { ok: true, skipped: true, reason: "unavailable", settings: next };
  }
  await writeRemoteSettings({ enabled: true, baseUrl, lastError: null });
  // Реалтайм включаем сразу: события, пришедшие во время первого pull,
  // гасятся in-flight guard и дебаунсом.
  await syncRemoteStream();
  // Сначала отправляем локальные изменения, затем подтягиваем серверные.
  const pushed = await flushRemotePush();
  const pulled = await pullRemoteTasks();
  // После merge отправляем то, чего на сервере нет: один раз на установку.
  // Только при удачном pull, иначе можно воскресить уже удалённые записи.
  let initial = { ok: true, skipped: true };
  if (!current.initialPushDone && pulled.ok !== false) {
    initial = await pushAllLocalTasks();
    if (initial.ok) await writeRemoteSettings({ initialPushDone: true });
  }
  return {
    ok: pulled.ok !== false && pushed.ok !== false && initial.ok !== false,
    settings: await readRemoteSettings(),
    applied: pulled.applied || 0,
    deleted: pulled.deleted || 0,
    initialSent: initial.sent || 0,
    error: pulled.error || initial.error || null
  };
}

function remoteChangeForTask(task, op = "upsert", options = {}) {
  const src = task && typeof task === "object" && !Array.isArray(task) ? task : {};
  // Tombstone офлайн-удаления должен быть свежее любой задержанной записи,
  // иначе серверный merge может вернуть уже удалённую задачу.
  const stampMs = Number(options.now) > 0
    ? Number(options.now)
    : (op === "delete" ? Date.now() : (Number(src.updatedAt) > 0 ? Number(src.updatedAt) : Date.now()));
  const stamp = new Date(stampMs).toISOString();
  // Для delete buildRemoteTask() берёт src.updatedAt, если он есть. Без явной
  // перезаписи tombstone уходит со старым updatedAt, и сервер (decideMerge,
  // «server-wins» при incomingMs<=currentMs) отклоняет удаление → другие
  // клиенты (веб) не получают tombstone. Ставим updatedAt=stamp для delete.
  const remoteTask = buildRemoteTask(
    { ...src, deleted: op === "delete", ...(op === "delete" ? { updatedAt: stamp } : {}) },
    { now: stamp }
  );
  return { op, clientId: remoteTask.id, clientUpdatedAt: remoteTask.updatedAt, task: remoteTask };
}

async function readRemoteOutbox() {
  const stored = await chrome.storage.local.get({ [REMOTE_OUTBOX_KEY]: null });
  return normalizeRemoteOutbox(stored[REMOTE_OUTBOX_KEY]);
}

async function writeRemoteOutbox(state) {
  const next = normalizeRemoteOutbox(state);
  await chrome.storage.local.set({ [REMOTE_OUTBOX_KEY]: next });
  return next;
}

let remotePushInFlight = null;
let remotePushTimer = null;

function clearRemotePushTimer() {
  if (remotePushTimer !== null) {
    clearTimeout(remotePushTimer);
    remotePushTimer = null;
  }
}

function scheduleRemotePush(delayMs = 0) {
  clearRemotePushTimer();
  remotePushTimer = setTimeout(() => {
    remotePushTimer = null;
    void flushRemotePush();
  }, Math.max(0, Number(delayMs) || 0));
}

// Очередь remote-мутаций сериализована: параллельные read-modify-write
// readRemoteOutbox()→writeRemoteOutbox() не теряют чужие записи. Важно для
// TODO_RESET, который ставит tombstone на каждую задачу подряд.
let remoteMutationTail = Promise.resolve();

/** Поставить изменение в постоянную очередь; сеть здесь не вызывается. */
function queueRemoteMutation(change) {
  const run = remoteMutationTail.then(async () => {
    try {
      const next = enqueueRemoteChanges(await readRemoteOutbox(), [change]);
      await writeRemoteOutbox(next);
      scheduleRemotePush(0);
    } catch (_) {
      // Storage может быть недоступен: локальная мутация уже сохранена.
    }
  });
  remoteMutationTail = run.catch(() => {});
  return run;
}

function queueRemoteUpsert(task) {
  if (task && typeof task === "object") void queueRemoteMutation(remoteChangeForTask(task, "upsert"));
}

function queueRemoteDelete(task, options = {}) {
  if (!task || typeof task !== "object") return Promise.resolve();
  // Возвращаем promise: вызывающие (например TODO_RESET) могут дождаться,
  // что ВСЕ tombstones записаны в outbox перед пушем, а не только поставлены.
  return queueRemoteMutation(remoteChangeForTask(task, "delete", options));
}

/**
 * Отправить накопленные изменения одним батчем. При ошибке очередь не
 * очищается: следующая попытка случится через backoff 10 с → … → 5 мин.
 */
async function flushRemotePush() {
  if (remotePushInFlight) return remotePushInFlight;
  clearRemotePushTimer();
  remotePushInFlight = (async () => {
    let outbox = await readRemoteOutbox();
    if (!outbox.changes.length) return { ok: true, skipped: true, sent: 0 };
    if (!outboxIsDue(outbox)) return { ok: true, skipped: true, sent: 0, waitMs: outbox.nextAt - Date.now() };
    const settings = await readRemoteSettings();
    if (!settings.enabled) return { ok: true, skipped: true, disabled: true, sent: 0 };
    const { batch } = takeRemoteBatch(outbox);
    if (!batch.length) return { ok: true, skipped: true, sent: 0 };
    try {
      const data = await remoteRequest(settings, "/api/sync", {
        method: "POST",
        body: JSON.stringify({ changes: batch, since: settings.lastRevision })
      });
      // Contract §3: ответ POST тоже несёт revision — не теряем его.
      const revision = Math.max(settings.lastRevision, Number(data.revision) || 0);
      await writeRemoteSettings({
        lastRevision: revision,
        lastSyncAt: new Date().toISOString(),
        lastError: null
      });
      outbox = await writeRemoteOutbox(ackRemoteChanges(outbox, batch));
      return { ok: true, sent: batch.length, queued: outbox.changes.length, revision };
    } catch (err) {
      const text = remoteErrorText(err);
      outbox = await writeRemoteOutbox(failRemotePush(outbox, { now: Date.now() }));
      try { await writeRemoteSettings({ lastError: text }); } catch (_) {}
      return { ok: false, error: text, sent: 0, queued: outbox.changes.length };
    }
  })();
  try {
    return await remotePushInFlight;
  } finally {
    remotePushInFlight = null;
    const next = await readRemoteOutbox().catch(() => null);
    const settings = await readRemoteSettings().catch(() => null);
    if (next && next.changes.length && settings && settings.enabled) {
      scheduleRemotePush(outboxIsDue(next) ? 0 : Math.max(0, next.nextAt - Date.now()));
    }
  }
}

/** Человекочитаемый срок для системного уведомления о новой задаче. */
function formatRemoteTaskDue(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("ru-RU", {
    day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit"
  });
}

/**
 * Сообщить всем открытым вкладкам CRM, что состав задач изменился из remote.
 * Ошибки глушим: вкладка может закрыться или не иметь контент-скрипта.
 */
async function broadcastRemoteTasksChange({ added, changed, removedIds }) {
  if (!added.length && !changed.length && !removedIds.length) return;
  await notifyCrmfix({
    type: "REMOTE_TASKS_CHANGED",
    added,
    changed,
    removedIds
  });
}

/**
 * Системное уведомление только для НОВЫХ remote-задач (не для апдейтов),
 * не больше трёх за цикл. tag/id задачи не даёт дублировать уведомление.
 */
async function notifyNewRemoteTasks(tasks) {
  if (!Array.isArray(tasks) || !tasks.length) return;
  if (!chrome.notifications || typeof chrome.notifications.create !== "function") return;
  for (const task of tasks.slice(0, REMOTE_NEW_TASK_NOTIFY_LIMIT)) {
    const id = String((task && task.id) || "").slice(0, 100);
    if (!id) continue;
    const title = String((task && task.title) || "Без названия").slice(0, 300);
    const due = task && task.dueAt ? formatRemoteTaskDue(task.dueAt) : "";
    try {
      await chrome.notifications.create(`cfmod-task-${id}`, {
        type: "basic",
        iconUrl: chrome.runtime.getURL("icons/48.png"),
        title: "Новая задача в планере",
        message: due ? `${title} · срок: ${due}` : title,
        tag: id
      });
    } catch (_) {
      /* уведомление — улучшение, синк от этого не ломается */
    }
  }
}

let remoteSyncInFlight = null;

async function pullRemoteTasks() {
  if (remoteSyncInFlight) return remoteSyncInFlight;
  remoteSyncInFlight = (async () => {
    const settings = await readRemoteSettings();
    if (!settings.enabled) {
      return { ok: true, skipped: true, settings, applied: 0, deleted: 0, revision: settings.lastRevision };
    }
    const query = `?since=${encodeURIComponent(settings.lastRevision)}&limit=${REMOTE_SYNC_LIMIT}`;
    const data = await remoteRequest(settings, `/api/sync${query}`, { method: "GET" });
    const state = await readTodoState();
    const beforeById = new Map(state.tasks.map((task) => [task.id, task]));
    const merged = mergeRemoteTasks(state.tasks, data.tasks, { now: Date.now() });
    // Применяем через внутренний сервис с обоими флагами: ни маркер в истории,
    // ни обратный push в /api/sync не должны появиться из remote-записи.
    for (const task of merged.applied) {
      const res = await applyLocalTodoUpsert({
        task,
        suppressMarker: true,
        suppressRemote: true,
        preserveUpdatedAt: true
      });
      if (!res.ok) throw new Error(res.error || "Не удалось применить задачу");
    }
    for (const id of merged.deletedIds) {
      const res = await applyLocalTodoDelete({ id, suppressRemote: true });
      if (!res.ok) throw new Error(res.error || "Не удалось удалить задачу");
    }
    const added = merged.applied.filter((task) => !beforeById.has(task.id));
    const changed = merged.applied.filter((task) => beforeById.has(task.id));
    try {
      await broadcastRemoteTasksChange({ added, changed, removedIds: merged.deletedIds });
      await notifyNewRemoteTasks(added);
    } catch (_) {
      /* уведомления не должны ломать результат синхронизации */
    }
    const revision = Math.max(settings.lastRevision, Number(data.revision) || 0);
    const next = await writeRemoteSettings({
      lastRevision: revision,
      lastSyncAt: new Date().toISOString(),
      lastError: null
    });
    return {
      ok: true,
      settings: next,
      state: await readTodoState(),
      applied: merged.applied.length,
      changed: changed.length,
      deleted: merged.deletedIds.length,
      added: added.length,
      revision
    };
  })();
  try {
    return await remoteSyncInFlight;
  } catch (err) {
    const text = remoteErrorText(err);
    try { await writeRemoteSettings({ lastError: text }); } catch (_) {}
    return { ok: false, error: text, settings: await readRemoteSettings().catch(() => null) };
  } finally {
    remoteSyncInFlight = null;
  }
}

export {
  REMOTE_SETTINGS_KEY,
  REMOTE_TIMEOUT_MS,
  readRemoteSettings,
  writeRemoteSettings,
  readRemoteConfig,
  configuredRemoteBaseUrl,
  remoteApiToken,
  remoteErrorText,
  remoteRequest,
  remoteServerResponds,
  parseRemoteStreamBlock,
  queueRemoteStreamRevision,
  applyRemoteStreamRevision,
  closeRemoteStream,
  scheduleRemoteStreamReconnect,
  openRemoteStream,
  syncRemoteStream,
  ensureRemoteSync,
  remoteChangeForTask,
  readRemoteOutbox,
  writeRemoteOutbox,
  clearRemotePushTimer,
  scheduleRemotePush,
  queueRemoteMutation,
  queueRemoteUpsert,
  queueRemoteDelete,
  flushRemotePush,
  formatRemoteTaskDue,
  broadcastRemoteTasksChange,
  notifyNewRemoteTasks,
  pullRemoteTasks
};
