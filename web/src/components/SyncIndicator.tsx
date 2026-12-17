import { syncStatus, type State } from "../store";
import type { SyncTone } from "../types";

const DOT: Record<SyncTone, string> = {
  ok: "bg-cf-live",
  warn: "bg-cf-live-busy",
  bad: "bg-cf-err"
};

const TEXT: Record<SyncTone, string> = {
  ok: "text-cf-ok",
  warn: "text-cf-warn",
  bad: "text-cf-err"
};

interface Props {
  state: State;
}

/** Информационный индикатор синхронизации — без кнопки обновления. */
export function SyncIndicator({ state }: Props) {
  const status = syncStatus(state);
  return (
    <div
      role="status"
      aria-live="polite"
      title={status.hint}
      aria-label={`${status.label}. ${status.hint}`}
      className={`inline-flex min-w-0 shrink-0 items-center gap-cf-2 text-[11px] font-medium ${TEXT[status.tone]}`}
    >
      <span
        aria-hidden="true"
        className={`h-[6px] w-[6px] shrink-0 rounded-full ${DOT[status.tone]} ${
          state.busy ? "animate-pulse" : ""
        }`}
      />
      <span className="truncate">{status.label}</span>
    </div>
  );
}
