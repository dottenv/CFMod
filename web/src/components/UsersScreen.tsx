import { useCallback, useEffect, useState } from "react";
import { api, errorText } from "../api";
import type { AccountUser } from "../types";
import { PlusIcon, RefreshIcon } from "./Icons";
import { Skeleton } from "./Skeleton";

interface Props {
  current: AccountUser;
  /** Выводит код приглашения в toast при выдаче. */
  onInviteCode?: (code: string, userName: string) => void;
  /** Администратор изменил свой аккаунт — обновить сессию. */
  onCurrentUpdate?: (user: AccountUser) => void;
}

interface CenterOption {
  id: string;
  name: string;
  code: string;
}

const ROLE_LABEL: Record<AccountUser["role"], string> = {
  admin: "Администратор",
  manager: "Сотрудник"
};

function formatDate(value: AccountUser["createdAt"]): string {
  const time = Date.parse(String(value ?? ""));
  if (!Number.isFinite(time)) return "—";
  return new Date(time).toLocaleDateString("ru-RU", { day: "2-digit", month: "short" });
}

/**
 * Пользователи сервиса. Экран доступен только администратору: он заводит
 * сотрудников, задаёт им логин и пароль, добавляет в график и при необходимости
 * выдаёт одноразовый код приглашения для QR-входа на новом устройстве.
 */
export function UsersScreen({ current, onInviteCode, onCurrentUpdate }: Props) {
  const [users, setUsers] = useState<AccountUser[]>([]);
  const [centers, setCenters] = useState<CenterOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [name, setName] = useState("");
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<AccountUser["role"]>("manager");
  const [serviceCenterId, setServiceCenterId] = useState("");

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editLogin, setEditLogin] = useState("");
  const [editPassword, setEditPassword] = useState("");
  const [editRole, setEditRole] = useState<AccountUser["role"]>("manager");
  const [editServiceCenterId, setEditServiceCenterId] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setUsers(await api.users.list());
      setError(null);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setLoading(false);
    }
    try {
      const directory = await api.courier.directory();
      setCenters(Array.isArray(directory.serviceCenters) ? directory.serviceCenters : []);
    } catch {
      // Справочник CrmFix не обязателен: аккаунт можно создать и без центра.
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const centerName = (id: string | undefined): string => {
    if (!id) return "";
    const center = centers.find((item) => item.id === id);
    return center ? center.name : "";
  };

  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    const cleanName = name.trim();
    const cleanLogin = login.trim();
    if (!cleanName || !cleanLogin || password.length < 4) {
      setError("Укажите имя, логин и пароль (пароль от 4 символов).");
      return;
    }
    if (busy) return;
    setBusy(true);
    try {
      const created = await api.users.create({
        name: cleanName,
        role,
        login: cleanLogin,
        password,
        ...(serviceCenterId ? { serviceCenterId } : {})
      });
      setUsers((list) => [...list, created.user]);
      onInviteCode?.(created.invite.code, created.user.name);
      setName("");
      setLogin("");
      setPassword("");
      setRole("manager");
      setServiceCenterId("");
      setError(null);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (user: AccountUser) => {
    setEditingId(user.id);
    setEditName(user.name);
    setEditLogin(user.login || "");
    setEditPassword("");
    setEditRole(user.role);
    setEditServiceCenterId(user.serviceCenterId || "");
    setError(null);
  };

  const saveEdit = async (event: React.FormEvent, user: AccountUser) => {
    event.preventDefault();
    if (busy) return;
    const cleanName = editName.trim();
    const cleanLogin = editLogin.trim();
    if (!cleanName) {
      setError("Имя не может быть пустым.");
      return;
    }
    if (!user.login && !cleanLogin) {
      setError("Задайте логин и пароль, чтобы сотрудник мог войти.");
      return;
    }
    if (!user.hasPassword && !editPassword) {
      setError("Задайте пароль (от 4 символов).");
      return;
    }
    if (editPassword && editPassword.length < 4) {
      setError("Пароль короче 4 символов.");
      return;
    }
    const patch: {
      name?: string;
      role?: AccountUser["role"];
      login?: string;
      password?: string;
      serviceCenterId?: string;
    } = {};
    if (cleanName !== user.name) patch.name = cleanName;
    if (cleanLogin !== (user.login || "")) patch.login = cleanLogin;
    if (editPassword) patch.password = editPassword;
    if (editRole !== user.role) patch.role = editRole;
    if ((editServiceCenterId || "") !== (user.serviceCenterId || "")) {
      patch.serviceCenterId = editServiceCenterId;
    }
    if (!Object.keys(patch).length) {
      setEditingId(null);
      return;
    }
    setBusy(true);
    try {
      const updated = await api.users.patch(user.id, patch);
      setUsers((list) => list.map((item) => (item.id === updated.id ? updated : item)));
      if (updated.id === current.id) onCurrentUpdate?.(updated);
      setEditingId(null);
      setEditPassword("");
      setError(null);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  };

  const issueInvite = async (user: AccountUser) => {
    if (busy) return;
    setBusy(true);
    try {
      const next = await api.users.invite(user.id);
      onInviteCode?.(next.code, user.name);
      setError(null);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (user: AccountUser) => {
    if (busy) return;
    setBusy(true);
    try {
      const updated = await api.users.patch(user.id, { disabled: !user.disabled });
      setUsers((list) => list.map((item) => (item.id === updated.id ? updated : item)));
      setError(null);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  };

  const centerSelect = (
    value: string,
    onChange: (value: string) => void,
    id: string
  ) => (
    <>
      <label className="cf-label mt-cf-2" htmlFor={id}>
        Сервисный центр (для графика)
      </label>
      <select
        id={id}
        className="cf-field"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">— не выбран —</option>
        {centers.map((center) => (
          <option key={center.id} value={center.id}>
            {center.code ? `${center.code} · ` : ""}
            {center.name}
          </option>
        ))}
      </select>
    </>
  );

  return (
    <div className="mx-auto w-full max-w-4xl px-cf-3 py-cf-4 min-[900px]:px-cf-5">
      <div className="flex flex-wrap items-end justify-between gap-cf-2">
        <div>
          <h1 className="text-[17px] font-semibold leading-tight">Пользователи</h1>
          <p className="mt-cf-1 text-[12px] text-cf-muted">
            {users.length} {users.length === 1 ? "аккаунт" : "аккаунтов"} · вы{" "}
            {ROLE_LABEL[current.role].toLowerCase()} «{current.name}»
          </p>
        </div>
        <button type="button" onClick={() => void load()} className="cf-btn cf-btn--ghost" disabled={loading}>
          <RefreshIcon className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          Обновить
        </button>
      </div>

      {!current.hasPassword && (
        <div
          role="status"
          className="mt-cf-3 rounded-cf border border-cf-border bg-cf-warn-bg p-cf-2 text-[12px] leading-relaxed text-cf-warn"
        >
          У вашего аккаунта ещё нет логина и пароля. Нажмите «Изменить» напротив себя и задайте
          их — после этого вход по QR перестанет входить администратором автоматически.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mt-cf-3 flex flex-wrap items-center gap-cf-2 rounded-cf border p-cf-2 text-[12px] text-cf-err"
          style={{ background: "var(--cf-err-bg)", borderColor: "var(--cf-err-border)" }}
        >
          <span className="min-w-0 flex-1">{error}</span>
          <button type="button" className="cf-btn cf-btn--ghost" disabled={loading} onClick={() => void load()}>
            Повторить
          </button>
        </div>
      )}

      <div className="mt-cf-4 grid gap-cf-4 lg:grid-cols-[1fr_320px]">
        <section className="min-w-0 rounded-cf-lg border border-cf-border bg-cf-card">
          <div className="border-b border-cf-border-soft px-cf-3 py-cf-2 text-[11px] font-medium uppercase tracking-[0.08em] text-cf-muted-2">
            Аккаунты
          </div>

          {loading && users.length === 0 ? (
            <Skeleton count={3} className="m-cf-3" itemClassName="h-12 w-full" label="Загрузка пользователей" />
          ) : users.length === 0 ? (
            <p className="cf-empty">Пользователей нет. Добавьте первого сотрудника справа.</p>
          ) : (
            <ul className="divide-y divide-cf-border-soft">
              {users.map((user) => (
                <li key={user.id} className="px-cf-3 py-cf-2">
                  <div className="flex flex-wrap items-center gap-cf-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-cf-2">
                        <span className="truncate text-[13px] font-medium">{user.name}</span>
                        <span className={`cf-badge ${user.role === "admin" ? "cf-badge--info" : "cf-badge--neutral"}`}>
                          {ROLE_LABEL[user.role]}
                        </span>
                        {user.disabled && <span className="cf-badge cf-badge--err">Заблокирован</span>}
                        {user.id === current.id && <span className="cf-badge cf-badge--neutral">Это вы</span>}
                      </div>
                      <p className="mt-0.5 text-[11px] text-cf-muted">
                        {user.login ? `Логин: ${user.login}` : "Логин не задан"}
                        {user.hasPassword === false ? " · пароль не задан" : ""}
                        {centerName(user.serviceCenterId) ? ` · ${centerName(user.serviceCenterId)}` : ""}
                        {" · "}с {formatDate(user.createdAt)}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-cf-1">
                      <button
                        type="button"
                        onClick={() => startEdit(user)}
                        className="cf-btn cf-btn--ghost"
                        disabled={busy}
                      >
                        Изменить
                      </button>
                      <button
                        type="button"
                        onClick={() => void issueInvite(user)}
                        className="cf-btn cf-btn--ghost"
                        disabled={busy || user.disabled}
                        title="Одноразовый код для QR-входа на новом устройстве"
                      >
                        Код
                      </button>
                      <button
                        type="button"
                        onClick={() => void toggle(user)}
                        className={`cf-btn ${user.disabled ? "cf-btn--ghost" : "cf-btn--danger"}`}
                        disabled={busy}
                      >
                        {user.disabled ? "Включить" : "Блокировать"}
                      </button>
                    </div>
                  </div>

                  {editingId === user.id && (
                    <form
                      onSubmit={(event) => void saveEdit(event, user)}
                      className="mt-cf-3 rounded-cf border border-cf-border-soft bg-cf-soft p-cf-3"
                    >
                      <p className="text-[12px] font-medium">Изменить аккаунт «{user.name}»</p>
                      <label className="cf-label mt-cf-2" htmlFor={`edit-name-${user.id}`}>
                        Имя
                      </label>
                      <input
                        id={`edit-name-${user.id}`}
                        className="cf-field"
                        value={editName}
                        onChange={(event) => setEditName(event.target.value)}
                        maxLength={80}
                      />
                      <label className="cf-label mt-cf-2" htmlFor={`edit-login-${user.id}`}>
                        Логин
                      </label>
                      <input
                        id={`edit-login-${user.id}`}
                        className="cf-field"
                        value={editLogin}
                        onChange={(event) => setEditLogin(event.target.value)}
                        autoComplete="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        maxLength={40}
                        placeholder="латиница, цифры, точка или дефис"
                      />
                      <label className="cf-label mt-cf-2" htmlFor={`edit-password-${user.id}`}>
                        {user.hasPassword ? "Новый пароль (оставьте пустым, чтобы не менять)" : "Пароль"}
                      </label>
                      <input
                        id={`edit-password-${user.id}`}
                        className="cf-field"
                        type="password"
                        value={editPassword}
                        onChange={(event) => setEditPassword(event.target.value)}
                        autoComplete="new-password"
                        maxLength={128}
                      />
                      <label className="cf-label mt-cf-2" htmlFor={`edit-role-${user.id}`}>
                        Роль
                      </label>
                      <select
                        id={`edit-role-${user.id}`}
                        className="cf-field"
                        value={editRole}
                        onChange={(event) => setEditRole(event.target.value as AccountUser["role"])}
                      >
                        <option value="manager">Сотрудник</option>
                        <option value="admin">Администратор</option>
                      </select>
                      {centerSelect(editServiceCenterId, setEditServiceCenterId, `edit-center-${user.id}`)}
                      <div className="mt-cf-3 flex gap-cf-2">
                        <button type="submit" className="cf-btn cf-btn--primary" disabled={busy}>
                          {busy ? "Сохраняю…" : "Сохранить"}
                        </button>
                        <button
                          type="button"
                          className="cf-btn cf-btn--ghost"
                          disabled={busy}
                          onClick={() => setEditingId(null)}
                        >
                          Отмена
                        </button>
                      </div>
                    </form>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <aside className="grid gap-cf-4">
          <form onSubmit={(event) => void create(event)} className="rounded-cf-lg border border-cf-border bg-cf-card p-cf-3">
            <h2 className="text-[13px] font-semibold">Добавить сотрудника</h2>
            <p className="mt-cf-1 text-[11px] leading-relaxed text-cf-muted">
              Сотрудник войдёт по логину и паролю. Роль и привязка к сервису сохранятся в
              аккаунте; он сразу появится в графике.
            </p>
            <label className="cf-label mt-cf-3" htmlFor="user-name">
              Имя
            </label>
            <input
              id="user-name"
              className="cf-field"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Например, Хромов Сергей"
              maxLength={80}
              autoComplete="off"
            />
            <label className="cf-label mt-cf-2" htmlFor="user-login">
              Логин
            </label>
            <input
              id="user-login"
              className="cf-field"
              value={login}
              onChange={(event) => setLogin(event.target.value)}
              placeholder="Например, hromov"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={40}
            />
            <label className="cf-label mt-cf-2" htmlFor="user-password">
              Пароль
            </label>
            <input
              id="user-password"
              className="cf-field"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="new-password"
              maxLength={128}
            />
            <label className="cf-label mt-cf-2" htmlFor="user-role">
              Роль
            </label>
            <select
              id="user-role"
              className="cf-field"
              value={role}
              onChange={(event) => setRole(event.target.value as AccountUser["role"])}
            >
              <option value="manager">Сотрудник</option>
              <option value="admin">Администратор</option>
            </select>
            {centerSelect(serviceCenterId, setServiceCenterId, "user-center")}
            <button
              type="submit"
              className="cf-btn cf-btn--primary mt-cf-3 w-full"
              disabled={busy || !name.trim() || !login.trim() || password.length < 4}
            >
              <PlusIcon className="h-4 w-4" />
              Добавить сотрудника
            </button>
          </form>

          <div className="rounded-cf-lg border border-cf-border bg-cf-card p-cf-3">
            <h2 className="text-[13px] font-semibold">Как подключить сотрудника</h2>
            <ol className="mt-cf-2 space-y-cf-2 text-[11px] leading-relaxed text-cf-muted">
              <li>1. Задайте сотруднику логин и пароль — он войдёт с любого устройства.</li>
              <li>
                2. Для входа по QR нажмите «Код» и передайте одноразовый код сотруднику.
              </li>
              <li>
                3. Сотрудник подтверждает вход расширением и вводит код — устройство
                привязывается к его аккаунту.
              </li>
            </ol>
          </div>
        </aside>
      </div>
    </div>
  );
}
