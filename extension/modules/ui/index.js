// UI-модуль: единый реестр точек внедрения.
//
// Сам по себе он не рисует DOM (это делают content-скрипты), но задаёт
// стабильные слоты и порядок, чтобы новые экраны не создавали собственные
// плавающие кнопки и не конфликтовали с launcher/panel/toast.

import { defineModule } from "../../core/contract.js";

export const UI_SLOTS = Object.freeze({
  header: "header",
  panel: "panel",
  drawer: "drawer",
  toast: "toast",
  settings: "settings"
});

export const UI_SURFACES = Object.freeze([
  Object.freeze({ id: "launcher", slot: "header", order: 10, file: "shared/ui/launcher.js" }),
  Object.freeze({ id: "todo-stats", slot: "header", order: 20, file: "shared/ui/todo-stats.js" }),
  Object.freeze({ id: "toast", slot: "toast", order: 30, file: "shared/ui/toast.js" }),
  Object.freeze({ id: "panel", slot: "panel", order: 40, file: "content/panel.js" }),
  Object.freeze({ id: "cart-drawer", slot: "drawer", order: 50, file: "content/cart.js" }),
  Object.freeze({ id: "todo-drawer", slot: "drawer", order: 60, file: "content/todo.js" })
]);

const SLOT_VALUES = new Set(Object.values(UI_SLOTS));
const ID_RE = /^[a-z][a-z0-9-]{1,31}$/;

export function validateSurface(surface) {
  if (!surface || typeof surface !== "object") return "точка внедрения должна быть объектом";
  if (typeof surface.id !== "string" || !ID_RE.test(surface.id)) {
    return "id: ожидается [a-z][a-z0-9-]{1,31}";
  }
  if (!SLOT_VALUES.has(surface.slot)) return `slot: один из ${[...SLOT_VALUES].join(", ")}`;
  if (!Number.isFinite(surface.order)) return "order: конечное число";
  if (typeof surface.mount !== "function") return "mount(host, ctx): функция обязательна";
  return "";
}

/**
 * Реестр точек внедрения. Ошибка mount() одного экрана не мешает остальным.
 */
export function createUiRegistry({ logger = null } = {}) {
  const byId = new Map();

  function register(surface) {
    const error = validateSurface(surface);
    if (error) throw new TypeError(`Некорректная точка внедрения: ${error}`);
    if (byId.has(surface.id)) throw new Error(`точка внедрения «${surface.id}» уже зарегистрирована`);
    const entry = Object.freeze({ ...surface });
    byId.set(entry.id, entry);
    return () => byId.delete(entry.id);
  }

  function list(slot = null) {
    return [...byId.values()]
      .filter((surface) => !slot || surface.slot === slot)
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  }

  async function mount(slot, host, ctx = {}) {
    const results = [];
    for (const surface of list(slot)) {
      try {
        const value = await surface.mount(host, ctx);
        results.push(Object.freeze({ id: surface.id, ok: true, value }));
      } catch (err) {
        if (logger && typeof logger.warn === "function") {
          logger.warn(`точка внедрения ${surface.id}: ${String((err && err.message) || err)}`);
        }
        results.push(Object.freeze({
          id: surface.id,
          ok: false,
          error: String((err && err.message) || err)
        }));
      }
    }
    return results;
  }

  return Object.freeze({
    register,
    list,
    mount,
    has: (id) => byId.has(String(id || "")),
    get: (id) => byId.get(String(id || "")) || null,
    get size() {
      return byId.size;
    }
  });
}

export default defineModule({
  id: "ui",
  version: "2.0.1",
  label: "Система внедрения UI",
  dependsOn: ["core"],
  async setup(ctx) {
    const core = ctx.require("core");
    const registry = createUiRegistry({ logger: ctx.logger });
    for (const surface of UI_SURFACES) {
      registry.register({
        ...surface,
        mount() {
          return { surface: surface.id };
        }
      });
    }
    ctx.storage.memory.set("surfaces", registry.list());
    return {
      coreVersion: core.version,
      slots: UI_SLOTS,
      surfaces: registry.list(),
      registry
    };
  }
});
