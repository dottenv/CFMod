/**
 * Единственный источник адресов и решений для локального сервера cfmod-local.
 * Запрещено дублировать эти строки в других файлах.
 */

export const ENDPOINTS = Object.freeze({
  /** Legacy stats/broadcast канал уже собранного расширения (совместимость). */
  extensionStatsLegacy: "http://127.0.0.1:8000",
  /** Todo remote + bridge расширения. Единственный хост в manifest.json. */
  localApi: "http://127.0.0.1:8100",
  /** Статика client-local на рабочей машине. */
  localWeb: "http://127.0.0.1:8080",
  /** Адреса удалённого main (совместимость). */
  mainApiLocal: "http://127.0.0.1:8200",
  mainAdminLocal: "http://127.0.0.1:8300",
  mainApiPublic: "https://enchantingly-adapted-chow.cloudpub.ru",
  /** Официальная документация CloudPub. */
  cloudpubDocs: "https://cloudpub.ru/docs"
});

export const CLOUDPUB = Object.freeze({
  /** Решение Q2 (уточнено): веб-клиент публикуется без basic auth и ACL. */
  webClientAuthEnabled: false,
  /** Устаревшие значения оставлены для обратной совместимости конфигов. */
  webClientAuth: "basic",
  webClientAclRole: "reader",
  /**
   * Публичный URL веб-клиента создаётся установщиком при `clo publish http 8080`
   * и записывается в local config. Пусто = режим разработки/локальный доступ.
   */
  webClientPublicUrl: ""
});

export const DECISIONS = Object.freeze({
  /** Решение Q3: скачать+проверить автоматически, распаковать после подтверждения. */
  updateMode: "confirm-before-unpack",
  /** Решение Q4: JSON + atomic rename, миграция в SQLite позже. */
  localStorage: "json-atomic",
  /** Решение Q2:client-local публикуется через CloudPub. */
  webClientPublic: true
});

export const LIMITS = Object.freeze({
  statsPerMinute: 100,
  feedbackPerMinute: 30,
  telemetryBatch: 20,
  syncBatch: 500,
  remoteTimeoutMs: 4000,
  pushBackoffMinMs: 10_000,
  pushBackoffMaxMs: 300_000,
  qrTtlMs: 300_000,
  /** Сессия веб-клиента после успешного QR-входа живёт 8 часов. */
  authSessionTtlMs: 8 * 60 * 60 * 1000,
  qrPollMs: 1500,
  sseHeartbeatMs: 20_000,
  /** Готовые и отменённые задачи веб-клиента живут сутки, затем автоочистка. */
  completedTaskTtlMs: 24 * 60 * 60 * 1000
});
