# MODULES — ядро и изолированные модули

Контракт модулей, автозагрузка, порядок зависимостей и слой хранения. Введено в 2.0.1. Слои и потоки описаны в [ARCHITECTURE.md](ARCHITECTURE.md), ключи хранения - в [STORAGE.md](STORAGE.md), контракт парсеров - в [PARSER_CONTRACT.md](PARSER_CONTRACT.md).

## 1. Состав

```
core/
  contract.js   контракт модуля и defineModule()
  registry.js   createKernel(): проверка, порядок, setup(), изоляция ошибок
  storage.js    namespace-хранилище, memory, tasks
  events.js     шина событий и scoped-обёртка
  logger.js     уровни и область модуля
modules/
  autoload.js   единственный список модулей автозагрузки
  core/         системное ядро
  crmfix/       системный парсер CrmFix
  ui/           реестр точек внедрения
  suppliers/    реестр парсеров поставщиков
```

`background.js` импортирует `createKernel`, `createLogger` и `AUTOLOAD_MODULES`, запускает `startModules()` в `bootstrap()` и отдаёт отчёт сообщением `MODULES_STATUS`.

## 2. Контракт

Модуль - замороженный объект, созданный через `defineModule()`:

```js
import { MODULE_API_VERSION, defineModule } from "../../core/contract.js";

export default defineModule({
  id: "example",                 // ^[a-z][a-z0-9-]{1,31}$
  version: "2.0.1",             // SemVer
  label: "Пример",
  dependsOn: ["core"],          // только объявленные зависимости
  legacyKeys: { state: "oldKey" }, // необязательно
  async setup(ctx) {
    const core = ctx.require("core");
    await ctx.storage.set("ready", true);
    return { version: core.version };
  }
});
```

`validateModule()` возвращает отчёт и не бросает. `defineModule()` бросает `TypeError`, если описание неверное. Проверяются `id`, `version`, непустой `label`, `api` (только `MODULE_API_VERSION`), `dependsOn` и `setup`.

### 2.1 Контекст `setup(ctx)`

| Поле | Назначение |
|---|---|
| `ctx.id`, `ctx.version`, `ctx.api` | идентификация модуля |
| `ctx.storage` | namespace-хранилище модуля: `get/set/setMany/remove/clear/keys/snapshot/subscribe` |
| `ctx.storage.memory` | эфемерный кэш времени жизни service worker |
| `ctx.storage.tasks` | коллекция задач с ревизией: `list/replace/upsert/remove/clear/revision` |
| `ctx.events` | `on/off/once/emit` с автоматическим префиксом `<id>:` |
| `ctx.logger` | `debug/info/warn/error`, область модуля |
| `ctx.getService(name)` | внедрённый сервис ядра или `null` |
| `ctx.require(id)` | API объявленной зависимости; иначе ошибка |
| `ctx.describe()` | публичный список модулей и статусов |

`setup()` может быть асинхронным. Возвращаемое значение становится API модуля: `ctx.require(id)` у зависимого модуля получает именно его.

## 3. Жизненный цикл

`createKernel({ modules, storage, events, logger, services })` возвращает объект с `start/get/has/modules/status/storage/events`.

1. Каждый spec проверяется контрактом. Ошибка попадает в `failed`, модуль не грузится.
2. Строится топологический порядок. Цикл или ссылка на необъявленную зависимость помечают модуль `failed`.
3. `setup()` вызывается последовательно. Упавший модуль получает `failed`, зависимые - `skipped`.
4. `start()` идемпотентен: повторный вызов возвращает тот же замороженный отчёт.

Отчёт `start()`:

```js
{
  ok: true,                 // failed.length === 0
  loaded: ["core", "crmfix", "suppliers", "ui"],
  failed: [],              // [{id, error}]
  modules: [{id, label, version, status, error, dependsOn}]
}
```

Статусы: `pending`, `ready`, `failed`, `skipped`.

## 4. Слой хранения

Один backend (`chrome.storage.local` или память) и отдельный namespace на модуль:

```
cfmod.<id>.<key>
```

- `ctx.storage.scope` создаётся ядром; модуль не может выбрать чужой `id`.
- Ключ соответствует `^[A-Za-z0-9._-]{1,64}$`; значения - только JSON.
- `get(key, fallback)` не пишет в хранилище, если значения нет.
- `clear()` и `keys()` видят только свой namespace.
- `subscribe()` отдаёт только изменения своего namespace.
- `memory` не попадает в backend и исчезает при перезапуске воркера.

Старые плоские ключи подключаются через `legacyKeys`:

```js
export default defineModule({
  id: "todo",
  legacyKeys: { state: "todoState" },
  // ...
  async setup(ctx) {
    const state = await ctx.storage.get("state", { tasks: [] });
    // первое чтение переносит todoState в cfmod.todo.state
  }
});
```

Плоский ключ не удаляется: миграция безопасна при откате версии.

### 4.1 Задачи

`ctx.storage.tasks` хранит `{version: 1, revision, items}` под ключом `tasks` своего namespace.

| Метод | Поведение |
|---|---|
| `list()` | копия массива задач |
| `upsert(task, {key})` | обновление по `id` (или другому ключу), иначе добавление; `revision + 1` |
| `replace(items)` | полная замена; `revision + 1` |
| `remove(id)` | удаление по `id`; ревизия растёт только при удалении |
| `clear()` | пустой список; `revision + 1` |
| `revision()` | текущая ревизия |

## 5. События

```js
ctx.events.on("ready", handler);   // подписка на "<id>:ready"
ctx.events.emit("ready", data);    // слушатели получают {source, payload}
```

`emit()` не бросает наружу ошибки подписчиков. `off()` и `once()` работают как обычно. Ядро не даёт модулю слушать события соседа без явного имени `<id>:event`.

## 6. Автозагрузка

`modules/autoload.js` - единственное место, где перечислены системные модули:

```js
import core from "./core/index.js";
import crmfix from "./crmfix/index.js";
import ui from "./ui/index.js";
import suppliers from "./suppliers/module.js";

export const AUTOLOAD_MODULES = Object.freeze([core, crmfix, ui, suppliers]);
```

Порядок массива не важен. Чтобы добавить модуль: создать папку `modules/<id>/index.js`, экспортировать `defineModule(...)`, добавить одну строку в `AUTOLOAD_MODULES`. `background.js` и соседние модули менять не нужно.

Парсеры поставщиков регистрируются отдельно через `modules/suppliers/manifest.js`; их контракт описан в [PARSER_CONTRACT.md](PARSER_CONTRACT.md).

## 7. Ограничения MV3

- `background.js` - module service worker: статические `import` разрешены, top-level await запрещён.
- `offscreen.js` - обычный документ; он получает `PARSER_CALL` и не поднимает ядро.
- Content-скрипты - классические скрипты без `import`; их порядок задаёт `manifest.json`. Общий реестр UI для них недоступен, поэтому `modules/ui` описывает слоты и порядок, а монтирование по-прежнему выполняют content-скрипты.
- В ядре нет `chrome.*`: backend хранения передаётся снаружи. Это позволяет тестировать модули в Node без расширения.

## 8. Проверка

```powershell
cd extension
node --test tests/modules-kernel.test.mjs
node --test tests/storage-layer.test.mjs
node --test tests/module-graph.test.mjs
node --test tests/parser-contract.test.mjs
```

`modules-kernel` проверяет контракт, порядок, изоляцию ошибок и автозагрузку. `storage-layer` - namespace, legacy-ключи и задачи. `module-graph` - целостность статических импортов `background.js` и файлов `manifest.json`.
