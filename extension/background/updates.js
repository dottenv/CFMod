// Обновления расширения: проверка релиза, скачивание и SHA-256, применение
// только после явного подтверждения. Сеть — локальный API инсталлятора.

import { ENDPOINTS, LIMITS, UPDATE_MODE } from "../shared/endpoints.js";
import { networkErrorText } from "../shared/errors.js";
import {
  UPDATE_STATUS_KEY,
  errorStatus,
  isReleaseApplicable,
  newPermissions,
  normalizeRelease,
  normalizeUpdateStatus,
  verifiedStatus
} from "../shared/updates/index.js";

const REMOTE_TIMEOUT_MS = LIMITS.remoteTimeoutMs;

// ---------- обновления расширения (Q3: подтверждение до распаковки) ----------

function currentExtensionVersion() {
  try {
    const manifest = chrome.runtime.getManifest ? chrome.runtime.getManifest() : {};
    return String(manifest.version || "");
  } catch (_) {
    return "";
  }
}

function currentExtensionManifest() {
  try {
    return chrome.runtime.getManifest ? chrome.runtime.getManifest() : {};
  } catch (_) {
    return {};
  }
}

function updateApiUrl(path) {
  return `${ENDPOINTS.localApi.replace(/\/+$/, "")}${path}`;
}

/** Единственный сетевой помощник UPDATE_*: локальный API, таймаут, без токенов. */
async function updateFetch(path, init = {}) {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), REMOTE_TIMEOUT_MS) : null;
  try {
    const response = await fetch(updateApiUrl(path), {
      ...init,
      ...(controller ? { signal: controller.signal } : {})
    });
    if (!response || !response.ok) {
      throw new Error(`Сервер обновлений недоступен (${response ? response.status : "нет ответа"})`);
    }
    return response;
  } catch (err) {
    // Таймаут — понятным текстом, а не «signal is aborted without reason».
    throw new Error(networkErrorText(err, { timeoutMs: REMOTE_TIMEOUT_MS, subject: "Сервер CFMod" }));
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function readUpdateStatus() {
  const stored = await chrome.storage.local.get({ [UPDATE_STATUS_KEY]: null });
  return normalizeUpdateStatus(stored[UPDATE_STATUS_KEY], currentExtensionVersion());
}

async function writeUpdateStatus(patch) {
  const current = await readUpdateStatus();
  const next = normalizeUpdateStatus({ ...current, ...patch }, current.currentVersion);
  await chrome.storage.local.set({ [UPDATE_STATUS_KEY]: next });
  return next;
}

async function sha256Hex(buffer) {
  if (!globalThis.crypto || !globalThis.crypto.subtle) return "";
  const digest = await globalThis.crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Проверка + скачивание + SHA автоматические; распаковка — только по confirm. */
async function checkForExtensionUpdate() {
  const manifest = currentExtensionManifest();
  const currentVersion = String(manifest.version || "");
  const status = await readUpdateStatus();
  try {
    const data = await (await updateFetch("/api/releases/check")).json();
    const release = normalizeRelease(data && data.release, currentVersion);
    if (!release) {
      return { ok: false, error: "Сервер вернул некорректное описание релиза." };
    }
    if (!isReleaseApplicable(release, currentVersion)) {
      const idle = await writeUpdateStatus({
        phase: "idle",
        availableVersion: "",
        pendingConfirm: false,
        sha256Verified: false,
        lastError: ""
      });
      return { ok: true, data: idle };
    }
    const added = newPermissions(release, manifest);
    if (added.length) {
      await writeUpdateStatus({
        phase: "error",
        pendingConfirm: false,
        sha256Verified: false,
        lastError: "Релизу нужны новые разрешения — обновление заблокировано."
      });
      return { ok: false, error: "Релиз требует новые разрешения браузера." };
    }
    const archive = await updateFetch(`/api/releases/${encodeURIComponent(release.version)}/download`);
    const bytes = await archive.arrayBuffer();
    const digest = await sha256Hex(bytes);
    if (digest !== release.sha256) {
      await writeUpdateStatus({
        phase: "error",
        availableVersion: release.version,
        sha256Verified: false,
        pendingConfirm: false,
        lastError: "SHA-256 архива не совпал с описанием релиза."
      });
      return { ok: false, error: "SHA-256 архива не совпал с описанием релиза." };
    }
    const verified = await writeUpdateStatus(verifiedStatus(release, currentVersion));
    return { ok: true, data: verified };
  } catch (err) {
    const text = String(err && err.message ? err.message : err);
    await writeUpdateStatus(errorStatus(status, text, currentVersion));
    return { ok: false, error: text };
  }
}

/** Распаковка и приглашение «↻» — только после явного подтверждения в UI. */
async function applyExtensionUpdate(options = {}) {
  if (options.confirm !== true) return { ok: false, error: "Нужно подтверждение пользователя." };
  const current = await readUpdateStatus();
  if (!current.pendingConfirm || !current.sha256Verified || !current.availableVersion) {
    return { ok: false, error: "Нет проверенного релиза, готового к распаковке." };
  }
  if (current.mode !== UPDATE_MODE) {
    return { ok: false, error: "Режим обновления не разрешает распаковку." };
  }
  try {
    const response = await updateFetch("/api/updates/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmed: true, version: current.availableVersion })
    });
    const data = await response.json().catch(() => ({}));
    const applied = await writeUpdateStatus({
      phase: "applied",
      appliedAt: new Date().toISOString(),
      pendingConfirm: false,
      lastError: ""
    });
    return { ok: true, data: { ...applied, serverStatus: data.status || "applied" } };
  } catch (err) {
    const text = String(err && err.message ? err.message : err);
    await writeUpdateStatus(errorStatus(current, text));
    return { ok: false, error: text };
  }
}


export {
  currentExtensionVersion,
  currentExtensionManifest,
  readUpdateStatus,
  checkForExtensionUpdate,
  applyExtensionUpdate
};
