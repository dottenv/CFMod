// Ядро модулей: автозагрузка, порядок зависимостей и изоляция ошибок.
// Запуск: node --test tests/modules-kernel.test.mjs

import test from "node:test";
import assert from "node:assert/strict";

import { MODULE_API_VERSION, defineModule, validateModule } from "../core/contract.js";
import { createKernel } from "../core/registry.js";
import { createEventBus } from "../core/events.js";
import { createMemoryBackend } from "../core/storage.js";
import { AUTOLOAD_MODULES } from "../modules/autoload.js";

const mod = (id, extra = {}) =>
  defineModule({
    id,
    version: "2.0.1",
    label: id,
    api: MODULE_API_VERSION,
    ...extra
  });

test("контракт модуля: id, версия, setup и зависимости обязательны", () => {
  assert.deepEqual(validateModule(null).ok, false);
  assert.deepEqual(validateModule({ id: "Bad", version: "1", label: "", setup: 1 }).errors, [
    "id: ожидается [a-z][a-z0-9-]{1,31}",
    "version: ожидается SemVer, например 2.0.0",
    "label: непустая строка обязательна",
    "setup(ctx): функция обязательна"
  ]);
  assert.throws(() => defineModule({ id: "x", version: "2.0.1", label: "x", setup() {} }), /Некорректный модуль/);
});

test("ядро грузит зависимости раньше зависимых и идемпотентно", async () => {
  const rows = [];
  const kernel = createKernel({
    modules: [
      mod("child", { label: "child", dependsOn: ["root"], async setup(ctx) { rows.push("child"); return { root: ctx.require("root") }; } }),
      mod("root", { label: "root", async setup() { rows.push("root"); return { ok: true }; } })
    ]
  });

  const first = await kernel.start();
  const second = await kernel.start();
  assert.equal(first, second);
  assert.deepEqual(rows, ["root", "child"]);
  assert.deepEqual(first.loaded, ["root", "child"]);
  assert.equal(first.ok, true);
  assert.equal(kernel.get("child").root.ok, true);
  assert.equal(kernel.has("root"), true);
  assert.deepEqual(kernel.modules().map((m) => m.status), ["ready", "ready"]);
});

test("ошибка модуля изолирована, зависимый модуль пропускается", async () => {
  const logs = [];
  const kernel = createKernel({
    modules: [
      mod("root", { label: "root", async setup() { throw new Error("boom"); } }),
      mod("child", { label: "child", dependsOn: ["root"], async setup() { return {}; } }),
      mod("free", { label: "free", async setup() { return { ok: true }; } })
    ],
    logger: { error: (...args) => logs.push(args), warn: (...args) => logs.push(args), debug() {} }
  });

  const report = await kernel.start();
  assert.equal(report.ok, false);
  assert.deepEqual(report.loaded, ["free"]);
  assert.deepEqual(report.failed.map((f) => f.id), ["root", "child"]);
  assert.match(report.failed[0].error, /boom/);
  assert.match(report.failed[1].error, /root/);
  assert.equal(kernel.get("root"), null);
  assert.equal(kernel.has("free"), true);
  assert.ok(logs.length >= 2);
});

test("дубликат id и циклическая зависимость не вешают ядро", async () => {
  const kernel = createKernel({
    modules: [
      mod("same", { label: "same", async setup() { return {}; } }),
      mod("same", { label: "same", async setup() { return {}; } }),
      mod("alpha", { label: "alpha", dependsOn: ["beta"], async setup() { return {}; } }),
      mod("beta", { label: "beta", dependsOn: ["alpha"], async setup() { return {}; } })
    ]
  });
  const report = await kernel.start();
  assert.equal(report.ok, false);
  assert.ok(report.failed.some((f) => /дубликат/.test(f.error)));
  assert.ok(report.failed.some((f) => /циклическая/.test(f.error)));
  assert.deepEqual(report.loaded, ["same"]);
});

test("контекст модуля даёт только собственный namespace и объявленные зависимости", async () => {
  let captured = null;
  const kernel = createKernel({
    modules: [
      mod("root", {
        label: "root",
        async setup(ctx) {
          await ctx.storage.set("settings", { theme: "dark" });
          return { value: 42 };
        }
      }),
      mod("child", {
        label: "child",
        dependsOn: ["root"],
        async setup(ctx) {
          captured = ctx;
          return {};
        }
      })
    ]
  });
  await kernel.start();

  assert.equal(captured.require("root").value, 42);
  assert.throws(() => captured.require("missing"), /не объявил зависимость/);
  assert.equal(captured.storage.moduleId, "root".replace("root", "child"));
  assert.deepEqual(await captured.storage.keys(), []);
});

test("события модуля не смешиваются с событиями соседа", async () => {
  const bus = createEventBus();
  const seen = [];
  const kernel = createKernel({
    events: bus,
    modules: [
      mod("one", {
        label: "one",
        async setup(ctx) {
          ctx.events.on("ping", (payload) => seen.push(["one", payload]));
          return {};
        }
      }),
      mod("two", {
        label: "two",
        async setup(ctx) {
          ctx.events.on("ping", (payload) => seen.push(["two", payload]));
          ctx.events.emit("ping", 1);
          return {};
        }
      })
    ]
  });
  await kernel.start();
  kernel.get("one");
  bus.emit("one:ping", { source: "manual", payload: 2 });
  assert.deepEqual(seen, [["two", { source: "two", payload: 1 }], ["one", { source: "manual", payload: 2 }]]);
});

test("манифест автозагрузки поднимает ядро, CrmFix, UI и поставщиков", async () => {
  const kernel = createKernel({
    modules: AUTOLOAD_MODULES,
    storage: createMemoryBackend()
  });
  const report = await kernel.start();
  assert.equal(report.ok, true, JSON.stringify(report.failed));
  assert.deepEqual(report.loaded.slice().sort(), ["core", "crmfix", "suppliers", "ui"]);
  assert.deepEqual(kernel.get("suppliers").keys, ["moba", "liberti", "partsdirect", "mlservice", "remag"]);
  assert.equal(kernel.get("crmfix").parser.role, "system");
  assert.equal(kernel.get("ui").surfaces.length, 6);
});
