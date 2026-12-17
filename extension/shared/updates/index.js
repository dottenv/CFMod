/**
 * CFMod — чистое ядро статуса обновления расширения (EXT-BRIDGE, Q3).
 *
 * Без chrome API, fetch и таймеров: background читает/пишет статус и сам
 * выполняет сетевые запросы. Правило Q3 — `confirm-before-unpack`: проверка релиза,
 * скачивание и SHA-256 автоматические; распаковку и «↻» пользователь
 * подтверждает сам. Тихих замен нет.
 */
import { DECISIONS } from "../endpoints.js";

export const UPDATE_STATUS_KEY = "cfUpdateStatus";
export const UPDATE_MODE = DECISIONS.updateMode;

const VERSION_RE = /^\d{1,5}(?:\.\d{1,5}){3}$/;
const SHA_RE = /^[0-9a-f]{64}$/i;
const MAX_NOTES = 2000;
const MAX_FILES = 500;

const EMPTY_STATUS = Object.freeze({
  mode: UPDATE_MODE,
  phase: "idle",
  currentVersion: "",
  availableVersion: "",
  versionName: "",
  sha256: "",
  size: 0,
  notes: "",
  publishedAt: "",
  minUpgradeFrom: "",
  sha256Verified: false,
  pendingConfirm: false,
  lastError: "",
  lastCheckAt: "",
  appliedAt: "",
  confirmationRequired: true
});

function safeText(value, max) {
  return String(value == null ? "" : value).trim().slice(0, max);
}

function safeInt(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** Версия 4 сегмента ≤65535; всё остальное отвергается. */
export function normalizeVersion(value) {
  const text = safeText(value, 32);
  if (!VERSION_RE.test(text)) return "";
  return text.split(".").every((part) => Number(part) <= 65535 && Number(part) >= 0) ? text : "";
}

/** -1 — a старше, 0 — равны, 1 — a новее. */
export function compareVersions(a, b) {
  const left = String(a || "").split(".").map(Number);
  const right = String(b || "").split(".").map(Number);
  for (let i = 0; i < 4; i += 1) {
    const l = Number.isFinite(left[i]) ? left[i] : 0;
    const r = Number.isFinite(right[i]) ? right[i] : 0;
    if (l !== r) return l < r ? -1 : 1;
  }
  return 0;
}

/** Путь whitelist-файла: без «..», без абсолютных путей и без backslash. */
export function safeReleasePath(value) {
  const path = safeText(value, 500).replace(/\\/g, "");
  if (!path || path.startsWith("/") || /^[a-z]:/i.test(path)) return "";
  const parts = path.split("/");
  if (parts.some((part) => part === ".." || part === "." || !part)) return "";
  return path;
}

/**
 * Приводит Release из `/api/releases/check` к whitelist. Возвращает null для
 * битых данных: extension не должен распаковывать неизвестный payload.
 */
export function normalizeRelease(raw, currentVersion = "") {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const version = normalizeVersion(raw.version);
  const sha256 = safeText(raw.sha256, 64).toLowerCase();
  if (!version || !SHA_RE.test(sha256)) return null;

  const filesRaw = Array.isArray(raw.files) ? raw.files.slice(0, MAX_FILES) : [];
  const files = [];
  for (const item of filesRaw) {
    const path = safeReleasePath(item);
    if (!path) return null;
    if (!files.includes(path)) files.push(path);
  }
  if (!files.length) return null;

  const minUpgradeFrom = raw.minUpgradeFrom == null ? "" : normalizeVersion(raw.minUpgradeFrom);
  if (raw.minUpgradeFrom != null && !minUpgradeFrom) return null;

  return {
    version,
    version_name: safeText(raw.version_name, 120),
    sha256,
    size: safeInt(raw.size),
    files,
    notes: safeText(raw.notes, MAX_NOTES),
    minUpgradeFrom,
    publishedAt: safeText(raw.publishedAt, 40),
    active: raw.active !== false,
    permissions: Array.isArray(raw.permissions) ? raw.permissions.slice(0, 50).map((p) => safeText(p, 80)) : [],
    host_permissions: Array.isArray(raw.host_permissions)
      ? raw.host_permissions.slice(0, 100).map((p) => safeText(p, 200))
      : [],
    currentVersion: normalizeVersion(currentVersion)
  };
}

/** release не имеет права добавлять permission/host без явного согласия. */
export function newPermissions(release, manifest = {}) {
  if (!release) return [];
  const currentPerms = Array.isArray(manifest.permissions) ? manifest.permissions : [];
  const currentHosts = Array.isArray(manifest.host_permissions) ? manifest.host_permissions : [];
  const added = [];
  for (const perm of release.permissions || []) {
    if (perm && !currentPerms.includes(perm)) added.push(`permission:${perm}`);
  }
  for (const host of release.host_permissions || []) {
    if (host && !currentHosts.includes(host)) added.push(`host:${host}`);
  }
  return added;
}

export function normalizeUpdateStatus(raw, currentVersion = "") {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const status = { ...EMPTY_STATUS };
  status.currentVersion = normalizeVersion(currentVersion) || normalizeVersion(src.currentVersion);
  const knownPhases = ["idle", "available", "downloading", "verified", "applying", "applied", "error"];
  if (knownPhases.includes(src.phase)) status.phase = src.phase;
  status.availableVersion = normalizeVersion(src.availableVersion);
  status.versionName = safeText(src.versionName, 120);
  status.sha256 = SHA_RE.test(safeText(src.sha256, 64)) ? safeText(src.sha256, 64).toLowerCase() : "";
  status.size = safeInt(src.size);
  status.notes = safeText(src.notes, MAX_NOTES);
  status.publishedAt = safeText(src.publishedAt, 40);
  status.minUpgradeFrom = normalizeVersion(src.minUpgradeFrom);
  status.sha256Verified = src.sha256Verified === true;
  status.pendingConfirm = src.pendingConfirm === true && status.sha256Verified;
  status.lastError = safeText(src.lastError, 500);
  status.lastCheckAt = safeText(src.lastCheckAt, 40);
  status.appliedAt = safeText(src.appliedAt, 40);
  return status;
}

/** Релиз новее текущей версии и проходит minUpgradeFrom. */
export function isReleaseApplicable(release, currentVersion) {
  if (!release || !release.active) return false;
  const current = normalizeVersion(currentVersion);
  if (!current || compareVersions(release.version, current) <= 0) return false;
  if (release.minUpgradeFrom && compareVersions(current, release.minUpgradeFrom) < 0) return false;
  return true;
}

/** Статус после успешного скачивания и проверки SHA-256. */
export function verifiedStatus(release, currentVersion, now = new Date()) {
  const status = normalizeUpdateStatus({
    phase: "verified",
    currentVersion,
    availableVersion: release.version,
    versionName: release.version_name,
    sha256: release.sha256,
    size: release.size,
    notes: release.notes,
    publishedAt: release.publishedAt,
    minUpgradeFrom: release.minUpgradeFrom,
    sha256Verified: true,
    // Распаковка разрешена только после явного подтверждения в модалке.
    pendingConfirm: true,
    lastCheckAt: now.toISOString()
  }, currentVersion);
  return status;
}

export function errorStatus(previous, message, currentVersion = "") {
  const status = normalizeUpdateStatus({
    ...(previous || {}),
    phase: "error",
    lastError: message,
    pendingConfirm: false
  }, currentVersion || (previous && previous.currentVersion));
  return status;
}
