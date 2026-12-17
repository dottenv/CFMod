import { useEffect, useState } from "react";
import type { Theme } from "../hooks/useTheme";
import type { AccountUser, Role } from "../types";
import { syncStatus, type State } from "../store";
import { formatTimestamp } from "../utils";
import { ConfirmDialog } from "./ConfirmDialog";
import { CheckIcon, LogoutIcon, MoonIcon, QrIcon, RefreshIcon, SunIcon } from "./Icons";

interface Props {
  state: State;
  theme: Theme;
  role: Role;
  user: AccountUser;
  /** Сотрудникам оставляем только данные и выход: лишние настройки скрыты. */
  compact?: boolean;
  /** Куда прокрутить при открытии вложенного пункта sidebar. */
  focus?: "account" | "settings" | "sync";
  onThemeChange: (theme: Theme) => void;
  onSettings: (patch: { assignee?: string }) => void;
  onRoleChange?: (role: Role) => void;
  onRetry: () => void;
  onLogout: () => void;
}

function Section({
  title,
  children,
  actions
}: {
  title: string;
  children: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <section className="cf-card-app p-cf-4">
      <div className="mb-cf-3 flex items-center justify-between gap-cf-2">
        <h2 className="text-[13px] font-medium text-cf-text">{title}</h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

/** Профиль: личные данные, настройки, синхронизация и выход. */
export function ProfileScreen({
  state,
  theme,
  role,
  user,
  compact = false,
  focus = "account",
  onThemeChange,
  onSettings,
  onRoleChange,
  onRetry,
  onLogout
}: Props) {
  const [assignee, setAssignee] = useState(state.assignee);
  const [saved, setSaved] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const status = syncStatus(state);
  const pending = state.queue.length + (state.pendingKp ? 1 : 0);
  const roleLabel = user.role === "admin" ? "Администратор" : "Сотрудник";

  useEffect(() => {
    if (compact && focus !== "account") return;
    const id =
      focus === "settings"
        ? "profile-settings"
        : focus === "sync"
          ? "profile-sync"
          : "profile-account";
    const node = document.getElementById(id);
    node?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [compact, focus]);

  const saveAssignee = (): void => {
    onSettings({ assignee });
    setSaved(true);
  };

  return (
    <div className="mx-auto w-full max-w-4xl space-y-cf-4 p-cf-4 pb-cf-6">
      <div id="profile-account" className="scroll-mt-cf-4">
        <section className="cf-card-app p-cf-4">
          <div className="flex flex-wrap items-center gap-cf-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-cf border border-cf-border bg-cf-soft text-[14px] font-medium text-cf-muted">
              {initials(user.name)}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-cf-2">
                <h2 className="truncate text-[15px] font-medium text-cf-text">{user.name}</h2>
                <span
                  className={`cf-badge ${user.role === "admin" ? "cf-badge--info" : "cf-badge--neutral"}`}
                >
                  {roleLabel}
                </span>
              </div>
              <p className="mt-0.5 text-[11px] leading-relaxed text-cf-muted">
                Логин: {user.login || "не задан"} · Роль назначает администратор в разделе «Люди».
              </p>
            </div>
            <button
              type="button"
              onClick={() => setConfirmLogout(true)}
              className="cf-btn cf-btn--ghost shrink-0"
            >
              <LogoutIcon className="h-4 w-4" />
              Выйти
            </button>
          </div>
        </section>
      </div>

      {!compact && <div id="profile-settings" className="scroll-mt-cf-4 space-y-cf-4">
        <Section title="Внешний вид">
          <div className="flex gap-cf-2">
            <button
              type="button"
              onClick={() => onThemeChange("light")}
              aria-pressed={theme === "light"}
              className={`flex flex-1 items-center justify-center gap-cf-2 rounded-cf border px-cf-3 py-cf-2 text-[13px] font-medium transition-colors ${
                theme === "light"
                  ? "border-cf-primary bg-cf-card text-cf-primary"
                  : "border-cf-border bg-cf-card text-cf-muted hover:bg-cf-soft"
              }`}
              style={{ minHeight: 38 }}
            >
              <SunIcon className="h-4 w-4" /> Светлая
            </button>
            <button
              type="button"
              onClick={() => onThemeChange("dark")}
              aria-pressed={theme === "dark"}
              className={`flex flex-1 items-center justify-center gap-cf-2 rounded-cf border px-cf-3 py-cf-2 text-[13px] font-medium transition-colors ${
                theme === "dark"
                  ? "border-cf-primary bg-cf-card text-cf-primary"
                  : "border-cf-border bg-cf-card text-cf-muted hover:bg-cf-soft"
              }`}
              style={{ minHeight: 38 }}
            >
              <MoonIcon className="h-4 w-4" /> Тёмная
            </button>
          </div>
        </Section>

        <Section title="Рабочее место">
          {user.role === "admin" && onRoleChange ? (
            <label className="block">
              <span className="mb-cf-1 block text-[11px] font-medium text-cf-muted">Режим работы</span>
              <select
                className="cf-field"
                style={{ minHeight: 38 }}
                value={role}
                onChange={(event) => onRoleChange(event.target.value as Role)}
              >
                <option value="planner">Планер</option>
                <option value="courier">Курьер</option>
                <option value="dispatcher">Диспетчер</option>
              </select>
            </label>
          ) : (
            <p className="text-xs leading-relaxed text-cf-muted">
              Режим работы доступен только администратору.
            </p>
          )}
        </Section>

        <Section title="Исполнитель по умолчанию">
          <label className="block">
            <span className="mb-cf-1 block text-[11px] font-medium text-cf-muted">
              Как к вам обращаться
            </span>
            <input
              id="setting-assignee"
              className="cf-field"
              value={assignee}
              placeholder="Как к вам обращаться"
              onChange={(event) => {
                setAssignee(event.target.value);
                setSaved(false);
              }}
            />
          </label>
          <p className="mt-cf-1 text-xs text-cf-muted">Подставляется в новые задачи.</p>
          <div className="mt-cf-4 flex items-center gap-cf-3">
            <button type="button" onClick={saveAssignee} className="cf-btn cf-btn--primary">
              Сохранить
            </button>
            {saved && (
              <span
                role="status"
                aria-live="polite"
                className="inline-flex items-center gap-cf-1 text-xs text-cf-ok"
              >
                <CheckIcon className="h-4 w-4" /> Сохранено
              </span>
            )}
          </div>
        </Section>
      </div>}

      {!compact && <div id="profile-sync" className="scroll-mt-cf-4">
        <Section title="Синхронизация" actions={<SyncStatusInline state={state} />}>
          <dl className="grid grid-cols-1 gap-x-cf-4 gap-y-cf-2 text-xs sm:grid-cols-2">
            <div className="flex justify-between gap-cf-2">
              <dt className="text-cf-muted">Последняя</dt>
              <dd className="text-right text-cf-text">{formatTimestamp(state.lastSyncAt)}</dd>
            </div>
            <div className="flex justify-between gap-cf-2">
              <dt className="text-cf-muted">В очереди</dt>
              <dd className="text-right text-cf-text">{pending}</dd>
            </div>
            <div className="flex justify-between gap-cf-2">
              <dt className="text-cf-muted">Канал</dt>
              <dd className="text-right text-cf-text">
                {state.channel === "sse" ? "постоянное соединение" : "резервный опрос"}
              </dd>
            </div>
            <div className="flex justify-between gap-cf-2">
              <dt className="text-cf-muted">Состояние</dt>
              <dd className="text-right text-cf-text">{status.hint}</dd>
            </div>
          </dl>
          {state.lastError && (
            <p
              role="status"
              className="mt-cf-3 rounded-cf-lg bg-cf-err-bg px-cf-3 py-cf-2 text-xs text-cf-err"
            >
              {state.lastError}
            </p>
          )}
          <div className="mt-cf-3 flex flex-wrap items-center gap-cf-2 border-t border-cf-border-soft pt-cf-3">
            <button
              type="button"
              className="cf-btn cf-btn--ghost"
              onClick={onRetry}
              disabled={state.busy}
            >
              <RefreshIcon className={`h-4 w-4 ${state.busy ? "animate-spin" : ""}`} />
              {state.busy ? "Проверяем…" : "Повторить синхронизацию"}
            </button>
            <p className="min-w-0 flex-1 text-[11px] leading-relaxed text-cf-muted">
              Изменения уходят по порядку. Если сервер недоступен, очередь отправится, когда он снова
              выйдет на связь.
            </p>
          </div>
        </Section>
      </div>}

      {!compact && <Section title="Подключение по QR">
        <div className="flex items-center gap-cf-2">
          <QrIcon className="h-5 w-5 shrink-0 text-cf-muted" />
          <p className="text-xs leading-relaxed text-cf-muted">
            Вход — по логину и паролю, их задаёт администратор в разделе «Люди». QR-код в
            расширении CFMod нужен для первого входа администратора и для привязки нового
            устройства: после сканирования введите одноразовый код приглашения сотрудника.
          </p>
        </div>
      </Section>}

      {!compact && (
        <p className="px-cf-1 text-center text-xs leading-relaxed text-cf-muted">
          Задачи, настройки и очередь изменений хранятся в этом браузере и на локальном сервере.
          Оффлайн-очередь отправляется по порядку при восстановлении связи. Секреты не сохраняются.
        </p>
      )}

      {confirmLogout && (
        <ConfirmDialog
          title="Выйти из аккаунта?"
          description="Вы выйдете из веб-клиента на этом устройстве. Задачи и очередь изменений сохранятся."
          confirmLabel="Выйти"
          tone="danger"
          onCancel={() => setConfirmLogout(false)}
          onConfirm={() => {
            setConfirmLogout(false);
            onLogout();
          }}
        />
      )}
    </div>
  );
}

function SyncStatusInline({ state }: { state: State }) {
  const status = syncStatus(state);
  return <span className="text-xs text-cf-muted">{status.label}</span>;
}
