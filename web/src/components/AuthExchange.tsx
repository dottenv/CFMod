import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorText, isNetworkError, type QrStatus } from "../api";

interface Props {
  sessionId: string;
  claimToken: string;
  onApproved: () => void;
  onReturn: () => void;
  onInstalled?: () => void;
}

type Phase = "checking" | "link" | "error";

function statusMessage(status: QrStatus): string {
  switch (status) {
    case "pending":
      return "Код ещё не подтверждён расширением. Откройте расширение CFMod и нажмите «Авторизовать веб-клиент».";
    case "link_required":
      return "Устройство новое. Введите код приглашения сотрудника.";
    case "used":
      return "Этот код уже использован. Создайте новый код в расширении.";
    case "expired":
      return "Срок действия кода истёк. Создайте новый код в расширении.";
    case "unavailable":
      return "Код не найден. Создайте новый код в расширении.";
    default:
      return "Не удалось завершить вход. Откройте страницу входа заново.";
  }
}

/**
 * Обмен одноразового кода из /auth?session=...&claimToken=... на cookie.
 * Если устройство новое, сервер не впускает под администратором, а просит
 * одноразовый код приглашения сотрудника (его выдаёт администратор в «Людях»).
 */
export function AuthExchange({ sessionId, claimToken, onApproved, onReturn, onInstalled }: Props) {
  const [phase, setPhase] = useState<Phase>(claimToken ? "checking" : "error");
  const [error, setError] = useState<string | null>(
    claimToken ? null : "В ссылке нет одноразового токена. Откройте QR-код заново в расширении CFMod."
  );
  const [code, setCode] = useState("");
  const [linking, setLinking] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [canRecover, setCanRecover] = useState(false);
  const requested = useRef(false);
  const active = useRef(true);
  const onApprovedRef = useRef(onApproved);
  onApprovedRef.current = onApproved;
  const onInstalledRef = useRef(onInstalled);
  onInstalledRef.current = onInstalled;

  const exchange = useCallback(async () => {
    const result = await api.qrExchange(sessionId, claimToken);
    if (!active.current) return;
    if (result.status === "approved") {
      onApprovedRef.current();
      onInstalledRef.current?.();
      return;
    }
    if (result.status === "link_required") {
      setCanRecover(result.canRecover);
      setError(null);
      setPhase("link");
      return;
    }
    setPhase("error");
    setError(statusMessage(result.status));
  }, [sessionId, claimToken]);

  useEffect(() => {
    active.current = true;
    if (requested.current || !claimToken) return;
    requested.current = true;

    exchange().catch((reason: unknown) => {
      if (!active.current) return;
      setPhase("error");
      setError(
        isNetworkError(reason)
          ? "Нет связи с локальным сервером. Проверьте соединение и обновите страницу."
          : `Не удалось завершить вход. ${errorText(reason)}`
      );
    });

    return () => {
      active.current = false;
    };
  }, [claimToken, exchange]);

  async function submitLink(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    const clean = code.trim();
    if (!clean || linking) return;
    setLinking(true);
    setLinkError(null);
    try {
      await api.qrLink(sessionId, claimToken, clean);
      await exchange();
    } catch (reason) {
      setLinkError(
        isNetworkError(reason)
          ? "Нет связи с сервером. Проверьте соединение и повторите."
          : errorText(reason)
      );
    } finally {
      setLinking(false);
    }
  }

  async function recoverAdmin(): Promise<void> {
    if (linking) return;
    setLinking(true);
    setLinkError(null);
    try {
      await api.qrRecover(sessionId, claimToken);
      await exchange();
    } catch (reason) {
      setLinkError(
        isNetworkError(reason)
          ? "Нет связи с сервером. Проверьте соединение и повторите."
          : errorText(reason)
      );
    } finally {
      setLinking(false);
    }
  }

  if (phase === "checking") {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-cf-bg p-cf-4 text-cf-text">
        <div
          role="status"
          aria-live="polite"
          className="flex w-full max-w-sm flex-col items-center gap-cf-3 rounded-cf-lg border border-cf-border bg-cf-card p-cf-5 text-center"
        >
          <span
            className="h-8 w-8 animate-spin rounded-full border border-cf-border border-t-cf-primary"
            aria-hidden="true"
          />
          <p className="text-sm font-semibold">Проверяем подтверждение…</p>
          <p className="text-xs leading-relaxed text-cf-muted">
            Расширение подтверждает код, после чего браузер получит доступ.
          </p>
        </div>
      </div>
    );
  }

  if (phase === "link") {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-cf-bg p-cf-4 text-cf-text">
        <div className="w-full max-w-sm rounded-cf-lg border border-cf-border bg-cf-card p-cf-5 shadow-cf-2">
          <h1 className="text-base font-semibold">Подтвердите сотрудника</h1>
          <p className="mt-cf-1 text-sm leading-relaxed text-cf-muted">
            Это устройство ещё не привязано. Введите одноразовый код приглашения из раздела
            «Люди» — устройство запомнит сотрудника и его роль.
          </p>
          <form onSubmit={(event) => void submitLink(event)} className="mt-cf-3 flex flex-col gap-cf-2">
            <label className="flex flex-col gap-1 text-[11px] text-cf-muted">
              Код приглашения
              <input
                className="cf-field"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                placeholder="ABCD-EFGH"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                maxLength={16}
                data-autofocus
              />
            </label>
            {linkError && (
              <p
                role="alert"
                className="rounded-cf border p-cf-2 text-[12px] leading-relaxed text-cf-err"
                style={{ background: "var(--cf-err-bg)", borderColor: "var(--cf-err-border)" }}
              >
                {linkError}
              </p>
            )}
            <button
              type="submit"
              disabled={linking || !code.trim()}
              className="cf-btn cf-btn--primary w-full"
            >
              {linking ? "Проверяем…" : "Привязать устройство"}
            </button>
          </form>

          {canRecover && (
            <div className="mt-cf-4 border-t border-cf-border-soft pt-cf-3">
              <p className="text-[11px] leading-relaxed text-cf-muted">
                Пароли ещё не заданы. Войдите администратором, чтобы задать логины и пароли в
                разделе «Люди».
              </p>
              <button
                type="button"
                onClick={() => void recoverAdmin()}
                disabled={linking}
                className="cf-btn mt-cf-2 w-full"
              >
                Войти как администратор (первый вход)
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={onReturn}
            className="cf-btn cf-btn--ghost mt-cf-2 w-full"
          >
            Войти по логину и паролю
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-dvh items-center justify-center bg-cf-bg p-cf-4 text-cf-text">
      <div className="w-full max-w-sm rounded-cf-lg border border-cf-border bg-cf-card p-cf-5 shadow-cf-2">
        <div role="alert" className="flex flex-col gap-cf-3">
          <h1 className="text-base font-semibold">Не удалось войти</h1>
          <p className="text-sm leading-relaxed text-cf-muted">{error}</p>
          <button type="button" onClick={onReturn} data-autofocus className="cf-btn cf-btn--primary w-full">
            Вернуться на вход
          </button>
        </div>
      </div>
    </div>
  );
}
