/**
 * Обновление расширения по DECISIONS.updateMode === "confirm-before-unpack".
 * Скачивание во temp → проверка sha256 → whitelist файлов → backup → atomic replace.
 * Категорически не трогаются ключи chrome.storage.local: работает только с каталогом файлов.
 */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DECISIONS, LIMITS } from "./constants.js";
import { ReleaseSchema } from "./schemas.js";
import { newId, safeLog, sha256Hex } from "./util.js";
import { extractZip } from "./zip.js";

export function createUpdates({
  store,
  mainClient,
  config,
  fetchImpl = globalThis.fetch,
  baseUrl = config?.mainBaseUrl,
  logger = () => {},
  maxDownloadBytes = 200 * 1024 * 1024
} = {}) {
  async function download(version, workspace) {
    const url = new URL(`/api/releases/${encodeURIComponent(version)}/download`, baseUrl).toString();
    const response = await fetchImpl(url, {
      method: "GET",
      signal: AbortSignal.timeout(LIMITS.remoteTimeoutMs)
    });
    if (!response?.ok) throw new Error(`HTTP_${response?.status ?? 0}`);

    let buffer;
    if (response.body && typeof response.body.getReader === "function") {
      const reader = response.body.getReader();
      const chunks = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxDownloadBytes) throw new Error("archive-too-large");
        chunks.push(Buffer.from(value));
      }
      buffer = Buffer.concat(chunks);
    } else if (typeof response.arrayBuffer === "function") {
      buffer = Buffer.from(await response.arrayBuffer());
    } else {
      throw new Error("empty-body");
    }
    if (buffer.length > maxDownloadBytes) throw new Error("archive-too-large");

    const archivePath = path.join(workspace, `release-${newId()}.zip`);
    await fs.writeFile(archivePath, buffer);
    return { archivePath, buffer };
  }

  async function applyUpdate({ confirmed = false, release: explicitRelease } = {}) {
    if (DECISIONS.updateMode !== "confirm-before-unpack") {
      return { ok: false, status: "unsupported_mode", error: "Неподдерживаемый режим обновления" };
    }
    if (confirmed !== true) {
      return {
        ok: false,
        status: "confirmation_required",
        error: "Требуется подтверждение пользователя"
      };
    }
    if (!config?.extensionDir) {
      return {
        ok: false,
        status: "not_configured",
        error: "Каталог расширения не настроен установщиком"
      };
    }

    const candidate = explicitRelease ?? (await mainClient.getReleaseCheck()).release;
    if (!candidate) return { ok: false, status: "no_release", error: "Нет доступного релиза" };
    const parsedRelease = ReleaseSchema.safeParse(candidate);
    if (!parsedRelease.success) {
      return { ok: false, status: "invalid_release", error: "Некорректный релиз" };
    }
    const release = parsedRelease.data;

    const target = config.extensionDir;
    try {
      const stat = await fs.stat(target);
      if (!stat.isDirectory()) throw new Error("not-directory");
    } catch {
      return { ok: false, status: "not_configured", error: "Каталог расширения недоступен" };
    }

    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "cfmod-update-"));
    try {
      const { buffer } = await download(release.version, workspace);
      if (sha256Hex(buffer) !== release.sha256.toLowerCase()) {
        return { ok: false, status: "hash_mismatch", error: "SHA-256 архива не совпал" };
      }

      let files;
      try {
        files = extractZip(buffer, release.files);
      } catch {
        return { ok: false, status: "invalid_archive", error: "Архив не прошёл проверку whitelist" };
      }

      const unpacked = path.join(workspace, "extension");
      await fs.mkdir(unpacked, { recursive: true });
      for (const [name, content] of files) {
        const destination = path.join(unpacked, ...name.split("/"));
        await fs.mkdir(path.dirname(destination), { recursive: true });
        await fs.writeFile(destination, content);
      }

      const backup = `${target}.bak-${Date.now()}-${newId().slice(0, 8)}`;
      let backupCreated = false;
      try {
        await fs.rename(target, backup);
        backupCreated = true;
        try {
          await fs.rename(unpacked, target);
        } catch (error) {
          if (backupCreated) await fs.rename(backup, target).catch(() => {});
          throw error;
        }
      } catch {
        return { ok: false, status: "replace_failed", error: "Не удалось заменить каталог расширения" };
      }

      await mainClient.markReleaseApplied(release.version);
      safeLog(logger, "update.applied", { version: release.version, status: 200 });
      return { ok: true, status: "applied", version: release.version };
    } catch (error) {
      const code = String(error?.message || "NETWORK");
      safeLog(logger, "update.failed", {
        status: code.startsWith("HTTP_") ? Number(code.slice(5)) : 0,
        code: code.startsWith("HTTP_") ? code : "NETWORK"
      });
      return { ok: false, status: "download_failed", error: "Не удалось загрузить релиз" };
    } finally {
      await fs.rm(workspace, { recursive: true, force: true }).catch(() => {});
    }
  }

  return { applyUpdate };
}
