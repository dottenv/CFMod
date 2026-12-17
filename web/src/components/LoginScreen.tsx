import { useState } from "react";
import { LogoIcon, QrIcon, RefreshIcon } from "./Icons";

interface Props {
  /** Первый вход: подтверждение через QR создаст администратора. */
  requiresBootstrap?: boolean;
  error?: string | null;
  busy?: boolean;
  onRetry: () => void;
  /** Возвращает текст ошибки или null, если вход выполнен. */
  onLogin: (login: string, password: string) => Promise<string | null>;
}

const QR_STEPS = [
  "Откройте расширение CFMod на рабочем компьютере.",
  "В настройках расширения нажмите «Авторизовать веб-клиент».",
  "Отсканируйте QR-код телефоном или откройте ссылку в этом браузере."
];

/**
 * Экран входа. Основной способ — логин и пароль сотрудника: роль и права
 * сервер берёт из аккаунта. QR-код нужен для первого создания администратора
 * и для привязки нового устройства по коду приглашения.
 */
export function LoginScreen({
  requiresBootstrap = false,
  error = null,
  busy = false,
  onRetry,
  onLogin
}: Props) {
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (submitting || busy) return;
    setLocalError(null);
    if (!login.trim() || !password) {
      setLocalError("Введите логин и пароль.");
      return;
    }
    setSubmitting(true);
    try {
      const failure = await onLogin(login.trim(), password);
      if (failure) setLocalError(failure);
      else setPassword("");
    } finally {
      setSubmitting(false);
    }
  }

  const shownError = localError || error;
  const disabled = submitting || busy;

  return (
    <div className="min-h-dvh bg-cf-bg text-cf-text">
      <div className="mx-auto grid min-h-dvh w-full max-w-5xl items-center gap-cf-6 p-cf-4 lg:grid-cols-[1fr_380px] lg:gap-cf-8 lg:p-cf-8">
        <section className="min-w-0">
          <div className="flex items-center gap-cf-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-cf border border-cf-border bg-cf-card text-cf-primary">
              <LogoIcon className="h-5 w-5" />
            </span>
            <div>
              <p className="text-[15px] font-semibold leading-tight">CFMod</p>
              <p className="text-[11px] text-cf-muted">Планер и доставка сервисного центра</p>
            </div>
          </div>

          <h1 className="mt-cf-6 text-[26px] font-semibold leading-tight tracking-tight">
            {requiresBootstrap ? "Первый вход создаёт администратора" : "Вход в веб-клиент"}
          </h1>
          <p className="mt-cf-2 max-w-lg text-sm leading-relaxed text-cf-muted">
            {requiresBootstrap
              ? "Пользователей ещё нет. Первый подтверждённый вход через QR-код расширения закрепит за вами роль администратора. Потом вы зададите себе логин и пароль и добавите сотрудников."
              : "Войдите по логину и паролю, которые выдал администратор в разделе «Люди». Роль — администратор или сотрудник — уже записана в аккаунте."}
          </p>

          <div className="mt-cf-5 rounded-cf-lg border border-cf-border bg-cf-card p-cf-4">
            <div className="flex items-center gap-cf-2">
              <QrIcon className="h-4 w-4 text-cf-muted" />
              <p className="text-[12px] font-medium">Подключение по QR-коду</p>
            </div>
            <ol className="mt-cf-2 space-y-cf-2">
              {QR_STEPS.map((step, index) => (
                <li key={step} className="flex gap-cf-3">
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-cf border border-cf-border bg-cf-soft text-[10px] font-semibold text-cf-muted">
                    {index + 1}
                  </span>
                  <span className="text-[12px] leading-relaxed text-cf-text-2">{step}</span>
                </li>
              ))}
            </ol>
            <p className="mt-cf-3 border-t border-cf-border-soft pt-cf-2 text-[11px] leading-relaxed text-cf-muted">
              Новое устройство после QR попросит одноразовый код приглашения сотрудника. Код
              выдаёт администратор в разделе «Люди».
            </p>
            <button
              type="button"
              onClick={onRetry}
              disabled={disabled}
              className="cf-btn cf-btn--ghost mt-cf-3 w-full"
            >
              <RefreshIcon className={`h-4 w-4 ${busy ? "animate-spin" : ""}`} />
              {busy ? "Проверяем…" : "Проверить снова"}
            </button>
          </div>
        </section>

        <section className="rounded-cf-lg border border-cf-border bg-cf-card p-cf-5 shadow-cf-2">
          {requiresBootstrap ? (
            <>
              <div className="flex h-10 w-10 items-center justify-center rounded-cf border border-cf-border bg-cf-soft text-cf-primary">
                <QrIcon className="h-5 w-5" />
              </div>
              <h2 className="mt-cf-3 text-[15px] font-semibold">Ждём подтверждения</h2>
              <p className="mt-cf-1 text-[12px] leading-relaxed text-cf-muted">
                Откройте расширение CFMod, нажмите «Авторизовать веб-клиент» и откройте ссылку
                из QR-кода в этом браузере.
              </p>
            </>
          ) : (
            <>
              <h2 className="text-[15px] font-semibold">Логин и пароль</h2>
              <p className="mt-cf-1 text-[12px] leading-relaxed text-cf-muted">
                Логин и пароль задаёт администратор. Роль определяется аккаунтом.
              </p>
              <form onSubmit={(event) => void submit(event)} className="mt-cf-4 flex flex-col gap-cf-3">
                <label className="flex flex-col gap-1 text-[11px] font-medium text-cf-muted">
                  Логин
                  <input
                    className="cf-field"
                    value={login}
                    onChange={(event) => setLogin(event.target.value)}
                    autoComplete="username"
                    autoCapitalize="none"
                    spellCheck={false}
                    maxLength={40}
                    data-autofocus
                  />
                </label>
                <label className="flex flex-col gap-1 text-[11px] font-medium text-cf-muted">
                  Пароль
                  <input
                    className="cf-field"
                    type="password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    autoComplete="current-password"
                    maxLength={128}
                  />
                </label>
                <button
                  type="submit"
                  disabled={disabled || !login.trim() || !password}
                  className="cf-btn cf-btn--primary w-full"
                >
                  {submitting ? "Проверяем…" : "Войти"}
                </button>
              </form>
            </>
          )}

          {shownError && (
            <p
              role="alert"
              className="mt-cf-3 rounded-cf border p-cf-2 text-[12px] leading-relaxed text-cf-err"
              style={{ background: "var(--cf-err-bg)", borderColor: "var(--cf-err-border)" }}
            >
              {shownError}
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
