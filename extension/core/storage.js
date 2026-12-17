// Слой хранения для модулей.
//
// Один backend (chrome.storage.local или память) и отдельный namespace у
// каждого модуля: модуль физически не может прочитать или перезаписать ключи
// соседа. Поверх состояния доступны:
//   - storage.*  — долговременное JSON-состояние;
//   - memory.*   — эфемерный кэш времени жизни воркера;
//   - tasks.*    — коллекция задач с ревизией.
//
// Старые плоские ключи (settings, todoState) подключаются через legacyKeys:
// первое чтение достаёт значение, следующая запись кладёт его уже в namespace.

const KEY_RE = /^[A-Za-z0-9._-]{1,64}$/;
const MODULE_ID_RE = /^[a-z][a-z0-9-]{1,31}$/;
const TASKS_KEY = "tasks";
const TASKS_VERSION = 1;

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function clone(value) {
  if (value == null) return value;
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(value);
    } catch (_) {
      /* fall through to JSON */
    }
  }
  return JSON.parse(JSON.stringify(value));
}

function assertJsonValue(value, path = "value", seen = new Set()) {
  if (value === null) return;
  const type = typeof value;
  if (type === "string" || type === "boolean") return;
  if (type === "number") {
    if (!Number.isFinite(value)) throw new TypeError(`${path}: число должно быть конечным`);
    return;
  }
  if (type === "undefined" || type === "function" || type === "symbol" || type === "bigint") {
    throw new TypeError(`${path}: недопустимый тип ${type}`);
  }
  if (seen.has(value)) throw new TypeError(`${path}: циклическая ссылка`);
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertJsonValue(item, `${path}[${index}]`, seen));
  } else if (isPlainObject(value)) {
    for (const [key, item] of Object.entries(value)) assertJsonValue(item, `${path}.${key}`, seen);
  } else {
    throw new TypeError(`${path}: ожидается JSON-значение`);
  }
  seen.delete(value);
}

function assertKey(key) {
  const value = String(key || "");
  if (!KEY_RE.test(value)) throw new TypeError(`Недопустимый ключ хранилища: ${value || "(пусто)"}`);
  return value;
}

function newTaskId(moduleId) {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${moduleId}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Backend в памяти: тесты, dev-сборка и среда без chrome.storage. */
export function createMemoryBackend(initial = {}) {
  const data = new Map(Object.entries(clone(initial) || {}));
  const listeners = new Set();

  function emit(changes) {
    if (!changes || Object.keys(changes).length === 0) return;
    for (const listener of listeners) {
      try {
        listener(clone(changes), "memory");
      } catch (_) {
        /* подписчик не должен ломать запись */
      }
    }
  }

  return {
    async get(keys) {
      if (keys == null) return clone(Object.fromEntries(data));
      const list = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const key of list) {
        if (data.has(key)) out[key] = clone(data.get(key));
      }
      return out;
    },
    async set(patch) {
      const changes = {};
      for (const [key, value] of Object.entries(patch || {})) {
        assertJsonValue(value, key);
        const oldValue = data.has(key) ? clone(data.get(key)) : undefined;
        data.set(key, clone(value));
        changes[key] = { oldValue, newValue: clone(value) };
      }
      emit(changes);
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      const changes = {};
      for (const key of list) {
        if (!data.has(key)) continue;
        changes[key] = { oldValue: clone(data.get(key)) };
        data.delete(key);
      }
      emit(changes);
    },
    subscribe(listener) {
      if (typeof listener !== "function") return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dump() {
      return clone(Object.fromEntries(data));
    }
  };
}

/** Backend поверх chrome.storage.local. */
export function createChromeBackend(area) {
  const store = area || (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local);
  if (!store || typeof store.get !== "function") {
    throw new Error("chrome.storage.local недоступен");
  }
  return {
    async get(keys) {
      const out = await store.get(keys == null ? null : keys);
      return clone(out || {});
    },
    async set(patch) {
      await store.set(clone(patch || {}));
    },
    async remove(keys) {
      await store.remove(keys);
    },
    subscribe(listener) {
      if (typeof listener !== "function") return () => {};
      const onChanged = typeof chrome !== "undefined" && chrome.storage && chrome.storage.onChanged;
      if (!onChanged || typeof onChanged.addListener !== "function") return () => {};
      const handler = (changes, areaName) => {
        if (areaName && areaName !== "local") return;
        try {
          listener(changes, areaName);
        } catch (_) {
          /* подписчик не должен ломать запись */
        }
      };
      onChanged.addListener(handler);
      return () => {
        try {
          onChanged.removeListener(handler);
        } catch (_) {
          /* контекст расширения мог обновиться */
        }
      };
    }
  };
}

/** Выбрать backend: chrome.storage.local, иначе память. */
export function resolveStorageBackend(candidate = null) {
  if (candidate) return candidate;
  if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
    return createChromeBackend(chrome.storage.local);
  }
  return createMemoryBackend();
}

function createTasksApi(storage) {
  let cached = null;

  async function read() {
    if (cached) return cached;
    const stored = await storage.get(TASKS_KEY, null);
    const items = stored && Array.isArray(stored.items) ? stored.items : [];
    cached = {
      version: TASKS_VERSION,
      revision: Math.max(0, Number(stored && stored.revision) || 0),
      items: clone(items)
    };
    return cached;
  }

  async function write(items, revision) {
    const state = { version: TASKS_VERSION, revision, items: clone(items) };
    assertJsonValue(state, TASKS_KEY);
    await storage.set(TASKS_KEY, state);
    cached = clone(state);
    return clone(state);
  }

  return Object.freeze({
    async list() {
      return clone((await read()).items);
    },
    async replace(items) {
      if (!Array.isArray(items)) throw new TypeError("tasks.replace: ожидается массив");
      const current = await read();
      return write(items, current.revision + 1);
    },
    async upsert(task, { key = "id" } = {}) {
      if (!isPlainObject(task)) throw new TypeError("tasks.upsert: ожидается объект");
      const current = await read();
      const items = clone(current.items);
      const identity = task[key] != null ? String(task[key]) : "";
      const id = identity || newTaskId("module");
      const next = { ...clone(task), [key]: id };
      const index = items.findIndex((item) => item && String(item[key]) === id);
      if (index >= 0) items[index] = next;
      else items.push(next);
      const state = await write(items, current.revision + 1);
      return { task: clone(next), revision: state.revision };
    },
    async remove(id) {
      const current = await read();
      const target = String(id || "");
      const items = current.items.filter((item) => !item || String(item.id) !== target);
      if (items.length === current.items.length) {
        return { removed: false, revision: current.revision };
      }
      const state = await write(items, current.revision + 1);
      return { removed: true, revision: state.revision };
    },
    async clear() {
      const current = await read();
      const state = await write([], current.revision + 1);
      return { revision: state.revision };
    },
    async revision() {
      return (await read()).revision;
    }
  });
}

/**
 * Создать слой хранения. scope(moduleId) возвращает изолированный API модуля.
 */
export function createStorageLayer({ backend, prefix = "cfmod" } = {}) {
  const activeBackend = backend || resolveStorageBackend();
  const root = String(prefix || "cfmod").replace(/\.+$/, "");
  const scopes = new Map();

  function scope(moduleId, { legacyKeys = {} } = {}) {
    const id = String(moduleId || "");
    if (!MODULE_ID_RE.test(id)) throw new TypeError(`Недопустимый id модуля: ${id || "(пусто)"}`);
    const cacheKey = `${id}:${Object.keys(legacyKeys).sort().join(",")}`;
    if (scopes.has(cacheKey)) return scopes.get(cacheKey);

    const namespace = `${root}.${id}`;
    const prefixWithDot = `${namespace}.`;
    const memory = new Map();
    const subscriptions = new Set();

    const fullKey = (key) => `${namespace}.${assertKey(key)}`;

    async function readLegacy(logicalKey) {
      const legacy = legacyKeys[logicalKey];
      if (!legacy) return { found: false };
      const out = await activeBackend.get([legacy]);
      if (!out || !Object.prototype.hasOwnProperty.call(out, legacy)) return { found: false };
      return { found: true, value: out[legacy] };
    }

    const api = {
      moduleId: id,
      namespace,

      async get(key, fallback) {
        const stored = await activeBackend.get([fullKey(key)]);
        if (stored && Object.prototype.hasOwnProperty.call(stored, fullKey(key))) {
          return clone(stored[fullKey(key)]);
        }
        const legacy = await readLegacy(key);
        if (legacy.found) {
          await api.set(key, legacy.value);
          return clone(legacy.value);
        }
        return clone(fallback);
      },

      async getMany(defaults = {}) {
        const out = {};
        for (const [key, fallback] of Object.entries(defaults || {})) {
          out[key] = await api.get(key, fallback);
        }
        return out;
      },

      async set(key, value) {
        assertJsonValue(value, key);
        await activeBackend.set({ [fullKey(key)]: clone(value) });
        return clone(value);
      },

      async setMany(patch = {}) {
        const full = {};
        for (const [key, value] of Object.entries(patch)) {
          assertJsonValue(value, key);
          full[fullKey(key)] = clone(value);
        }
        await activeBackend.set(full);
        return clone(patch);
      },

      async remove(key) {
        await activeBackend.remove(fullKey(key));
      },

      async clear() {
        const all = await activeBackend.get(null);
        const keys = Object.keys(all || {}).filter((key) => key === namespace || key.startsWith(prefixWithDot));
        if (keys.length) await activeBackend.remove(keys);
      },

      async keys() {
        const all = await activeBackend.get(null);
        return Object.keys(all || {})
          .filter((key) => key.startsWith(prefixWithDot))
          .map((key) => key.slice(prefixWithDot.length));
      },

      async snapshot() {
        const all = await activeBackend.get(null);
        const out = {};
        for (const [key, value] of Object.entries(all || {})) {
          if (!key.startsWith(prefixWithDot)) continue;
          out[key.slice(prefixWithDot.length)] = clone(value);
        }
        return out;
      },

      subscribe(listener) {
        if (typeof listener !== "function") return () => {};
        const handler = (changes) => {
          const scoped = {};
          for (const [key, change] of Object.entries(changes || {})) {
            if (!key.startsWith(prefixWithDot)) continue;
            scoped[key.slice(prefixWithDot.length)] = clone(change);
          }
          if (Object.keys(scoped).length === 0) return;
          try {
            listener(scoped);
          } catch (_) {
            /* подписчик не должен прерывать доставку остальным */
          }
        };
        subscriptions.add(handler);
        const off = activeBackend.subscribe(handler);
        return () => {
          subscriptions.delete(handler);
          if (typeof off === "function") off();
        };
      },

      memory: Object.freeze({
        get(key) {
          return memory.has(String(key)) ? clone(memory.get(String(key))) : undefined;
        },
        set(key, value) {
          memory.set(String(key), clone(value));
          return value;
        },
        has(key) {
          return memory.has(String(key));
        },
        delete(key) {
          return memory.delete(String(key));
        },
        clear() {
          memory.clear();
        },
        get size() {
          return memory.size;
        }
      })
    };

    api.tasks = createTasksApi(api);
    const frozen = Object.freeze(api);
    scopes.set(cacheKey, frozen);
    return frozen;
  }

  return Object.freeze({
    backend: activeBackend,
    prefix: root,
    scope,
    async namespaces() {
      const all = await activeBackend.get(null);
      const names = new Set();
      for (const key of Object.keys(all || {})) {
        if (!key.startsWith(`${root}.`)) continue;
        const rest = key.slice(root.length + 1);
        const dot = rest.indexOf(".");
        if (dot > 0) names.add(rest.slice(0, dot));
      }
      return [...names];
    }
  });
}

export { assertJsonValue, clone as cloneValue };
