/** Общие ключи и чтение/запись локального кэша для оффлайн-режима. */

export const DIRECTORY_CACHE_KEY = "cfmod.client.directory.v1";

export function loadCache<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export function saveCache(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Хранилище недоступно — данные останутся только в памяти.
  }
}
