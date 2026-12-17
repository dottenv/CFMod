/**
 * Опрос внешнего main через /api/manifest. Все входящие данные проверяются Zod-схемами,
 * в локальный кеш попадают только whitelist-поля. Реальные вызовы включаются флагом конфига.
 */
import { ENDPOINTS, LIMITS } from "./constants.js";
import { AdvertSchema, CommandSchema, ReleaseSchema } from "./schemas.js";
import { safeLog } from "./util.js";

function parseList(value, schema) {
  if (!Array.isArray(value)) return [];
  const result = [];
  for (const item of value) {
    const parsed = schema.safeParse(item);
    if (parsed.success) result.push(parsed.data);
  }
  return result;
}

function compareVersion(a, b) {
  const parse = (v) => String(v || "0.0.0.0").split(".").map((part) => Number(part) || 0);
  const left = parse(a);
  const right = parse(b);
  for (let i = 0; i < 4; i += 1) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return 0;
}

export function createMainClient({
  store,
  outbox,
  baseUrl = ENDPOINTS.mainApiPublic,
  fetchImpl = globalThis.fetch,
  timeoutMs = LIMITS.remoteTimeoutMs,
  pollIntervalMs = 60_000,
  installedVersion = "",
  logger = () => {}
} = {}) {
  let timer = null;

  async function poll() {
    const url = new URL("/api/manifest", baseUrl).toString();
    const state = await store.read();
    const deviceId = state.deviceId;
    const response = await fetchImpl(url, {
      method: "GET",
      headers: {
        ...(deviceId ? { "X-Device-Id": deviceId } : {}),
        ...(installedVersion ? { "X-Extension-Version": installedVersion } : {})
      },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response?.ok) throw new Error(`HTTP_${response?.status ?? 0}`);
    const body = await response.json();
    if (!body || body.ok !== true) throw new Error("BAD_MANIFEST");

    const announcements = parseList(body.announcements, AdvertSchema);
    const releases = parseList(body.releases, ReleaseSchema);
    const commands = parseList(body.commands, CommandSchema);
    const usableCommands = commands.filter(
      (command) =>
        command.target_device_id === deviceId &&
        !command.ack_at &&
        Date.parse(command.expires_at) > Date.now()
    );

    let newCommands = [];
    await store.update((draft, events) => {
      const knownAdverts = new Set(draft.cache.announcements.map((item) => item.id));
      for (const advert of announcements) {
        if (!knownAdverts.has(advert.id)) {
          events.push({ type: "announcement", payload: advert });
        }
      }
      const knownReleases = new Set(draft.cache.releases.map((item) => item.version));
      for (const release of releases) {
        if (release.active && !knownReleases.has(release.version)) {
          events.push({ type: "release", payload: release });
        }
      }
      const knownCommands = new Set(draft.cache.commandIds || []);
      newCommands = usableCommands.filter((command) => !knownCommands.has(command.command_id));

      draft.cache.announcements = announcements;
      draft.cache.releases = releases;
      draft.cache.commandIds = [
        ...knownCommands,
        ...usableCommands.map((command) => command.command_id)
      ].slice(-500);
      draft.cache.commands = usableCommands.map((command) => ({
        command_id: command.command_id,
        type: command.type,
        created_at: command.created_at,
        expires_at: command.expires_at
      }));
      draft.cache.lastPollAt = Date.now();
      draft.cache.lastManifestError = null;
    });

    for (const command of newCommands) {
      await outbox.enqueue("ack", { commandId: command.command_id });
    }
    safeLog(logger, "main.poll", { status: 200, count: announcements.length });
    return { announcements, releases, newCommands };
  }

  async function pollSafe() {
    try {
      return await poll();
    } catch (error) {
      const code = error?.message?.startsWith("HTTP_") ? error.message : "NETWORK";
      await store.update((draft) => {
        draft.cache.lastManifestError = code;
      });
      safeLog(logger, "main.poll", { status: code === "NETWORK" ? 0 : Number(code.slice(5)), code });
      return null;
    }
  }

  async function getBroadcasts() {
    const state = await store.read();
    return { ok: true, items: state.cache.announcements };
  }

  async function getReleaseCheck() {
    const state = await store.read();
    const candidates = state.cache.releases
      .filter((release) => release.active)
      .filter(
        (release) =>
          !release.minUpgradeFrom || compareVersion(installedVersion, release.minUpgradeFrom) < 0
      )
      .sort((a, b) => compareVersion(b.version, a.version));
    return { ok: true, release: candidates[0] ?? null };
  }

  async function markReleaseApplied(version) {
    await store.update((draft) => {
      draft.cache.appliedReleaseVersion = version;
    });
  }

  function start(enabled, intervalMs = pollIntervalMs) {
    if (!enabled || timer) return;
    pollSafe().catch(() => {});
    timer = setInterval(() => {
      pollSafe().catch(() => {});
    }, intervalMs);
    timer.unref?.();
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { poll, pollSafe, start, stop, getBroadcasts, getReleaseCheck, markReleaseApplied };
}
