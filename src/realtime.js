/** SSE и long-poll fallback. Heartbeat из LIMITS.sseHeartbeatMs. */
import { LIMITS } from "./constants.js";

const EVENT_TYPES = new Set(["revision", "announcement", "release"]);

function writeEvent(res, type, payload) {
  if (res.writableEnded) return;
  res.write(`event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`);
}

export function createRealtime({ heartbeatMs = LIMITS.sseHeartbeatMs, getRevision = () => 0 } = {}) {
  const listeners = new Set();

  function publish(type, payload) {
    if (!EVENT_TYPES.has(type)) return;
    for (const listener of [...listeners]) {
      try {
        listener(type, payload);
      } catch {
        /* изоляция слушателей */
      }
    }
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function handleStream(req, res) {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no"
    });
    writeEvent(res, "revision", { revision: getRevision() });

    const timer = setInterval(() => {
      if (!res.writableEnded) res.write(": heartbeat\n\n");
    }, heartbeatMs);
    timer.unref?.();

    const unsubscribe = subscribe((type, payload) => writeEvent(res, type, payload));
    res.on("close", () => {
      clearInterval(timer);
      unsubscribe();
    });
  }

  function waitForChange({ since = 0, timeout = 25 } = {}) {
    const from = Number.isFinite(Number(since)) ? Number(since) : 0;
    const seconds = Math.min(30, Math.max(1, Number(timeout) || 25));
    const changed = () => getRevision() > from;

    if (changed()) return Promise.resolve({ ok: true, revision: getRevision(), changed: true });

    return new Promise((resolve) => {
      let done = false;
      let unsubscribe = () => {};
      let timer = null;
      const finish = (value) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        unsubscribe();
        resolve({ ok: true, revision: getRevision(), changed: Boolean(value) });
      };
      unsubscribe = subscribe((type) => {
        if (type === "revision") finish(true);
      });
      timer = setTimeout(() => finish(changed()), seconds * 1000);
      timer.unref?.();
    });
  }

  return { publish, subscribe, handleStream, waitForChange };
}
