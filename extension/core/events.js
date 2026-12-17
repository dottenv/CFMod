// Шина событий ядра.
//
// Модуль видит только свой namespace: ctx.events.on("changed") подписывается
// на "<id>:changed", ctx.events.emit("changed") шлёт туда же. Общие события
// идут через shared-канал и явно помечены источником.

export function createEventBus() {
  const listeners = new Map();

  function on(event, handler, { once = false } = {}) {
    if (typeof handler !== "function") throw new TypeError("events.on: нужен обработчик");
    const name = String(event || "");
    if (!name) throw new TypeError("events.on: нужно имя события");
    const entry = { handler, once: Boolean(once) };
    if (!listeners.has(name)) listeners.set(name, new Set());
    listeners.get(name).add(entry);
    return () => {
      const set = listeners.get(name);
      if (!set) return;
      set.delete(entry);
      if (set.size === 0) listeners.delete(name);
    };
  }

  function emit(event, payload) {
    const name = String(event || "");
    const set = listeners.get(name);
    if (!set || set.size === 0) return 0;
    let delivered = 0;
    for (const entry of [...set]) {
      if (entry.once) set.delete(entry);
      try {
        const result = entry.handler(payload);
        if (result && typeof result.catch === "function") result.catch(() => {});
        delivered += 1;
      } catch (_) {
        /* ошибка подписчика изолирована */
      }
    }
    return delivered;
  }

  function count(event) {
    const set = listeners.get(String(event || ""));
    return set ? set.size : 0;
  }

  function clear(event) {
    if (event == null) {
      listeners.clear();
      return;
    }
    listeners.delete(String(event));
  }

  return Object.freeze({ on, once: (name, handler) => on(name, handler, { once: true }), emit, count, clear });
}

export function createScopedEvents(bus, moduleId) {
  const id = String(moduleId);
  const own = (name) => `${id}:${String(name)}`;
  return Object.freeze({
    on: (name, handler) => bus.on(own(name), handler),
    once: (name, handler) => bus.once(own(name), handler),
    emit: (name, payload) => bus.emit(own(name), { source: id, payload }),
    onShared: (name, handler) => bus.on(`shared:${String(name)}`, handler),
    broadcast: (name, payload) => bus.emit(`shared:${String(name)}`, { source: id, payload })
  });
}
