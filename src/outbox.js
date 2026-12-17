/**
 * Outbox local → main. Типы: ack команд, stats, error.
 *Backoff 10 с → 5 мин из LIMITS. Запрещённые поля не попадают в исходящие тела.
 */
import { LIMITS } from "./constants.js";
import { TelemetryEnvelopeSchema } from "./schemas.js";
import { HttpError, newId, safeLog } from "./util.js";

/** Количество предыдущих неудач → задержка до следующей попытки. */
export function backoffFor(
  failures,
  minMs = LIMITS.pushBackoffMinMs,
  maxMs = LIMITS.pushBackoffMaxMs
) {
  const exponent = Math.max(0, Math.floor(Number(failures) || 0));
  return Math.min(maxMs, minMs * 2 ** exponent);
}

function sanitizePayload(type, payload) {
  if (type === "ack") {
    const commandId = payload?.commandId;
    if (typeof commandId !== "string" || !commandId) {
      throw new HttpError(400, "Некорректный идентификатор команды");
    }
    return { commandId };
  }
  if (type === "stats" || type === "error") {
    const parsed = TelemetryEnvelopeSchema.safeParse(payload);
    if (!parsed.success) throw new HttpError(400, "Некорректная телеметрия");
    return parsed.data;
  }
  throw new HttpError(400, "Неизвестный тип outbox");
}

export function createOutbox({
  store,
  fetchImpl = globalThis.fetch,
  baseUrl,
  backoffMinMs = LIMITS.pushBackoffMinMs,
  backoffMaxMs = LIMITS.pushBackoffMaxMs,
  batchSize = LIMITS.telemetryBatch,
  timeoutMs = LIMITS.remoteTimeoutMs,
  extensionVersion = "",
  now = Date.now,
  logger = () => {}
} = {}) {
  let draining = false;
  let timer = null;

  async function enqueue(type, payload) {
    const item = {
      id: newId(),
      type,
      payload: sanitizePayload(type, payload),
      attempts: 0,
      nextAttemptAt: now(),
      createdAt: now()
    };
    await store.update((draft) => {
      draft.outbox.push(item);
    });
    safeLog(logger, "outbox.enqueue", { type, size: 1 });
    return item.id;
  }

  function deviceHeaders(deviceId, extensionVersion) {
    return {
      ...(deviceId ? { "X-Device-Id": deviceId } : {}),
      ...(extensionVersion ? { "X-Extension-Version": extensionVersion } : {})
    };
  }

  function buildRequest(item, context = {}) {
    const headers = deviceHeaders(context.deviceId, context.extensionVersion);
    if (item.type === "ack") {
      return {
        url: new URL("/api/commands/ack", baseUrl).toString(),
        body: { commandId: item.payload.commandId },
        headers
      };
    }
    return {
      url: new URL("/api/events/ingest", baseUrl).toString(),
      body: [item.payload],
      headers
    };
  }

  async function drain() {
    if (draining) return { processed: 0 };
    draining = true;
    try {
      const snapshot = await store.read();
      const context = {
        deviceId: snapshot.deviceId,
        extensionVersion: extensionVersion || snapshot.cache?.extensionVersion || ""
      };
      const due = snapshot.outbox
        .filter((item) => item.nextAttemptAt <= now())
        .slice(0, Math.max(1, batchSize));
      let processed = 0;

      for (const item of due) {
        const { url, body, headers } = buildRequest(item, context);
        let ok = false;
        let code = "NETWORK";
        try {
          const response = await fetchImpl(url, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...headers },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(timeoutMs)
          });
          ok = Boolean(response?.ok);
          if (!ok) code = `HTTP_${response?.status ?? 0}`;
        } catch {
          code = "NETWORK";
        }

        const current = await store.read();
        const exists = current.outbox.some((entry) => entry.id === item.id);
        if (!exists) continue;
        await store.update((draft) => {
          const index = draft.outbox.findIndex((entry) => entry.id === item.id);
          if (index < 0) return;
          if (ok) {
            draft.outbox.splice(index, 1);
          } else {
            const entry = draft.outbox[index];
            entry.attempts += 1;
            entry.nextAttemptAt = now() + backoffFor(entry.attempts - 1, backoffMinMs, backoffMaxMs);
            draft.lastError = code;
          }
        });
        if (ok) processed += 1;
        safeLog(logger, "outbox.deliver", { type: item.type, status: ok ? 200 : 0, code });
      }
      return { processed };
    } finally {
      draining = false;
    }
  }

  async function status() {
    const state = await store.read();
    return {
      size: state.outbox.length,
      pending: state.outbox.filter((item) => item.nextAttemptAt <= now()).length,
      lastError: state.lastError
    };
  }

  function start(intervalMs = 5_000) {
    if (timer) return;
    timer = setInterval(() => {
      drain().catch(() => {});
    }, intervalMs);
    timer.unref?.();
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { enqueue, drain, status, start, stop };
}
