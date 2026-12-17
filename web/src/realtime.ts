import { API_BASE, api } from "./api";
import type { SyncChannel } from "./types";

/** Резервный опрос включается, если SSE недоступен или соединение прервалось. */
const POLL_MS = 12_000;

export interface RealtimeHandlers {
  getRevision: () => number;
  onSignal: (revision?: number) => void;
  onChannel: (channel: SyncChannel) => void;
}

export interface Realtime {
  stop: () => void;
}

export function startRealtime(handlers: RealtimeHandlers): Realtime {
  let source: EventSource | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;
  let current: SyncChannel = "poll";

  const setChannel = (channel: SyncChannel): void => {
    if (current === channel) return;
    current = channel;
    handlers.onChannel(channel);
  };

  const stopPolling = (): void => {
    if (pollTimer === null) return;
    clearInterval(pollTimer);
    pollTimer = null;
  };

  const startPolling = (): void => {
    if (stopped || pollTimer !== null) return;
    setChannel("poll");
    pollTimer = setInterval(() => {
      void api
        .pull(handlers.getRevision())
        .then((response) => {
          if (response.revision > handlers.getRevision()) handlers.onSignal(response.revision);
        })
        .catch(() => {
          // Ошибка опроса уже отражается в индикаторе синхронизации.
        });
    }, POLL_MS);
  };

  const closeSse = (): void => {
    if (!source) return;
    source.close();
    source = null;
  };

  const openSse = (): void => {
    if (stopped) return;
    if (typeof EventSource === "undefined") {
      startPolling();
      return;
    }
    closeSse();
    try {
      source = new EventSource(`${API_BASE}/stream`);
    } catch {
      startPolling();
      return;
    }

    source.addEventListener("open", () => {
      stopPolling();
      setChannel("sse");
    });

    source.addEventListener("revision", (event) => {
      try {
        const data = JSON.parse((event as MessageEvent<string>).data) as { revision?: number };
        if (typeof data.revision === "number" && data.revision > handlers.getRevision()) {
          handlers.onSignal(data.revision);
        }
      } catch {
        // Некорректное событие игнорируется, соединение остаётся активным.
      }
    });

    source.addEventListener("error", () => {
      closeSse();
      startPolling();
    });
  };

  const handleOnline = (): void => {
    if (!source) openSse();
  };

  window.addEventListener("online", handleOnline);
  openSse();

  return {
    stop(): void {
      stopped = true;
      window.removeEventListener("online", handleOnline);
      closeSse();
      stopPolling();
    }
  };
}
