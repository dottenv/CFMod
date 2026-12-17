/**
 * CFMod — модуль рекламных уведомлений (adverts).
 *
 * Чистое ядро без DOM, chrome API, сети и таймеров. Хранит реестр рекламок
 * и правила показа: первый запуск — сразу, затем не чаще заданного интервала.
 * Кнопка «Подписан» навсегда выключает конкретную рекламку.
 *
 * Подключается классическим <script>, поэтому import/export не используется;
 * для Node-тестов дополнительно публикуется module.exports.
 */
(() => {
  "use strict";

  const GLOBAL = typeof window !== "undefined" ? window : globalThis;
  if (GLOBAL.__cfAdverts) return;

  const STORAGE_KEY = "cfAdverts";
  const DAY_MS = 24 * 60 * 60 * 1000;

  /** Реестр: новые рекламки добавляются сюда, без правки UI и расписания. */
  const ADVERTS = [
    {
      id: "telegramGroup",
      title: "CFMod в Telegram",
      text: "Новости обновлений, подсказки и помощь по плагину — в официальной группе.",
      url: "https://t.me/cfmodofficial",
      intervalDays: 2,
      qr: true
    }
  ];

  function toTimestamp(value) {
    const num = Number(value);
    if (!Number.isFinite(num) || num <= 0) return 0;
    return Math.floor(num);
  }

  function normalizeEntry(raw) {
    if (!raw || typeof raw !== "object") return { lastShownAt: 0, done: false };
    return {
      lastShownAt: toTimestamp(raw.lastShownAt),
      done: raw.done === true
    };
  }

  /** Приводит сохранённое состояние к безопасному виду для всех рекламок. */
  function normalizeState(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    const result = {};
    for (const advert of ADVERTS) result[advert.id] = normalizeEntry(source[advert.id]);
    return result;
  }

  function getAdvert(id) {
    return ADVERTS.find((advert) => advert.id === id) || null;
  }

  function intervalMs(advert) {
    const days = Number(advert && advert.intervalDays);
    return (Number.isFinite(days) && days > 0 ? days : 2) * DAY_MS;
  }

  /** Первый запуск (нет отметки) — сразу, дальше по интервалу. */
  function shouldShow(advert, state, now) {
    if (!advert) return false;
    const entry = normalizeEntry(state && state[advert.id]);
    if (entry.done) return false;
    const at = toTimestamp(now) || Date.now();
    if (!entry.lastShownAt) return true;
    if (at < entry.lastShownAt) return false;
    return at - entry.lastShownAt >= intervalMs(advert);
  }

  function markShown(state, advert, now) {
    if (!advert) return normalizeState(state);
    const next = normalizeState(state);
    next[advert.id].lastShownAt = toTimestamp(now) || Date.now();
    return next;
  }

  function markDone(state, advert, now) {
    if (!advert) return normalizeState(state);
    const next = markShown(state, advert, now);
    next[advert.id].done = true;
    return next;
  }

  // --- серверные рекламные записи -------------------------------------------
  // Отдельное пространство состояния: normalizeState() намеренно выбрасывает
  // неизвестные id, поэтому серверные id хранятся под своим ключом и никогда
  // не смешиваются с локальным реестром (ровно одна локальная рекламка).

  const REMOTE_STATE_KEY = "cfRemoteAdverts";
  const ADVERT_NOTIFICATION_TYPE = "advert";

  /** Broadcast сервера → карточка UI: message мапится в text. */
  function normalizeRemoteAdvert(raw) {
    const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    if (String(src.notification_type || "") !== ADVERT_NOTIFICATION_TYPE) return null;
    const id = Number(src.id);
    if (!Number.isInteger(id) || id <= 0) return null;
    const url = String(src.url || "").trim().slice(0, 2000);
    const text = String(src.message || "").trim().slice(0, 500);
    if (!url || !text) return null;
    const days = Number(src.intervalDays);
    return {
      id: String(id),
      title: String(src.title || "CFMod").trim().slice(0, 200) || "CFMod",
      text,
      url,
      notification_type: ADVERT_NOTIFICATION_TYPE,
      qr: src.qr === true,
      intervalDays: Number.isInteger(days) && days >= 1 && days <= 365 ? days : 2
    };
  }

  /** Состояние серверных рекламок: ключ — server id, без локального реестра. */
  function normalizeRemoteState(raw) {
    const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const next = {};
    for (const [key, value] of Object.entries(source).slice(0, 100)) {
      if (!/^\d{1,10}$/.test(key)) continue;
      next[key] = normalizeEntry(value);
    }
    return next;
  }

  function shouldShowRemote(advert, state, now) {
    return shouldShow(advert, state, now);
  }

  function markShownRemote(state, advert, now) {
    if (!advert) return normalizeRemoteState(state);
    const next = normalizeRemoteState(state);
    const key = String(advert.id);
    if (!next[key]) next[key] = normalizeEntry(null);
    next[key].lastShownAt = toTimestamp(now) || Date.now();
    return next;
  }

  function markDoneRemote(state, advert, now) {
    if (!advert) return normalizeRemoteState(state);
    const next = markShownRemote(state, advert, now);
    next[String(advert.id)].done = true;
    return next;
  }

  const api = {
    STORAGE_KEY,
    DAY_MS,
    ADVERTS,
    normalizeEntry,
    normalizeState,
    getAdvert,
    intervalMs,
    shouldShow,
    markShown,
    markDone,
    REMOTE_STATE_KEY,
    ADVERT_NOTIFICATION_TYPE,
    normalizeRemoteAdvert,
    normalizeRemoteState,
    shouldShowRemote,
    markShownRemote,
    markDoneRemote
  };

  GLOBAL.__cfAdverts = api;
  if (typeof module !== "undefined" && module && module.exports) module.exports = api;
})();
