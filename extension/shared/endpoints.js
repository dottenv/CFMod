/**
 * Единые адреса CFMod для расширения.
 *
 * Источник истины — локальный продукт: `cfmod-local/src/constants.js`.
 * В уже упакованном расширении этих каталогов нет, поэтому значения
 * продублированы здесь как обратно совместимый fallback. Ни один адрес
 * больше не разбросан по файлам расширения.
 */
const FALLBACK_ENDPOINTS = Object.freeze({
  extensionStatsLegacy: "http://127.0.0.1:8000",
  localApi: "http://127.0.0.1:8100",
  localWeb: "http://127.0.0.1:8080",
  mainApiLocal: "http://127.0.0.1:8200",
  mainAdminLocal: "http://127.0.0.1:8300",
  mainApiPublic: "https://enchantingly-adapted-chow.cloudpub.ru",
  cloudpubDocs: "https://cloudpub.ru/docs"
});

const FALLBACK_CLOUDPUB = Object.freeze({
  // Веб-клиент публикуется без basic auth и ACL; старые поля — для совместимости.
  webClientAuthEnabled: false,
  webClientAuth: "basic",
  webClientAclRole: "reader",
  webClientPublicUrl: ""
});

const FALLBACK_DECISIONS = Object.freeze({
  updateMode: "confirm-before-unpack",
  localStorage: "json-atomic",
  webClientPublic: true
});

const FALLBACK_LIMITS = Object.freeze({
  statsPerMinute: 100,
  feedbackPerMinute: 30,
  telemetryBatch: 20,
  syncBatch: 500,
  remoteTimeoutMs: 4000,
  pushBackoffMinMs: 10_000,
  pushBackoffMaxMs: 300_000,
  qrTtlMs: 300_000,
  authSessionTtlMs: 8 * 60 * 60 * 1000,
  qrPollMs: 1500,
  sseHeartbeatMs: 20_000,
  completedTaskTtlMs: 24 * 60 * 60 * 1000
});

/*
 * ВАЖНО (MV3): module service worker запрещает top-level await, поэтому
 * динамический импорт серверных модулей здесь НЕДОПУСТИМ — registration
 * падает с "Top-level await is disallowed in service workers".
 *
 * Значения ниже синхронизированы с константами `cfmod-local`
 * и проверяются тестом
 * tests/endpoints-sync.test.mjs. Это обратно совместимый fallback для
 * автономно упакованного расширения без каталогов продуктов рядом.
 */
export const ENDPOINTS = FALLBACK_ENDPOINTS;
export const CLOUDPUB = FALLBACK_CLOUDPUB;
export const DECISIONS = FALLBACK_DECISIONS;
export const LIMITS = FALLBACK_LIMITS;

/** Legacy stats/broadcast-канал: обратно совместимый экспорт. */
export const BACKEND_ORIGIN = ENDPOINTS.extensionStatsLegacy;
export const LEGACY_BACKEND_ORIGIN = BACKEND_ORIGIN;
/** Адрес Todo remote больше не хардкодится: его пишет инсталлятор в
 * shared/local-web-url.json (см. shared/local-config.js). */
/** Fallback-ссылка broadcast: только открытие вкладки, не origin запросов. */
export const BROADCAST_DEFAULT_URL = `${ENDPOINTS.mainApiPublic.replace(/\/+$/, "")}/`;
/** Решение Q3: распаковка только после явного подтверждения пользователя. */
export const UPDATE_MODE = DECISIONS.updateMode;
