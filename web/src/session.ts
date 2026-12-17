import { AccountUserSchema } from "./contracts";
import type { AccountUser } from "./types";

/**
 * Последний подтверждённый сервером аккаунт. Нужен только для оффлайн-запуска:
 * если рабочая машина выключена, приложение открывается с локальными данными.
 * После любого ответа сервера (или 401) кэш обновляется либо очищается.
 */
const KEY = "cfmod.client.session.v1";

export function readCachedUser(): AccountUser | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = AccountUserSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function writeCachedUser(user: AccountUser): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(user));
  } catch {
    // Хранилище недоступно — оффлайн-вход будет недоступен, остальное работает.
  }
}

export function clearCachedUser(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // ignore
  }
}
