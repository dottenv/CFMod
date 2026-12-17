/**
 * TTL-кэш в памяти service worker.
 *
 * Будильники автоматики ходят в CrmFix независимо друг от друга, поэтому
 * `/odata/orders` мог читаться дважды в одну минуту (watch 2 мин + индекс
 * 5 мин + ручная проверка). Кэш живёт только в воркере: перезапуск MV3 его
 * очищает, устаревшие данные в storage не попадают.
 */
export function createTtlCache({ ttlMs = 60_000, now = () => Date.now(), maxEntries = 32 } = {}) {
  const store = new Map();

  function get(key) {
    const hit = store.get(key);
    if (!hit) return undefined;
    if (hit.expiresAt <= now()) {
      store.delete(key);
      return undefined;
    }
    return hit.value;
  }

  function set(key, value, ttl) {
    const lifetime = Number(ttl) > 0 ? Number(ttl) : ttlMs;
    store.set(key, { value, expiresAt: now() + lifetime });
    while (store.size > maxEntries) {
      const oldest = store.keys().next();
      if (oldest.done) break;
      store.delete(oldest.value);
    }
    return value;
  }

  return {
    get,
    set,
    delete: (key) => store.delete(key),
    clear: () => store.clear(),
    get size() {
      return store.size;
    }
  };
}
