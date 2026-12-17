# STORAGE — локальное хранилище

Все ключи `chrome.storage.local`, их форма, владелец и класс конфиденциальности. Запись в хранилище выполняет background; content-скрипты читают состояние через сообщения из [MESSAGE_PROTOCOL.md](MESSAGE_PROTOCOL.md).

> Старые документы `PLUGIN.md` и `PARSERS.md` удалены. Настоящий комплект полностью заменяет их.

## 1. Классы конфиденциальности

| Класс | Что означает | Можно ли отправить в бэкенд |
|---|---|---|
| `CONFIG` | настройки расширения | нет, кроме обезличенных счётчиков |
| `SECRET_LOCAL` | токены и учётные данные | **никогда** |
| `LOCAL_DATA` | данные заказов/перемещений, используемые локально | **никогда** |
| `METADATA` | служебные метки, идентификаторы уведомлений | только разрешённые поля; внутренний регламент не публикуется, публичные правила — в [MESSAGE_PROTOCOL.md](MESSAGE_PROTOCOL.md) |
| `TELEMETRY` | идентификатор установки и флаги отправки | да, в разрешённом виде |
| `RESERVED` | зарезервировано под будущий модуль (сейчас активных ключей нет) | нет |

## 2. Основные ключи

| Ключ | Форма | Кто пишет | Класс | Назначение |
|---|---|---|---|---|
| `settings` | `{daysBack:14, windowBeforeDays:1, windowAfterDays:21, autoCheck:true, autoCheckMinutes:10, useSumMatch:true, supplierKeepAlive:true, supplierKeepAliveMinutes:10, supplierLinks:null\|[...], partMappings:{...}}` | background, `SAVE_SETTINGS` (из модалки настроек CFMod: плавающая шестерёнка) | `CONFIG` | настройки сверки, удержания вкладок, список поставщиков и правила номенклатуры (§2.2) |
| `crmfixAuth` | `{token, serviceCenterId, at}` | `content/crmfix.js` каждые 60 с | `SECRET_LOCAL` | токен для фоновой работы без открытой вкладки; в бэкенд не уходит |
| `transferHistoryMap` | `{[orderId]: [{id,toId,toName,at,note,serviceCenterId}]}` | background (`ADD_TRANSFER`, загрузка комментариев) | `LOCAL_DATA` | история перемещений; дедупликация по `id` |
| `cartRevision` | timestamp, ms | background после `CART_ADD/REMOVE/QTY`, `SET_WAREHOUSE`, `ORDER_PLACE` | `METADATA` | сигнал «Запчастям» обновить корзину через `chrome.storage.onChanged` |
| `install_id` | UUID, **ровно 36 символов** | `shared/backend-client.js`, `ensureInstallId()` | `TELEMETRY` | стабильный идентификатор установки; не путать с токеном CrmFix |
| `backendInstallReported` | boolean | `shared/backend-client.js` | `TELEMETRY` | событие `install` отправлено один раз |
| `shownBroadcastIds` | `{[id]: true}` | background, проверка рассылок | `METADATA` | рассылка уже показана уведомлением |
| `broadcastUrls` | `{[id]: url}` | background, проверка рассылок | `METADATA` | ссылка, открываемая по клику на уведомление |
| `serviceCenters` | `[{number,address}]`, до 50 записей | background, `SERVICE_CENTERS_CAPTURED` | `METADATA` | последний снимок СЦ из шапки заказов; событие уходит только при изменении |
| `outsourcerMap` | `{[orderId]: {…}}` | background, `SET_OUTSOURCER` / `CLEAR_OUTSOURCER` | `LOCAL_DATA` | соответствие заказов аутсорсерам |
| `todoState` | см. §4 | background, сообщения `TODO_*` | `LOCAL_DATA` | локальный планер: задачи, доска и настройки вида |
| `cfRemoteSettings` | см. §4.1 | background, сообщения `TODO_REMOTE_*` | `CONFIG` (адрес канала, **не** stats-бэкенд) | состояние отдельного remote-канала: включён ли он, URL, серверная ревизия и последняя ошибка |
| `cfRemoteOutbox` | см. §4.3 | background, `flushRemotePush()` | `LOCAL_DATA` (только Task контракта §3.2) | постоянная очередь push: изменения, счётчик попыток и время следующей попытки |
| `cfRemoteAdverts` | см. §4.4 | `content/adverts.js`, advert-ветка | `METADATA` | отдельный state-space server-рекламок по их server id |
| `cfUpdateStatus` | см. §4.5 | background, сообщения `UPDATE_*` | `METADATA` | статус безопасного обновления: версия, SHA-256, флаг подтверждения |
| `cfTodoAutoScanAt` | timestamp, ms, см. §4.2 | планер (локальный гейт автосканов) | `METADATA` | одна суточная метка на все автосканы Todo; ручные кнопки её обходят |

### 2.1 `settings.supplierLinks`

Массив записей по одному источнику:

```js
{
  id: "b530390c-…",                    // Id поставщика из CRM или ""
  name: "Моба",                         // название из CRM
  parser: "moba",                       // moba | liberti | partsdirect | mlservice
  origin: "https://novosibirsk.moba.ru",
  enabled: true,
  fulfillment: "",                      // "" = наследовать; pickup | delivery
  payment: "",                          // "" = наследовать; cash | card | invoice
  warehouseId: "",
  warehouseName: ""
}
```

Логины, пароли и флаг `autoLogin` больше не хранятся: автологин удалён, вход на сайты поставщиков — ручной. Старые значения (`login`, `password`, `autoLogin`) вычищаются из `chrome.storage.local` при обновлении расширения. `normalizeSupplierLinks()` сохраняет существующие записи и добавляет недостающие парсеры без сброса пользовательских настроек.

### 2.2 `settings.partMappings`

Правила для номенклатуры, которой нет в CrmFix. Ключ — нормализованное название из заказа поставщика (`normName`: регистр, пробелы и «ё» не различаются). Запись:

```js
{
  name: "Колодка тормозная",          // название из заказа
  folderId: "",                        // "" = группа «Склад» (FolderId: null)
  folderName: "",
  typeId: "…",                         // обязателен: без typeId запись отбрасывается
  deviceModel: "",                     // название модели для поля Model новой номенклатуры
  deviceModelId: "",                   // Id модели из /odata/models или ""
  works: [{ id: "", name: "" }],       // работы/услуги из /api/services/search
  updatedAt: "2026-01-01T00:00:00.000Z"
}
```

`normalizePartMappings()` — whitelist полей: лишние ключи не сохраняются, `works` приводится к массиву `{id,name}` без мусора и дублей по id/name. Старые записи без `deviceModel`, `deviceModelId` и `works` остаются валидными и получают значения по умолчанию `""`, `""`, `[]`. Списки моделей и работ приходят в ответе `PART_OPTIONS`, но не дублируются в отдельные ключи хранилища. Работы сохраняются только в правиле: при создании номенклатуры они в POST не отправляются, пока нет точного контракта для `PartServices`.

## 3. Служебные ключи текущих потоков

Эти ключи сохраняют работу существующих сценариев (уведомления, окно незнакомой номенклатуры). Формат и владелец фиксированы.

| Ключ | Форма | Кто пишет | Класс | Назначение |
|---|---|---|---|---|
| `authStatus` | `{at, suppliers:[{key,label,origin,authorized,error}]}` | background, проверка авторизации | `METADATA` | статусы поставщиков для модалки настроек CFMod; вкладки поставщиков открываются, но вход выполняется вручную |
| `lastCheck` | `{at, daysBack, issues, results}` | background, `runCheck()` | `LOCAL_DATA` | последний отчёт сверки |
| `notifyErrors` | строка `key1,key2` | background | `METADATA` | дедупликация уведомлений об ошибках доступа |
| `notifyAuthUrl` | URL | background | `METADATA` | адрес сайта по клику на уведомление |
| `pendingUnknownParts` | массив | background / окно незнакомой номенклатуры | `LOCAL_DATA` | позиции, ожидающие выбора номенклатуры |

## 4. Схема `todoState`

Ключ создаётся и ведётся только background через сообщения `TODO_*` из [MESSAGE_PROTOCOL.md](MESSAGE_PROTOCOL.md). Content-скрипт не пишет его напрямую.

```js
{
  v: 1,
  revision: 0,                    // увеличивается на каждую мутацию
  tasks: [{
    id: "task-uuid",
    kind: "order",                // order | system
    title: "",                    // ≤ 300 символов
    notes: "",                    // ≤ 5000 символов
    status: "todo",               // todo | in_progress | done | cancelled
    priority: "normal",           // low | normal | high
    dueAt: null,                  // ISO-строка или null
    checklist: [{ id: "cl-uuid", text: "", done: false }],  // ≤ 100 пунктов по ≤ 300 символов
    orderRef: null,               // {num, id, href} — локальная ссылка на заказ
    source: "manual",             // manual | plan-graph | plan-graph-today | overdue-orders | task-sync
    planKey: undefined,           // стабильный ключ задачи автосканера/плана
    syncHash: undefined,          // FNV-1a-хеш канонического payload: id/num/title/notes/checklist/orderRef
    syncUpdatedAt: undefined,     // ISO-время последней применённой записи TODO_SYNC
    createdAt: 0,
    updatedAt: 0
  }],
  view: {
    filter: "all",                // all | order | system
    groupBy: "status",
    sort: "updated",              // updated | title | due
    boardMode: true,
    showComments: false
  }
}
```

Правила:

- `revision` увеличивается на 1 при `TODO_UPSERT`, `TODO_DELETE`, `TODO_SET_STATUS`, `TODO_LINK_ORDER` и `TODO_RESET`; невалидная мутация не меняет ни задачи, ни `revision`;
- `TODO_RESET` требует `{confirm:true}` и обнуляет `tasks`/`view`, сохраняя инкремент `revision`;
- хранится только локально; заголовки, заметки и номера заказов не попадают в статистику и в сохранённый канал обратной связи (без UI);
- `syncHash` — стабильный некриптографический хеш (FNV-1a) задачи; совпадает с полем `hash` записи `TODO_SYNC` и используется для сопоставления локальной задачи с удалённой. Сам текст задачи в этом поле не хранится;
- при применении записи `TODO_SYNC` обновляются только `status`/`priority`/`dueAt`, `syncHash` и `syncUpdatedAt`, повторная запись маркера подавляется через `suppressMarker:true`; свежесть определяется по `syncUpdatedAt`, а не по хешу (хеш не меняется при смене статуса);
- комментарии и перемещения заказа не копируются в `todoState`: планер читает их через существующие сообщения в режиме «Задачи + комментарии»;
- слот панели — `2147483003` по [UI_SYSTEM.md](UI_SYSTEM.md);
- при появлении миграции увеличивать `v`, не перезаписывая задачи молча.

### 4.1 `cfRemoteSettings` — отдельный remote-канал

Ключ создаётся и ведётся только background: авто-режимом (`bootstrap`, SSE-канал `/api/stream` и будильники `cfmod-remote-sync` / `cfmod-remote-resync`) и сообщениями `TODO_REMOTE_ENABLE` / `TODO_REMOTE_DISABLE` / `TODO_REMOTE_SYNC`; content читает его сообщением `TODO_REMOTE_STATUS`. Это **не** ключ stats-бэкенда и не настройка `127.0.0.1:8000`.

```js
{
  enabled: false,                       // фактическое состояние после пробы сервера
  auto: true,                           // авто-режим по умолчанию; false — ручной отказ через TODO_REMOTE_DISABLE
  baseUrl: "",                          // apiPublicUrl из shared/local-web-url.json, пуст в dev-сборке
  lastRevision: 0,                      // revision сервера, прочитанный /api/sync
  lastSyncAt: null,                     // ISO-время успешного обмена или null
  lastError: null,                      // короткий текст ошибки (≤ 300) или null
  initialPushDone: false                // первичная отправка всех локальных задач выполнена
}
```

Правила:

- адрес берётся **только** из `shared/local-web-url.json` (поле `apiPublicUrl`), который записывает инсталлятор cfmod-local; единая точка чтения — `shared/local-config.js`. Хардкод `127.0.0.1:8100` как адреса remote-канала удалён; `127.0.0.1:8100` в `manifest.json` остаётся для QR и обновлений;
- при старте и раз в 5 минут background читает конфиг и делает `GET /api/health`. Есть адрес и ответ `ok:true` → `enabled:true`, сначала уходит `flushRemotePush()`, затем выполняется `pullRemoteTasks()`; после первого успешного pull один раз отправляются **все** локальные задачи (`initialPushDone`), иначе созданные до включения канала записи никогда не попали бы в веб-планер; нет адреса или нет ответа → `enabled:false`, локальный режим без ошибок и частых повторов;
- пока `enabled:true`, открытый SSE-поток `GET /api/stream` доставляет события `revision`; один reader на воркер, дебаунс 250 мс, переподключение с backoff 1→…→15 с. Будильник `cfmod-remote-resync` раз в 0.5 минуты делает только `pullRemoteTasks()` как fallback;
- сообщение `TODO_REMOTE_DISABLE` пишет `auto:false`: авто-проба больше не включает канал, закрывает поток и снимает таймеры; `TODO_REMOTE_ENABLE` запускает пробу заново. В UI планера ручного переключателя нет;
- при включённом режиме локальные мутации `TODO_UPSERT`/`TODO_SET_STATUS`/`TODO_LINK_ORDER`/`TODO_DELETE` после успешной записи попадают в `cfRemoteOutbox` и уходят батчами `POST /api/sync` с уникальным `clientId` (равным `task.id`); прямого fire-and-forget больше нет;
- `lastRevision` повышается и после успешного pull, и из ответа `POST /api/sync`; при равенстве `updatedAt` конфликт решает серверная версия, а tombstones удаляют записи на сервере;
- pull применяет записи через внутренний сервис с `suppressMarker:true` и `suppressRemote:true`, поэтому цикла записи нет;
- в ключе **нет** CrmFix token, `install_id`, JWT, паролей, комментариев заказа и telemetрии; при недоступном сервере планер продолжает работать локально, ошибка попадает только в `lastError`;
- старый маркер `[crmfix-task:v1]` в `todoState.syncHash` остаётся как fallback и работает независимо от нового канала.

### 4.2 `cfTodoAutoScanAt` — гейт автосканов планера

Одна метка в `chrome.storage.local` (timestamp, ms) на все три автоскана — план, «План-график: Сегодня» и просрочки. Пока метка свежая (не старше 24 часов), автосканы не запускаются; ручные кнопки гейт не используют. Метка содержит только время и не включает данные задач. В текущей реализации чтение и запись этой служебной метки делает content-скрипт планера — локальное исключение из правила «пишет только background», которое не распространяется на `todoState`.

### 4.3 `cfRemoteOutbox` — очередь push

```js
{
  v: 1,
  changes: [{ op:"upsert"|"delete", clientId:"task-uuid", clientUpdatedAt:"ISO", task:{…} }], // ≤500
  attempts: 0,                          // число неудачных отправок подряд
  nextAt: 0                             // ms; до этого времени повтор не отправляется
}
```

Правила: пишет только background; одна запись на `clientId`, при конфликте побеждает более свежий `clientUpdatedAt` (tombstone удаления не теряется). Отправка идёт батчами ≤20, успешные записи удаляются по паре `clientId + clientUpdatedAt`, свежий change с тем же id остаётся. При ошибке очередь сохраняется и повторяется с задержкой 10 с → 20 с → … → 5 мин; новая локальная мутация сбрасывает backoff. `TODO_RESET` кладёт tombstones для всех задач, которые были до сброса. В очереди нет токенов, `install_id`, JWT, комментариев заказов и данных заказов.

### 4.4 `cfRemoteAdverts` — server advert

```js
{
  "42": { lastShownAt: 1767225600000, done: false }   // ключ — server id, ≤100 записей
}
```

Правила: пишет `content/adverts.js` через `__cfAdvertsUI.showRemoteAdvert()`; broadcast приходит сообщением `SHOW_REMOTE_ADVERT`, контент не делает `fetch`. Это отдельное пространство: `normalizeState()` локального реестра выбрасывает неизвестные id, поэтому локальная рекламка `telegramGroup` остаётся ровно одна и не смешивается с server id. `intervalDays` по умолчанию 2 (1..365); «Подписан» выключает запись навсегда.

### 4.5 `cfUpdateStatus` — безопасное обновление

```js
{
  mode: "confirm-before-unpack",
  phase: "idle"|"available"|"downloading"|"verified"|"applying"|"applied"|"error",
  currentVersion: "2.0.1", availableVersion: "2.0.1",
  versionName: "", sha256: "", size: 0, notes: "", publishedAt: "", minUpgradeFrom: "",
  sha256Verified: false, pendingConfirm: false, confirmationRequired: true,
  lastError: "", lastCheckAt: "", appliedAt: ""
}
```

Правила: пишет только background; `UPDATE_STATUS` читает без сети; `UPDATE_CHECK` обращается к локальному API (`ENDPOINTS.localApi`), скачивает архив и проверяет SHA-256; `UPDATE_APPLY` без `confirm:true` либо без `pendingConfirm && sha256Verified` ничего не распаковывает. Новые `permissions`/`host_permissions` в релизе блокируются. После распаковки модалка показывает приглашение нажать «↻» вручную, тихих замен нет. Ключи `settings`, `todoState`, `cfRemoteSettings`, `install_id`, `backendInstallReported`, `shownBroadcastIds`, `broadcastUrls`, `serviceCenters`, `outsourcerMap`, `cfTodoAutoScanAt` обновлением не трогаются.

## 5. Namespace модулей (2.0.1)

Ядро даёт каждому модулю отдельный namespace поверх того же `chrome.storage.local`:

```
cfmod.<module-id>.<key>
```

| Модуль | Namespace | Что уже пишет |
|---|---|---|
| `core` | `cfmod.core.*` | только `memory`, в backend ничего не пишет |
| `crmfix` | `cfmod.crmfix.*` | только `memory` |
| `ui` | `cfmod.ui.*` | только `memory` |
| `suppliers` | `cfmod.suppliers.*` | только `memory` |

Правила слоя:

- Модуль получает `ctx.storage` от ядра и не может выбрать чужой `id`.
- `get/set/setMany/remove/clear/keys/snapshot/subscribe` работают только в своём namespace.
- `ctx.storage.memory` - эфемерный кэш времени жизни service worker, в backend не попадает.
- `ctx.storage.tasks` хранит `{version, revision, items}` под ключом `tasks` своего namespace; ревизия растёт на каждой мутации.
- Старые плоские ключи подключаются через `legacyKeys` в описании модуля. Первое чтение переносит значение в namespace, плоский ключ остаётся для безопасного отката.

В 2.0.1 существующие ключи §2-§4 остаются основными: модули ещё не переносили их в namespace. Слой нужен для новых модулей и постепенной миграции; при переносе ключа таблицу §2 дополнить парой `cfmod.<id>.<key>` и указать `legacyKeys`. Контракт слоя - в [MODULES.md](MODULES.md) §4.

## 6. Правила работы с хранилищем

- [ ] Пишет только background; content получает данные сообщениями. Исключение — служебная метка `cfTodoAutoScanAt` (§4.2), не содержащая данных задач.
- [ ] Логины и пароли поставщиков не хранятся: автологин удалён, старые значения вычищаются из `chrome.storage.local` при обновлении.
- [ ] `supplierKeepAlive` / `supplierKeepAliveMinutes` управляют только открытием, дедупликацией, группировкой и перезагрузкой неактивных вкладок поставщиков; пароли не используются.
- [ ] Токен CrmFix не логируется, не показывается в UI и не отправляется в бэкенд.
- [ ] При добавлении ключа указать владельца, форму и класс в таблицах §2/§3.
- [ ] Изменение настроек не должно сбрасывать существующие `supplierLinks`.
- [ ] `todoState` пишется только сообщениями `TODO_*` из background и не отправляется в stats-бэкенд.
- [ ] `cfRemoteSettings` пишется только `TODO_REMOTE_*`; remote-канал отделён от ключей `install_id`/`backendInstallReported` и не содержит секретов.
- [ ] `cfRemoteOutbox` пишется только background; повтор с backoff, tombstones и запрет сетевых вызовов из content соблюдены.
- [ ] `cfRemoteAdverts` не смешивается с локальным реестром adverts; серверные broadcast приходят сообщением, а не `fetch`.
- [ ] `cfUpdateStatus` пишется только `UPDATE_*`; распаковка требует явного подтверждения и не трогает защищённые ключи.
- [ ] `cfTodoAutoScanAt` — единственная суточная метка для всех автосканов; ручные кнопки планера её обходят.
- [ ] Лимиты отправки и список запрещённых полей: внутренний регламент не публикуется; публичные правила — в [MESSAGE_PROTOCOL.md](MESSAGE_PROTOCOL.md).

## Связанные документы

- Внутренний регламент не публикуется; что разрешено отправлять в бэкенд — в [MESSAGE_PROTOCOL.md](MESSAGE_PROTOCOL.md).
- [MESSAGE_PROTOCOL.md](MESSAGE_PROTOCOL.md) — как UI получает `settings` и `authStatus`.
- [ARCHITECTURE.md](ARCHITECTURE.md) — владелец хранилища среди слоёв.
- [MODULES.md](MODULES.md) — namespace-слой, `memory` и задачи модуля.
- [UI_SYSTEM.md](UI_SYSTEM.md) — слой Todo и геометрия панели.
