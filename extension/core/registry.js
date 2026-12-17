// Реестр модулей ядра CFMod.
//
// Загружает описания из манифеста, проверяет контракт, строит порядок по
// зависимостям и запускает setup() каждого модуля в изолированном контексте.
// Ошибка одного модуля не останавливает остальные: он получает статус failed,
// а зависящие от него модули — skipped.
//
// Никаких chrome.* здесь нет: backend хранилища и логгер приходят снаружи.

import { MODULE_API_VERSION, validateModule } from "./contract.js";
import { createEventBus, createScopedEvents } from "./events.js";
import { silentLogger } from "./logger.js";
import { createStorageLayer } from "./storage.js";

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function errorText(err) {
  return String((err && err.message) || err || "неизвестная ошибка");
}

/**
 * Топологический порядок. Возвращает порядок и причины отказов, ничего не
 * бросает: битый манифест не должен ронять service worker.
 */
function planModules(specs) {
  const valid = new Map();
  const failed = [];

  for (const spec of specs) {
    try {
      const report = validateModule(spec);
      if (!report.ok) throw new Error(report.errors.join("; "));
      if (valid.has(spec.id)) throw new Error(`дубликат id «${spec.id}»`);
      valid.set(spec.id, spec);
    } catch (err) {
      failed.push({ id: (spec && spec.id) || "(без id)", error: errorText(err) });
    }
  }

  const missing = [];
  for (const spec of valid.values()) {
    for (const dep of spec.dependsOn) {
      if (!valid.has(dep) && !failed.some((item) => item.id === dep)) {
        missing.push({ id: spec.id, error: `зависимость «${dep}» не объявлена` });
      }
    }
  }
  for (const item of missing) {
    failed.push(item);
    valid.delete(item.id);
  }

  const order = [];
  const remaining = new Map(valid);
  const done = new Set();

  while (remaining.size) {
    const ready = [...remaining.values()]
      .filter((spec) => spec.dependsOn.every((dep) => !valid.has(dep) || done.has(dep)))
      .sort((a, b) => a.id.localeCompare(b.id));
    if (!ready.length) break;
    for (const spec of ready) {
      done.add(spec.id);
      remaining.delete(spec.id);
      order.push(spec);
    }
  }

  if (remaining.size) {
    const cycle = [...remaining.keys()].sort().join(", ");
    for (const id of remaining.keys()) {
      failed.push({ id, error: `циклическая или недостижимая зависимость: ${cycle}` });
    }
  }

  return { order, failed };
}

function publicModule(entry) {
  return Object.freeze({
    id: entry.spec.id,
    label: entry.spec.label,
    version: entry.spec.version,
    status: entry.status,
    error: entry.error || "",
    dependsOn: entry.spec.dependsOn.slice()
  });
}

/**
 * Создать ядро. storage может быть готовым слоем хранения или backend'ом.
 * start() идемпотентен: повторный вызов возвращает тот же отчёт.
 */
export function createKernel({
  modules = [],
  storage = null,
  events = null,
  logger = silentLogger,
  services = {}
} = {}) {
  const storageLayer = storage && typeof storage.scope === "function"
    ? storage
    : createStorageLayer({ backend: storage || undefined });
  const bus = events || createEventBus();
  const log = logger || silentLogger;
  const injected = new Map(Object.entries(services));
  const entries = new Map();
  const started = [];
  const failed = [];
  let startPromise = null;

  function contextFor(spec) {
    const scope = storageLayer.scope(spec.id, { legacyKeys: spec.legacyKeys });
    return Object.freeze({
      id: spec.id,
      version: spec.version,
      api: MODULE_API_VERSION,
      storage: scope,
      events: createScopedEvents(bus, spec.id),
      logger: typeof log.child === "function" ? log.child(spec.id) : log,
      getService(name) {
        return injected.has(String(name)) ? injected.get(String(name)) : null;
      },
      require(id) {
        const dep = String(id || "");
        if (!spec.dependsOn.includes(dep)) {
          throw new Error(`модуль «${spec.id}» не объявил зависимость «${dep}»`);
        }
        const entry = entries.get(dep);
        if (!entry || entry.status !== "ready") {
          throw new Error(`зависимость «${dep}» недоступна`);
        }
        return entry.api;
      },
      describe() {
        return [...entries.values()].map(publicModule);
      }
    });
  }

  async function start() {
    if (startPromise) return startPromise;
    startPromise = (async () => {
      const plan = planModules(modules);
      for (const item of plan.failed) {
        failed.push(Object.freeze({ id: item.id, error: item.error }));
        log.error(`модуль ${item.id}: ${item.error}`);
      }

      for (const spec of plan.order) {
        const entry = {
          spec,
          status: "pending",
          error: "",
          api: null,
          context: null
        };
        entries.set(spec.id, entry);

        const missingDep = spec.dependsOn.find((dep) => {
          const depEntry = entries.get(dep);
          return !depEntry || depEntry.status !== "ready";
        });
        if (missingDep) {
          entry.status = "skipped";
          entry.error = `зависимость «${missingDep}» не готова`;
          failed.push(Object.freeze({ id: spec.id, error: entry.error }));
          log.warn(`модуль ${spec.id}: ${entry.error}`);
          continue;
        }

        try {
          entry.context = contextFor(spec);
          const result = await spec.setup(entry.context);
          entry.api = isObject(result) ? Object.freeze(result) : result;
          entry.status = "ready";
          started.push(spec.id);
          log.debug(`модуль ${spec.id} готов`);
        } catch (err) {
          entry.status = "failed";
          entry.error = errorText(err);
          failed.push(Object.freeze({ id: spec.id, error: entry.error }));
          log.error(`модуль ${spec.id}: ${entry.error}`);
        }
      }

      return Object.freeze({
        ok: failed.length === 0,
        loaded: Object.freeze(started.slice()),
        failed: Object.freeze(failed.slice()),
        modules: Object.freeze([...entries.values()].map(publicModule))
      });
    })();
    return startPromise;
  }

  function moduleList() {
    return [...entries.values()].map(publicModule);
  }

  return Object.freeze({
    start,
    get(id) {
      const entry = entries.get(String(id || ""));
      return entry && entry.status === "ready" ? entry.api : null;
    },
    getService(name) {
      return injected.has(String(name)) ? injected.get(String(name)) : null;
    },
    has(id) {
      const entry = entries.get(String(id || ""));
      return Boolean(entry && entry.status === "ready");
    },
    modules() {
      return moduleList();
    },
    status() {
      return Object.freeze({
        started: started.slice(),
        failed: failed.slice(),
        modules: moduleList()
      });
    },
    storage: storageLayer,
    events: bus
  });
}
