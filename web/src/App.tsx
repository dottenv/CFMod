import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  MobileDrawer,
  Sidebar,
  ROLE_LABEL,
  leafLabelForTab,
  sectionForTab,
  visibleSections
} from "./components/AppNav";
import { AuthExchange } from "./components/AuthExchange";
import { DeliveryScreen } from "./components/DeliveryScreen";
import { LoginScreen } from "./components/LoginScreen";
import { UsersScreen } from "./components/UsersScreen";
import { FilterTabs } from "./components/FilterTabs";
import { CloseIcon, MenuIcon, OfflineIcon, PlusIcon, RefreshIcon } from "./components/Icons";
import { InstallScreen } from "./components/InstallScreen";
import { ScheduleScreen } from "./components/ScheduleScreen";
import { SearchField } from "./components/SearchField";
import { Skeleton } from "./components/Skeleton";
import { KpScreen } from "./components/KpScreen";
import { NotificationsScreen } from "./components/NotificationsScreen";
import { ProfileScreen } from "./components/ProfileScreen";
import { SyncIndicator } from "./components/SyncIndicator";
import { TaskBoard } from "./components/TaskBoard";
import { TaskSheet } from "./components/TaskSheet";
import { api, errorText, isUnauthorized } from "./api";
import { useDoubleTap } from "./hooks/useDoubleTap";
import { useTheme } from "./hooks/useTheme";
import { readRole, writeRole } from "./roles";
import { clearCachedUser, readCachedUser, writeCachedUser } from "./session";
import { store, type State } from "./store";
import type { AccountUser, Filter, Role, Status, Tab, Task, TaskDraft } from "./types";
import { isTodayTask, matchesQuery, STATUS_LABEL, todayCaption } from "./utils";

type SheetState = { mode: "create" } | { mode: "edit"; id: string } | null;

type ToastTone = "info" | "ok" | "warn" | "err";

interface ToastItem {
  id: string;
  title: string;
  text?: string;
  tone: ToastTone;
  createdAt: number;
  duration: number;
}

interface ToastDraft {
  key: string;
  title: string;
  text?: string;
  tone: ToastTone;
}

const TOAST_MS = 5200;
const DEDUP_MS = 2600;

function Toast({ item, onDismiss }: { item: ToastItem; onDismiss: (id: string) => void }) {
  useEffect(() => {
    const timer = window.setTimeout(() => onDismiss(item.id), item.duration);
    return () => window.clearTimeout(timer);
  }, [item.id, item.duration, onDismiss]);

  return (
    <div className="cf-toast" role="status">
      <div className="cf-toast-body">
        <div className="cf-toast-title">{item.title}</div>
        {item.text && <div className="cf-toast-text">{item.text}</div>}
      </div>
      <button
        type="button"
        className="cf-toast-close"
        aria-label="Закрыть уведомление"
        onClick={() => onDismiss(item.id)}
      >
        <CloseIcon className="h-4 w-4" />
      </button>
    </div>
  );
}

function ToastStack({ items, onDismiss }: { items: ToastItem[]; onDismiss: (id: string) => void }) {
  if (items.length === 0) return null;
  return (
    <div className="cf-toast-stack" role="region" aria-label="Уведомления" aria-live="polite">
      {items.map((item) => (
        <Toast key={item.id} item={item} onDismiss={onDismiss} />
      ))}
    </div>
  );
}

function shorten(value: string): string {
  return value.length > 72 ? `${value.slice(0, 71)}…` : value;
}

function parseTime(value: string): number {
  const time = Date.parse(value);
  return Number.isNaN(time) ? 0 : time;
}

/** Compare two store snapshots; called only after the first ready state has been seen. */
function diffSnapshots(previous: State, current: State): ToastDraft[] {
  if (!current.ready) return [];

  const beforeById = new Map(previous.tasks.map((task) => [task.id, task]));
  const currentIds = new Set(current.tasks.map((task) => task.id));
  const result: ToastDraft[] = [];
  const now = Date.now();

  for (const task of current.tasks) {
    const before = beforeById.get(task.id);
    if (!before) {
      result.push({
        key: `new:${task.id}`,
        title: "Новая задача",
        text: shorten(task.title),
        tone: "info"
      });
      continue;
    }

    if (before.status !== task.status) {
      result.push({
        key: `status:${task.id}:${task.status}:${task.updatedAt}`,
        title: "Статус обновлён",
        text: `${shorten(task.title)} → ${STATUS_LABEL[task.status]}`,
        tone: task.status === "done" ? "ok" : task.status === "cancelled" ? "warn" : "info"
      });
      continue;
    }

    const basicChanged =
      before.title !== task.title ||
      before.notes !== task.notes ||
      before.dueAt !== task.dueAt ||
      before.priority !== task.priority ||
      before.assignee !== task.assignee ||
      before.orderRef?.num !== task.orderRef?.num;
    const checklistChanged =
      before.checklist.length !== task.checklist.length ||
      task.checklist.some((item, index) => {
        const old = before.checklist[index];
        return !old || old.id !== item.id || old.text !== item.text || old.done !== item.done;
      });

    // Just-created tasks get their own "Новая задача" toast; don't duplicate it on the server echo.
    const createdJustNow = now - parseTime(task.createdAt) < 6000;
    if ((basicChanged || checklistChanged) && !createdJustNow) {
      result.push({
        key: `update:${task.id}:${task.updatedAt}`,
        title: "Задача изменена",
        text: shorten(task.title),
        tone: "info"
      });
    }
  }

  for (const task of previous.tasks) {
    if (!currentIds.has(task.id)) {
      result.push({
        key: `delete:${task.id}`,
        title: "Задача удалена",
        text: shorten(task.title),
        tone: "err"
      });
    }
  }

  return result;
}

interface AuthParams {
  sessionId: string;
  claimToken: string;
}

/** Сессия веб-клиента: аккаунт приходит с сервера, а не из localStorage. */
type SessionView =
  | { phase: "loading" }
  | { phase: "login"; requiresBootstrap: boolean; error: string | null }
  | { phase: "ready"; user: AccountUser; offline: boolean };

/** Код из /auth?session=...&claimToken=... живёт только до обмена на cookie. */
function readAuthSession(): AuthParams | null {
  if (typeof window === "undefined") return null;
  const url = new URL(window.location.href);
  if (url.pathname !== "/auth") return null;
  const sessionId = url.searchParams.get("session") || "";
  if (!sessionId) return null;
  return { sessionId, claimToken: url.searchParams.get("claimToken") || "" };
}

export default function App() {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const { theme, setTheme } = useTheme();

  const [authSession, setAuthSession] = useState<AuthParams | null>(readAuthSession);
  const [showInstall, setShowInstall] = useState(false);
  const [tab, setTab] = useState<Tab>("today");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => typeof window !== "undefined" && window.innerWidth < 1024
  );
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [sheet, setSheet] = useState<SheetState>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  // Рабочее место: планер, курьер или диспетчер. Хранится в sessionStorage.
  const [role, setRole] = useState<Role>(() => readRole() ?? "planner");

  // Чистка списка: второе нажатие за 4 секунды удаляет все задачи разом.
  const { armed: clearArmed, tap: clearTap } = useDoubleTap(4000, () => {
    void store.clearAll();
  });

  /** Вход проверяется у сервера: источник правды об аккаунте — cookie-сессия. */
  const [session, setSession] = useState<SessionView>({ phase: "loading" });

  // Обычный сотрудник не переключает режимы; доступ к разделам ограничен ролью аккаунта.
  useEffect(() => {
    if (session.phase === "ready" && session.user.role !== "admin" && role !== "planner") {
      writeRole("planner");
      setRole("planner");
    }
  }, [session, role]);

  const changeRole = useCallback((next: Role) => {
    // Роль интерфейса (планер/курьер/диспетчер) переключает только администратор.
    if (session.phase === "ready" && session.user.role !== "admin") return;
    writeRole(next);
    setRole(next);
  }, [session]);

  const refreshSession = useCallback(async (options: { silent?: boolean } = {}) => {
    if (!options.silent) setSession({ phase: "loading" });
    try {
      const current = await api.session();
      if (current.authorized && current.user) {
        // /login остаётся в адресной строке после входа: возвращаем рабочий адрес.
        if (window.location.pathname === "/login") {
          window.history.replaceState(null, "", "/");
        }
        writeCachedUser(current.user);
        setSession({ phase: "ready", user: current.user, offline: false });
        return;
      }
      clearCachedUser();
      let requiresBootstrap = false;
      try {
        requiresBootstrap = (await api.setup()).requiresBootstrap;
      } catch {
        // Сервер без /auth/setup — обычный экран входа.
      }
      setSession({ phase: "login", requiresBootstrap, error: null });
    } catch (reason) {
      // Рабочая машина выключена: открываем приложение с последним аккаунтом,
      // задачи и очередь изменений уже лежат в localStorage.
      const cached = readCachedUser();
      if (cached && !isUnauthorized(reason)) {
        setSession({ phase: "ready", user: cached, offline: true });
        return;
      }
      if (isUnauthorized(reason)) clearCachedUser();
      setSession({ phase: "login", requiresBootstrap: false, error: errorText(reason) });
    }
  }, []);

  useEffect(() => {
    if (authSession) return;
    void refreshSession();
  }, [authSession, refreshSession]);

  /** Вход по логину и паролю: сервер возвращает аккаунт и его роль. */
  const loginWithPassword = useCallback(
    async (login: string, password: string): Promise<string | null> => {
      try {
        const user = await api.login(login, password);
        if (window.location.pathname === "/login") {
          window.history.replaceState(null, "", "/");
        }
        writeCachedUser(user);
        setSession({ phase: "ready", user, offline: false });
        return null;
      } catch (reason) {
        return errorText(reason);
      }
    },
    []
  );

  /** Администратор изменил свой аккаунт (имя, роль, пароль) — обновляем сессию. */
  const updateSessionUser = useCallback((user: AccountUser) => {
    writeCachedUser(user);
    setSession((current) =>
      current.phase === "ready" && current.user.id === user.id ? { ...current, user } : current
    );
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // Локальный выход важнее ответа сервера: cookie всё равно истечёт.
    }
    clearCachedUser();
    store.stop();
    await refreshSession();
  }, [refreshSession]);

  const lastSnapshot = useRef<State | null>(null);
  const waitingForReady = useRef(true);
  const recentToasts = useRef(new Map<string, number>());

  const dismissToast = useCallback((id: string) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const pushToast = useCallback((draft: ToastDraft) => {
    const now = Date.now();
    const last = recentToasts.current.get(draft.key);
    if (last !== undefined && now - last < DEDUP_MS) return;
    recentToasts.current.set(draft.key, now);
    if (recentToasts.current.size > 60) recentToasts.current.clear();

    const id = `${draft.key}-${now}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((current) => [
      ...current.slice(-3),
      { ...draft, id, createdAt: now, duration: TOAST_MS }
    ]);
  }, []);

  const showInviteCode = useCallback((code: string, userName: string) => {
    pushToast({
      key: `invite:${code}`,
      title: "Код приглашения для QR",
      text: `Для «${userName}». Код: ${code}`,
      tone: "ok"
    });
  }, [pushToast]);

  /**
   * Toast diffing subscription is registered before store.init(), so the initial
   * snapshot (and the first bootstrap pull) never produces notifications.
   */
  useEffect(() => {
    lastSnapshot.current = store.getSnapshot();
    waitingForReady.current = true;
    return store.subscribe(() => {
      const current = store.getSnapshot();
      const previous = lastSnapshot.current;
      lastSnapshot.current = current;

      if (!current.ready) {
        waitingForReady.current = true;
        return;
      }
      if (waitingForReady.current) {
        waitingForReady.current = false;
        return;
      }
      if (!previous || previous === current) return;

      for (const draft of diffSnapshots(previous, current)) pushToast(draft);
    });
  }, [pushToast]);

  /**
   * На /auth store не запускаем: иначе синхронизация уйдёт на сервер до получения cookie.
   * После успешного обмена store перезапускается с cookie, при возврате без обмена — стартует обычно.
   */
  useEffect(() => {
    if (authSession || session.phase !== "ready") return;
    store.init();
    return () => store.stop();
  }, [authSession, session.phase]);

  /** Сессия истекла или её отозвали: возвращаем экран входа с новой cookie. */
  useEffect(() => {
    if (state.unauthorized) void refreshSession();
  }, [state.unauthorized, refreshSession]);

  /** Связь вернулась после оффлайн-входа: тихо проверяем, что сессия ещё действительна. */
  const wasOnline = useRef(false);
  useEffect(() => {
    if (state.online && !wasOnline.current && session.phase === "ready" && session.offline) {
      void refreshSession({ silent: true });
    }
    wasOnline.current = state.online;
  }, [state.online, session, refreshSession]);

  const approveAuth = useCallback(() => {
    window.history.replaceState(null, "", "/");
    store.reauthorize();
    setAuthSession(null);
    void refreshSession({ silent: true });
  }, [refreshSession]);

  const returnToPlanner = useCallback(() => {
    window.history.replaceState(null, "", "/");
    setAuthSession(null);
  }, []);

  const { visible, all, counts } = useMemo(() => {
    const all = state.tasks.filter((task) => !task.deleted);
    const counts: Record<Filter, number> = { all: all.length, orders: 0, system: 0 };
    for (const task of all) {
      if (task.orderRef?.num || task.kind === "order") counts.orders += 1;
      if (task.kind === "system") counts.system += 1;
    }
    const visible = all.filter((task) => {
      if (tab === "today" && !isTodayTask(task)) return false;
      if (filter === "orders" && !(task.orderRef?.num || task.kind === "order")) return false;
      if (filter === "system" && task.kind !== "system") return false;
      return matchesQuery(task, query);
    });
    return { all, visible, counts };
  }, [state.tasks, tab, filter, query]);

  const editing = sheet?.mode === "edit" ? all.find((task) => task.id === sheet.id) : undefined;
  const activeCount = all.filter(
    (task) => task.status === "todo" || task.status === "in_progress"
  ).length;
  const todayCount = all.filter(isTodayTask).length;

  /** Скрытые разделы недоступны не только в меню, но и прямым переходом. */
  const tabAllowed = useCallback(
    (next: Tab): boolean => {
      if (session.phase !== "ready") return true;
      return visibleSections(session.user, role).some((section) =>
        section.children.some((child) => child.id === next)
      );
    },
    [role, session]
  );

  useEffect(() => {
    if (session.phase === "ready" && !tabAllowed(tab)) setTab("today");
  }, [role, session, tab, tabAllowed]);

  const changeTab = useCallback(
    (next: Tab) => {
      if (!tabAllowed(next)) return;
      setTab(next);
      setMobileNavOpen(false);
    },
    [tabAllowed]
  );

  const header =
    tab === "today"
      ? { title: "Сегодня", subtitle: todayCaption() }
      : tab === "tasks"
        ? { title: "Задачи", subtitle: `${activeCount} активных · ${todayCount} на сегодня` }
        : tab === "schedule"
          ? { title: "График работы", subtitle: "Табель смен по сервисам" }
          : tab === "delivery"
            ? { title: "Доставка", subtitle: "Курьерские задания" }
            : tab === "kp"
              ? { title: "КП · Настройки", subtitle: "Скидки, маржа и режим цены" }
              : tab === "kp-preview"
                ? { title: "КП · Превью", subtitle: "Сводка текущих правил" }
                : tab === "users"
                  ? { title: "Люди · Сотрудники", subtitle: "Доступ сотрудников и приглашения" }
                  : tab === "notifications"
                    ? { title: "Уведомления", subtitle: "События и напоминания" }
                    : tab === "profile"
                      ? { title: "Профиль", subtitle: "Личные данные и настройки" }
                      : tab === "profile-settings"
                        ? { title: "Профиль · Настройки", subtitle: "Внешний вид, рабочее место и исполнитель" }
                        : { title: "Профиль · Синхронизация", subtitle: "Состояние обмена и очередь" };
  const activeSection = sectionForTab(tab);
  const sectionTitle = activeSection?.label ?? "";
  const leafTitle = leafLabelForTab(tab);

  const emptyText =
    tab === "today"
      ? "На сегодня задач нет. Нажмите «+», чтобы добавить."
      : filter === "orders"
        ? "Задач по заказам пока нет."
        : filter === "system"
          ? "Системных задач пока нет."
          : query.trim()
            ? "По запросу ничего не найдено."
            : "Список задач пуст. Нажмите «+», чтобы создать задачу.";

  if (authSession) {
    return (
      <AuthExchange
        sessionId={authSession.sessionId}
        claimToken={authSession.claimToken}
        onApproved={approveAuth}
        onReturn={returnToPlanner}
        onInstalled={() => setShowInstall(true)}
      />
    );
  }

  /** Экран установки показывается только сразу после успешного QR-входа. */
  if (showInstall) {
    return <InstallScreen onContinue={() => setShowInstall(false)} />;
  }

  if (session.phase === "loading") {
    return (
      <div
        role="status"
        aria-live="polite"
        aria-label="Загрузка приложения"
        className="flex min-h-dvh flex-col bg-cf-bg text-cf-text"
      >
        <span className="sr-only">Проверяем сессию и загружаем данные…</span>
        <div aria-hidden="true" className="border-b border-cf-border bg-cf-card px-cf-3 py-cf-3">
          <div className="cf-skeleton h-3 w-24" />
          <div className="cf-skeleton mt-cf-2 h-4 w-40" />
        </div>
        <div aria-hidden="true" className="mx-auto w-full max-w-3xl flex-1 space-y-cf-3 p-cf-4">
          <div className="cf-skeleton h-9 w-full" />
          <Skeleton count={4} label="Загрузка данных" />
        </div>
      </div>
    );
  }

  if (session.phase === "login") {
    return (
      <LoginScreen
        requiresBootstrap={session.requiresBootstrap}
        error={session.error}
        onRetry={() => void refreshSession()}
        onLogin={loginWithPassword}
      />
    );
  }

  const user = session.user;

  return (
    <div className="h-dvh overflow-hidden text-cf-text">
      <div className="flex h-full w-full">
        <Sidebar
          value={tab}
          onChange={changeTab}
          user={user}
          role={role}
          collapsed={sidebarCollapsed}
          onToggle={() => setSidebarCollapsed((value) => !value)}
        />

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <header
            className="relative z-20 shrink-0 border-b border-cf-border bg-cf-card"
            style={{ paddingTop: "env(safe-area-inset-top, 0px)" }}
          >
            <div className="flex items-center gap-cf-2 px-cf-2 py-cf-2 md:px-cf-3">
              <button
                type="button"
                onClick={() => setMobileNavOpen(true)}
                aria-label="Открыть меню"
                aria-expanded={mobileNavOpen}
                className="cf-icon-btn shrink-0 md:hidden"
              >
                <MenuIcon className="h-5 w-5" />
              </button>

              <div className="min-w-0 flex-1">
                <p className="hidden truncate text-[10px] font-medium uppercase tracking-[0.08em] text-cf-muted-2 md:block">
                  {sectionTitle}
                  {leafTitle && leafTitle !== sectionTitle ? ` / ${leafTitle}` : ""} · {ROLE_LABEL[role]}
                </p>
                <h1 className="truncate text-[15px] font-medium leading-tight text-cf-text">
                  {header.title}
                </h1>
                <p className="hidden truncate text-[11px] text-cf-muted sm:block">{header.subtitle}</p>
              </div>

              <SyncIndicator state={state} />
            </div>

            {(!state.online || Boolean(state.lastError)) && (
              <div
                role="status"
                className="flex items-center gap-cf-2 border-t border-cf-border bg-cf-warn-bg px-cf-2 py-cf-2 text-[11px] text-cf-warn md:px-cf-3"
              >
                <OfflineIcon className="h-4 w-4 shrink-0" />
                <span className="min-w-0 flex-1 leading-snug">
                  {state.lastError || "Нет связи с сервером"}.
                  {state.queue.length + (state.pendingKp ? 1 : 0) > 0
                    ? ` В очереди: ${state.queue.length + (state.pendingKp ? 1 : 0)}.`
                    : " Изменения сохраняются на устройстве."}
                </span>
                <button
                  type="button"
                  onClick={() => void store.retryNow()}
                  disabled={state.busy}
                  className="inline-flex shrink-0 items-center gap-cf-1 rounded-cf border border-cf-border bg-cf-card px-cf-2 py-1 text-[11px] font-medium text-cf-warn disabled:opacity-50"
                  style={{ minHeight: 30 }}
                >
                  <RefreshIcon className={`h-4 w-4 ${state.busy ? "animate-spin" : ""}`} />
                  {state.busy ? "Проверяем…" : "Повторить"}
                </button>
              </div>
            )}

            {(tab === "tasks" || tab === "today") && (
              <div className="px-cf-2 pb-cf-2 md:px-cf-3">
                <SearchField value={query} onChange={setQuery} />
                <div className="flex items-start gap-cf-2">
                  <div className="min-w-0 flex-1">
                    <FilterTabs value={filter} counts={counts} onChange={setFilter} />
                  </div>
                  {all.length > 0 && (
                    <button
                      type="button"
                      onClick={clearTap}
                      aria-label={
                        clearArmed
                          ? "Подтвердить удаление всех задач"
                          : `Удалить все задачи (${all.length})`
                      }
                      title="Удалить все задачи разом. Готовые задачи удаляются сами через сутки."
                      className={`mt-cf-3 shrink-0 whitespace-nowrap rounded-cf border px-cf-2 text-[12px] transition-colors ${
                        clearArmed
                          ? "border-cf-err text-cf-err"
                          : "border-cf-border text-cf-muted hover:text-cf-text"
                      }`}
                      style={{ minHeight: 30 }}
                    >
                      {clearArmed ? "Точно?" : "Очистить"}
                    </button>
                  )}
                </div>
              </div>
            )}
          </header>

          <main
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
            style={{ scrollbarGutter: "stable", paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
          >
            {tab === "users" ? (
              user.role === "admin" ? (
                <UsersScreen
                  current={user}
                  onInviteCode={showInviteCode}
                  onCurrentUpdate={updateSessionUser}
                />
              ) : (
                <p className="cf-empty">Раздел доступен администратору.</p>
              )
            ) : tab === "kp" || tab === "kp-preview" ? (
              <KpScreen
                view={tab === "kp-preview" ? "preview" : "settings"}
                state={state}
                role={role}
                onSettings={(patch) => store.setSettings(patch)}
              />
            ) : tab === "notifications" ? (
              <NotificationsScreen user={user} />
            ) : tab === "profile" || tab === "profile-settings" || tab === "profile-sync" ? (
              <ProfileScreen
                state={state}
                theme={theme}
                role={role}
                user={user}
                compact={user.role !== "admin"}
                focus={
                  tab === "profile-settings"
                    ? "settings"
                    : tab === "profile-sync"
                      ? "sync"
                      : "account"
                }
                onThemeChange={setTheme}
                onSettings={(patch) => store.setSettings(patch)}
                onRoleChange={changeRole}
                onRetry={() => void store.retryNow()}
                onLogout={() => void logout()}
              />
            ) : tab === "schedule" ? (
              <ScheduleScreen user={user} />
            ) : tab === "delivery" ? (
              <DeliveryScreen role={role} onChangeRole={changeRole} />
            ) : (
              <TaskBoard
                tasks={visible}
                loading={!state.ready}
                emptyText={emptyText}
                view={tab === "today" ? "feed" : "lanes"}
                onOpen={(id) => setSheet({ mode: "edit", id })}
                onStatus={(id, status: Status) => {
                  void store.setStatus(id, status);
                }}
              />
            )}
          </main>
        </div>
      </div>

      <MobileDrawer
        open={mobileNavOpen}
        onClose={() => setMobileNavOpen(false)}
        value={tab}
        onChange={changeTab}
        user={user}
        role={role}
        onLogout={() => void logout()}
      />

      {(tab === "tasks" || tab === "today") && (
        <button
          type="button"
          onClick={() => setSheet({ mode: "create" })}
          aria-label="Создать задачу"
          className="cf-fab fixed right-cf-4 z-30 inline-flex h-11 w-11 items-center justify-center rounded-cf text-cf-on-primary"
          style={{ background: "var(--cf-primary)" }}
        >
          <PlusIcon className="h-5 w-5" />
        </button>
      )}

      {sheet && (sheet.mode === "create" || editing) && (
        <TaskSheet
          key={sheet.mode === "edit" ? sheet.id : "create"}
          task={editing}
          defaultAssignee={state.assignee}
          onClose={() => setSheet(null)}
          onCreate={(draft: TaskDraft) => {
            void store.create(draft);
          }}
          onSave={(id: string, patch: Partial<Task>) => {
            void store.update(id, patch);
          }}
          onDelete={(id) => {
            void store.remove(id);
          }}
          onStatus={(id, status) => {
            void store.setStatus(id, status);
          }}
        />
      )}

      <ToastStack items={toasts} onDismiss={dismissToast} />
    </div>
  );
}
