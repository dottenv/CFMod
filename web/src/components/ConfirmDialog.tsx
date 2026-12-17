import { useModalFocus } from "../hooks/useModalFocus";
import { CloseIcon } from "./Icons";

interface Props {
  title: string;
  description?: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: "danger" | "primary";
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/** Модалка подтверждения действия с фокусом внутри и закрытием по Esc. */
export function ConfirmDialog({
  title,
  description,
  confirmLabel,
  cancelLabel = "Отмена",
  tone = "primary",
  busy = false,
  onCancel,
  onConfirm
}: Props) {
  const dialogRef = useModalFocus<HTMLDivElement>(onCancel);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-cf-4" role="presentation">
      <div
        aria-hidden="true"
        onClick={onCancel}
        className="cf-animate-fade absolute inset-0"
        style={{ background: "var(--cf-overlay)" }}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        tabIndex={-1}
        className="relative w-full max-w-sm rounded-cf-lg border border-cf-border bg-cf-card p-cf-4"
        style={{ boxShadow: "var(--cf-shadow-3)" }}
      >
        <div className="flex items-start justify-between gap-cf-2">
          <h2 id="confirm-dialog-title" className="text-[15px] font-medium text-cf-text">
            {title}
          </h2>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Закрыть"
            className="cf-icon-btn -mr-cf-1 -mt-cf-1 shrink-0"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>
        {description && (
          <p className="mt-cf-2 text-[12px] leading-relaxed text-cf-muted">{description}</p>
        )}
        <div className="mt-cf-4 flex justify-end gap-cf-2">
          <button type="button" onClick={onCancel} className="cf-btn cf-btn--ghost" data-autofocus>
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className={`cf-btn ${tone === "danger" ? "cf-btn--danger" : "cf-btn--primary"}`}
          >
            {busy ? "Подождите…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
