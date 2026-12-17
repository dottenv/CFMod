import { useEffect, useState } from "react";
import { useModalFocus } from "../hooks/useModalFocus";
import type { AccountUser, Role, Tab } from "../types";
import {
  BellIcon,
  CalendarIcon,
  ChevronIcon,
  CloseIcon,
  HomeIcon,
  KpIcon,
  ListIcon,
  LogoIcon,
  LogoutIcon,
  RefreshIcon,
  ScheduleIcon,
  SettingsIcon,
  TruckIcon,
  UserIcon,
  UsersIcon
} from "./Icons";

export type SectionId = "home" | "kp" | "people" | "notifications" | "profile";

export interface NavLeaf {
  id: Tab;
  label: string;
  Icon: typeof CalendarIcon;
  /** Пункт виден только администратору. */
  adminOnly?: boolean;
  /** Пункт виден только в режиме курьера или диспетчера. */
  deliveryOnly?: boolean;
  /** Пункт виден только в режиме планера или диспетчера. */
  kpOnly?: boolean;
}

export interface NavSection {
  id: SectionId;
  label: string;
  Icon: typeof CalendarIcon;
  adminOnly?: boolean;
  kpOnly?: boolean;
  children: NavLeaf[];
}

/**
 * Единое дерево навигации: разделы и вложенные пункты для бокового меню.
 */
export const NAV_SECTIONS: NavSection[] = [
  {
    id: "home",
    label: "Главная",
    Icon: HomeIcon,
    children: [
      { id: "today", label: "Сегодня", Icon: CalendarIcon },
      { id: "tasks", label: "Задачи", Icon: ListIcon },
      { id: "schedule", label: "График", Icon: ScheduleIcon },
      { id: "delivery", label: "Доставка", Icon: TruckIcon, deliveryOnly: true }
    ]
  },
  {
    id: "kp",
    label: "КП",
    Icon: KpIcon,
    kpOnly: true,
    adminOnly: true,
    children: [
      { id: "kp", label: "Настройки", Icon: SettingsIcon, adminOnly: true },
      { id: "kp-preview", label: "Превью", Icon: ListIcon, adminOnly: true }
    ]
  },
  {
    id: "people",
    label: "Люди",
    Icon: UsersIcon,
    adminOnly: true,
    children: [{ id: "users", label: "Сотрудники", Icon: UsersIcon }]
  },
  {
    id: "notifications",
    label: "Уведомления",
    Icon: BellIcon,
    children: [{ id: "notifications", label: "Все", Icon: BellIcon }]
  },
  {
    id: "profile",
    label: "Профиль",
    Icon: UserIcon,
    children: [
      { id: "profile", label: "Личные данные", Icon: UserIcon },
      { id: "profile-settings", label: "Настройки", Icon: SettingsIcon, adminOnly: true },
      { id: "profile-sync", label: "Синхронизация", Icon: RefreshIcon, adminOnly: true }
    ]
  }
];

/** Роли рабочего места: влияют на состав разделов «Доставка» и «КП». */
export const DELIVERY_ROLES = ["courier", "dispatcher"] as const;

export const ROLE_LABEL: Record<Role, string> = {
  planner: "Планер",
  courier: "Курьер",
  dispatcher: "Диспетчер"
};

function canUseKp(role: Role): boolean {
  return role === "planner" || role === "dispatcher";
}

function canUseDelivery(role: Role): boolean {
  return DELIVERY_ROLES.includes(role as (typeof DELIVERY_ROLES)[number]);
}

export function visibleChildren(section: NavSection, user: AccountUser, role: Role): NavLeaf[] {
  return section.children.filter((child) => {
    if (child.adminOnly && user.role !== "admin") return false;
    if (child.deliveryOnly && !canUseDelivery(role)) return false;
    if (child.kpOnly && (user.role !== "admin" || !canUseKp(role))) return false;
    return true;
  });
}

export function visibleSections(user: AccountUser, role: Role): NavSection[] {
  return NAV_SECTIONS.filter((section) => {
    if (section.adminOnly && user.role !== "admin") return false;
    if (section.kpOnly && (user.role !== "admin" || !canUseKp(role))) return false;
    return visibleChildren(section, user, role).length > 0;
  });
}

/** Раздел меню, к которому относится вкладка. */
export function sectionForTab(tab: Tab): NavSection | undefined {
  return NAV_SECTIONS.find((section) => section.children.some((child) => child.id === tab));
}

/** Подпись вложенного пункта для хлебных крошек. */
export function leafLabelForTab(tab: Tab): string {
  for (const section of NAV_SECTIONS) {
    const leaf = section.children.find((child) => child.id === tab);
    if (leaf) return leaf.label;
  }
  return "";
}

export function defaultTabForSection(section: NavSection): Tab {
  return section.children[0].id;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

function roleLabel(user: AccountUser): string {
  return user.role === "admin" ? "Администратор" : "Сотрудник";
}

interface NavMenuProps {
  value: Tab;
  onChange: (tab: Tab) => void;
  user: AccountUser;
  role: Role;
  collapsed?: boolean;
}

/** Полное дерево разделов: общее для сайдбара на компьютере и окна меню на телефоне. */
function NavMenu({ value, onChange, user, role, collapsed = false }: NavMenuProps) {
  const sections = visibleSections(user, role);
  const activeSection = sectionForTab(value)?.id;
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(NAV_SECTIONS.map((section) => [section.id, true]))
  );

  return (
    <nav className="min-h-0 flex-1 overflow-y-auto px-cf-1 py-cf-2">
      {sections.map((section) => {
        const isActiveSection = activeSection === section.id;
        const isOpen = expanded[section.id] !== false;
        const Icon = section.Icon;
        const children = visibleChildren(section, user, role);
        return (
          <div key={section.id} className="mb-cf-1">
            <button
              type="button"
              onClick={() => {
                if (collapsed) {
                  onChange(defaultTabForSection(section));
                  return;
                }
                setExpanded((previous) => ({ ...previous, [section.id]: !isOpen }));
                if (!isActiveSection) onChange(defaultTabForSection(section));
              }}
              aria-expanded={collapsed ? undefined : isOpen}
              title={collapsed ? section.label : undefined}
              className={`flex w-full items-center gap-cf-2 rounded-cf px-cf-2 py-cf-2 text-[12px] transition-colors ${
                isActiveSection
                  ? "bg-cf-primary-soft text-cf-primary"
                  : "text-cf-muted hover:bg-cf-soft hover:text-cf-text"
              } ${collapsed ? "justify-center" : ""}`}
              style={{ minHeight: 34 }}
            >
              <Icon className="h-[18px] w-[18px] shrink-0" />
              {!collapsed && (
                <>
                  <span className="min-w-0 flex-1 truncate text-left font-medium">{section.label}</span>
                  {children.length > 1 && (
                    <ChevronIcon
                      className={`h-3.5 w-3.5 shrink-0 transition-transform ${isOpen ? "rotate-90" : ""}`}
                    />
                  )}
                </>
              )}
            </button>

            {!collapsed && isOpen && children.length > 0 && (
              <div className="mt-0.5 space-y-0.5 pl-cf-4">
                {children.map((child) => {
                  const active = value === child.id;
                  const ChildIcon = child.Icon;
                  return (
                    <button
                      key={child.id}
                      type="button"
                      onClick={() => onChange(child.id)}
                      aria-current={active ? "page" : undefined}
                      className={`flex w-full items-center gap-cf-2 rounded-cf px-cf-2 py-1.5 text-[12px] transition-colors ${
                        active
                          ? "bg-cf-card text-cf-primary"
                          : "text-cf-muted hover:bg-cf-soft hover:text-cf-text"
                      }`}
                      style={{ minHeight: 30 }}
                    >
                      <ChildIcon className="h-4 w-4 shrink-0" />
                      <span className="truncate">{child.label}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </nav>
  );
}

function UserCard({ user, collapsed = false }: { user: AccountUser; collapsed?: boolean }) {
  return (
    <div
      className={`flex items-center gap-cf-2 ${collapsed ? "justify-center" : ""}`}
      title={collapsed ? `${user.name} · ${roleLabel(user)}` : undefined}
    >
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-cf border border-cf-border bg-cf-card text-[12px] font-medium text-cf-muted">
        {initials(user.name)}
      </span>
      {!collapsed && (
        <div className="min-w-0">
          <p className="truncate text-[12px] font-medium text-cf-text">{user.name}</p>
          <p className="truncate text-[10px] text-cf-muted">{roleLabel(user)}</p>
        </div>
      )}
    </div>
  );
}

interface SidebarProps {
  value: Tab;
  onChange: (tab: Tab) => void;
  user: AccountUser;
  role: Role;
  collapsed: boolean;
  onToggle: () => void;
}

/**
 * Боковая навигация на вебе и планшете.
 * В свёрнутом режиме остаются только иконки с подсказками.
 */
export function Sidebar({ value, onChange, user, role, collapsed, onToggle }: SidebarProps) {
  return (
    <aside
      aria-label="Боковая навигация"
      className={`hidden shrink-0 flex-col border-r border-cf-border bg-cf-sidebar-bg transition-[width] duration-150 md:flex ${
        collapsed ? "w-[56px]" : "w-[240px]"
      }`}
    >
      <div className="flex h-12 shrink-0 items-center gap-cf-2 border-b border-cf-border-soft px-cf-2">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-cf border border-cf-border bg-cf-card text-cf-primary">
          <LogoIcon className="h-4 w-4" />
        </span>
        {!collapsed && <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-cf-text">CFMod</span>}
        <button
          type="button"
          onClick={onToggle}
          aria-label={collapsed ? "Развернуть меню" : "Свернуть меню"}
          title={collapsed ? "Развернуть меню" : "Свернуть меню"}
          className="cf-icon-btn shrink-0"
        >
          <ChevronIcon className={`h-4 w-4 transition-transform ${collapsed ? "" : "rotate-180"}`} />
        </button>
      </div>

      <NavMenu value={value} onChange={onChange} user={user} role={role} collapsed={collapsed} />

      <div className="shrink-0 border-t border-cf-border-soft p-cf-2">
        <UserCard user={user} collapsed={collapsed} />
      </div>
    </aside>
  );
}

interface MobileDrawerProps {
  open: boolean;
  onClose: () => void;
  value: Tab;
  onChange: (tab: Tab) => void;
  user: AccountUser;
  role: Role;
  onLogout?: () => void;
}

function MobileDrawerPanel({ onClose, value, onChange, user, role, onLogout }: Omit<MobileDrawerProps, "open">) {
  const panelRef = useModalFocus<HTMLDivElement>(onClose);

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  return (
    <div className="fixed inset-0 z-50 md:hidden" role="dialog" aria-modal="true" aria-label="Меню">
      <div
        className="cf-animate-fade absolute inset-0 bg-black/40"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        ref={panelRef}
        tabIndex={-1}
        className="cf-animate-drawer absolute inset-y-0 left-0 flex w-[min(86vw,320px)] flex-col border-r border-cf-border bg-cf-sidebar-bg shadow-xl outline-none"
        style={{
          paddingTop: "env(safe-area-inset-top, 0px)",
          paddingBottom: "env(safe-area-inset-bottom, 0px)"
        }}
      >
        <div className="flex h-12 shrink-0 items-center gap-cf-2 border-b border-cf-border-soft px-cf-3">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-cf border border-cf-border bg-cf-card text-cf-primary">
            <LogoIcon className="h-4 w-4" />
          </span>
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-cf-text">CFMod</span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть меню"
            className="cf-icon-btn shrink-0"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>

        <NavMenu value={value} onChange={onChange} user={user} role={role} />

        <div className="flex shrink-0 items-center gap-cf-2 border-t border-cf-border-soft p-cf-3">
          <div className="min-w-0 flex-1">
            <UserCard user={user} />
          </div>
          {onLogout && (
            <button
              type="button"
              onClick={onLogout}
              aria-label="Выйти"
              title="Выйти"
              className="cf-icon-btn shrink-0 text-cf-muted hover:text-cf-err"
            >
              <LogoutIcon className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Скрытое выдвижное меню на телефоне: полноценное дерево разделов как в сайдбаре. */
export function MobileDrawer({ open, ...props }: MobileDrawerProps) {
  if (!open) return null;
  return <MobileDrawerPanel {...props} />;
}
