import type { Role } from "./types";

/** Роль живёт только в этой сессии браузера: закрыл вкладку — выбрал заново. */
const ROLE_KEY = "cfmod.session.role";
const SC_KEY = "cfmod.session.serviceCenter";
const EMPLOYEE_KEY = "cfmod.session.employee";

const ROLES: Role[] = ["planner", "courier", "dispatcher"];

export function readRole(): Role | null {
  try {
    const value = sessionStorage.getItem(ROLE_KEY);
    return ROLES.includes(value as Role) ? (value as Role) : null;
  } catch {
    return null;
  }
}

export function writeRole(role: Role | null): void {
  try {
    if (role) sessionStorage.setItem(ROLE_KEY, role);
    else sessionStorage.removeItem(ROLE_KEY);
  } catch {
    /* приватный режим — роль останется только в памяти */
  }
}

export function readSessionValue(key: "serviceCenter" | "employee"): string {
  try {
    return sessionStorage.getItem(key === "serviceCenter" ? SC_KEY : EMPLOYEE_KEY) || "";
  } catch {
    return "";
  }
}

export function writeSessionValue(key: "serviceCenter" | "employee", value: string): void {
  try {
    const storageKey = key === "serviceCenter" ? SC_KEY : EMPLOYEE_KEY;
    if (value) sessionStorage.setItem(storageKey, value);
    else sessionStorage.removeItem(storageKey);
  } catch {
    /* игнорируем */
  }
}
