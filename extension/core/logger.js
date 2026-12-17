// Логгер ядра. Каждая строка помечена модулем; ошибки одного модуля не
// превращаются в общий шум и не содержат секретов автоматически.

const LEVELS = Object.freeze({ debug: 10, info: 20, warn: 30, error: 40, silent: 100 });

export function createLogger({ sink = null, level = "info", scope = "cfmod" } = {}) {
  const target = sink || (typeof console !== "undefined" ? console : null);
  const threshold = LEVELS[level] ?? LEVELS.info;

  function child(childScope) {
    return createLogger({ sink: target, level, scope: `${scope}.${childScope}` });
  }

  function write(name, args) {
    if (LEVELS[name] < threshold) return;
    if (!target || typeof target[name] !== "function") return;
    try {
      target[name](`[${scope}]`, ...args);
    } catch (_) {
      /* логгер не должен ломать работу */
    }
  }

  return Object.freeze({
    scope,
    level,
    child,
    debug: (...args) => write("debug", args),
    info: (...args) => write("info", args),
    warn: (...args) => write("warn", args),
    error: (...args) => write("error", args)
  });
}

export const silentLogger = createLogger({ sink: null, level: "silent" });
