# MESSAGE_PROTOCOL — протокол сообщений

Описание сообщений между content-скриптами, background и offscreen-документом. Имена и формы ответов content-facing сообщений сохраняются неизменными при рефакторинге парсеров.

> Старые документы `PLUGIN.md` и `PARSERS.md` удалены. Настоящий комплект полностью заменяет их.

## 1. Общие правила

- Все обработчики background обёрнуты в единую функцию: успех → `{ok:true, ...}`, ошибка → `{ok:false, error}`.
- Сообщения с `target:"offscreen"` в background игнорируются; они адресуются только offscreen-документу.
- Неизвестный `type` → `{ok:false, error:"Неизвестная команда: …"}`.
- Ответ content-скрипту не зависит от того, какой парсер и какой путь был использован внутри: форма ответа определяется таблицей §2.
- Секреты поставщиков больше не существуют: логины и пароли не хранятся и не выдаются. Настройки приходят без секретных полей, `includeSecrets` не используется.

## 2. Сообщения content ↔ background

| `type` | Отправитель | Request | Response (не меняется) |
|---|---|---|---|
| `PING` | диагностика | `{}` | `{ok:true}` |
| `GET_STATE` | настройки CFMod (CRM), panel | `{}` | `{ok, settings, lastCheck, authStatus}` |
| `SAVE_SETTINGS` | настройки CFMod (CRM) | `{settings:<patch>}` | `{ok, settings}` |
| `PART_OPTIONS` | настройки CFMod (CRM), окно номенклатуры | `{}` | `{ok, folders, types, models, works, serviceCenterId, mappings}`; `models`/`works` — `[{id,name}]` |
| `CHECK` | внутренний вызов (автосверка), panel | `{daysBack?}` | `{ok, at, daysBack, issues, results}`; ручной кнопки запуска нет |
| `AUTH_ALL` | настройки CFMod (CRM) | `{}` | `{ok, suppliers:[...]}` |
| `CRM_SUPPLIERS` | настройки CFMod (CRM) | `{}` | `{ok, suppliers:[{id,name}]}` |
| `CRM_OUTSOURCERS` | настройки CFMod (CRM) | `{}` | `{ok, outsourcers:[...]}` |
| `LIST_PARSERS` | настройки CFMod (CRM) | `{}` | `{ok, parsers:[{key,label,crmfixName,origin,capabilities}]}` |
| `APPLY` | panel | `{daysBack?}` | `{ok, log, created, updated, createdParts, errors, state}`; вызывается после подтверждения в in-page окне |
| `SUPPLIER_TABS_KEEPALIVE` | внутренний вызов / настройки CFMod (CRM) | `{}` | `{ok, opened, closed, grouped, reloaded, minutes}`; открывает вкладки поставщиков, закрывает дубли, группирует их свёрнутой группой и перезагружает только неактивные |
| `PRICE_LIST` | «Маркет» → коммерческое предложение | `{model}` | `{ok, platform, model:{id,name}, services:[{id,serviceId,name,price,cityPrice,categoryPrice,partCost,warranty}]}`; модель ищется по части названия, цены — из прайса текущего СЦ |
| `ORDERS_COMMENT_MAP` | orders | `{force?}` | `{ok, map, ids}` |
| `RESOLVE_ORDER_ID_BY_NUMBER` | orders | `{number}` | `{ok, id}` |
| `ORDER_ADD_COMMENT` | orders | `{orderId, text}` | `{ok, result}` |
| `OPEN_CRMFIX` | настройки CFMod (CRM) | `{}` | `{ok}` |
| `PRICE_OPTIONS` | cart | `{query, parser?, origin?}` | `{ok, offers, suppliers?}`; legacy-путь инъекции цен |
| `SEARCH_PARTS` | cart | `{query, parser?, origin?}` | `{ok, offers, suppliers:[{parser,label,origin,error}], message}` |
| `LIST_WAREHOUSES` | cart | `{}` | `{ok, suppliers:[{parser,label,origin,warehouses,currentId,selectedId,cityId,note,error}]}` |
| `SET_WAREHOUSE` | cart | `{parser,origin,warehouseId,warehouseName}` | `{ok, parser, warehouseId, warehouseName}` |
| `CART_ALL` | cart | `{}` | `{ok, parts:[{parser,label,origin,warehouseId,warehouseName,items,error}]}` |
| `CART_ADD` | cart | `{parser,origin,offer}` | `{ok, result}`; увеличивает количество |
| `CART_REMOVE` | cart | `{parser,origin,offer}` | `{ok, result}` |
| `CART_QTY` | cart | `{parser,origin,qty,offer}` | `{ok,qty,result}`; точное значение |
| `ORDER_PLACE` | cart | `{parser,origin,confirm,warehouseId?,warehouseName?}` | `{ok,result,label,fulfillment,payment,message}`; только после `confirm:true` |
| `OPEN_UNKNOWN_POPUP` | panel | `{}` | `{ok}` |
| `SAVE_PART_MAPPINGS` | окно номенклатуры, настройки CFMod (CRM) | `{mappings}` | `{ok, settings}` |
| `TRANSFER_SC_OPTION` | orders | `{}` | `{ok, options}` |
| `GET_TRANSFER_HISTORY` | orders | `{orderId}` | `{ok, history}` |
| `ADD_TRANSFER` | orders | `{orderId,toId,toName,note}` | `{ok, entry, history}` |
| `GET_OUTSOURCER_MAP` | orders | `{}` | `{ok, map}` |
| `SET_OUTSOURCER` | orders | `{orderId, target}` | `{ok, map}` |
| `CLEAR_OUTSOURCER` | orders | `{orderId}` | `{ok, map}` |
| `FEEDBACK_SUBMIT` | нет UI (совместимость с бэкендом) | `{category?,message,contact?}` | `{ok, id}` или `{ok:false,error}`; только текст, без CRM-данных. Плавающая кнопка/панель удалена, сообщения из расширения не отправляются |
| `SERVICE_CENTERS_CAPTURED` | service-centers | `{centers:[{number,address}]}` | `{ok, changed, count}`; событие в бэкенд только при изменении |
| `SERVICE_CENTERS_LIST` | service-centers | `{}` | `{ok, serviceCenterId, centers}`; сырые строки OData как fallback |
| `BROADCASTS_CHECK` | внутренний вызов | `{}` | `{ok, items?}`; при выключенном бэкенде — тихо |
| `CHANNEL_STATUS_GET` | diagnostics | `{}` | `{ok:true, labels, channels}`; последняя попытка каждого канала (`remote`/`courier`/`crmfix`/`schedule`): `{ok, at, error}`. Без токенов и данных заказов |
| `TODO_LIST` | todo | `{}` | `{ok:true, state, revision}`; локальное состояние планера |
| `TODO_SYNC` | todo | `{orderNums?: string[]}` | `{ok:true, records:[{orderNum,sc,updatedAt,status,priority,dueAt,hash}]}`; маркеры задач из истории заказа. Без `orderNums` берутся номера из всех локальных задач с `orderRef`; офлайн → `{ok:true, records:[]}` |
| `TODO_UPSERT` | todo | `{task?, view?, suppressMarker?: boolean, suppressRemote?: boolean}` | `{ok:true, state, revision, task?}`; мутация задач или настроек вида |
| `TODO_DELETE` | todo | `{id}` | `{ok:true, state, revision, id}` |
| `TODO_SET_STATUS` | todo | `{id, status, suppressRemote?: boolean}` | `{ok:true, state, revision, task}`; статус из `todo/in_progress/done/cancelled`; при наличии `orderRef` обновляет скрытый маркер; `suppressRemote:true` не пушит изменение |
| `TODO_LINK_ORDER` | todo | `{id, orderRef:{num,id,href}, suppressRemote?: boolean}` | `{ok:true, state, revision, task}`; привязка к заказу, обновляет скрытый маркер; `suppressRemote:true` не пушит изменение |
| `TODO_RESET` | todo | `{confirm:true}` | `{ok:true, state, revision}`; только с подтверждением; синхронизируется наборами tombstones |
| `TODO_ASSIGNEES` | todo | `{}` | `{ok:true, assignees:[{name, detail}]}`; список исполнителей из `/api/courier/directory` для select в карточке задачи. Без связи → `{ok:false, error, assignees:[]}`; список необязателен, планер продолжает работать |
| `TODO_REMOTE_ENABLE` | todo (совместимость; в UI кнопки нет) | `{}` | `{ok:true, settings, sync:{ok,error?,applied,deleted,reason?}}`; снимает ручной отказ (`auto:true`), затем читает конфиг инсталлятора, проверяет `GET /api/health` и при успехе открывает SSE-поток, делает push и pull. Нет конфига/связи → `reason:"not-configured"` / `"unavailable"`, канал остаётся локальным; ошибка видна в `settings.lastError`/`sync.error` |
| `TODO_REMOTE_DISABLE` | todo (совместимость; в UI кнопки нет) | `{}` | `{ok:true, settings}`; пишет `auto:false, enabled:false`, закрывает SSE-поток, снимает таймеры и не даёт авто-пробе включить канал снова |
| `TODO_REMOTE_STATUS` | todo | `{}` | `{ok:true, settings, localRevision}`; читает `cfRemoteSettings`, не делает сетевых запросов |
| `TODO_REMOTE_SYNC` | todo | `{}` | `{ok:true, settings, state, revision, applied, changed, deleted, added}` или `{ok:false, error, settings}`; `GET /api/sync?since=<lastRevision>` + применение записей внутренними мутациями |
| `REMOTE_TASKS_CHANGED` | background → content (todo) | `{added, changed, removedIds}` | нет ответа; content перечитывает `TODO_LIST` / `TODO_REMOTE_STATUS` и показывает небольшой toast. Рассылается только при реальных изменениях |
| `PLAN_ENROLLMENTS` | todo | `{daysBack?, daysAhead?}` | `{ok, source:"/odata/enrollments", rows, serviceCenterId}`; реальные записи плана, одна запись = одна задача |
| `CRM_CALL` | todo | `{entityId?, phone?, entityType?, employeeId?}` | `{ok, sessionId, employeeId, visiblePhone}` или `{ok:false,error}`; софтфон CrmFix `/api/orders/call/begin`, без `tel:`-fallback |
| `CRM_END_CALL` | todo | `{sessionId}` | `{ok}` или `{ok:false,error}`; `/api/orders/call/finish` |
| `UPDATE_STATUS` | модалка CFMod | `{}` | `{ok:true, data:<UpdateStatus>}` или `{ok:false, error}`; чтение без сети |
| `UPDATE_CHECK` | модалка CFMod | `{}` | `{ok:true, data:<UpdateStatus>}` или `{ok:false, error}`; проверка релиза + скачивание + SHA-256, распаковки нет |
| `UPDATE_APPLY` | модалка CFMod | `{confirm:true}` | `{ok:true, data:<UpdateStatus>}` или `{ok:false, error}`; только после подтверждения пользователя |

`PART_OPTIONS` сохраняет прежние поля `folders`, `types`, `serviceCenterId` и `mappings` и дополнительно возвращает `models` и `works` в форме `[{id,name}]`. Модели берутся из `/odata/models` (группы и дочерние модели), работы — из `/api/services/search` модалки «Добавить работу». Если справочник недоступен или нет токена, соответствующий массив пуст; загрузка групп и типов от этого не зависит. Старые клиенты, читающие только `folders`/`types`/`mappings`, продолжают работать.

Правила `SAVE_PART_MAPPINGS` и `settings.partMappings` (см. [STORAGE.md](STORAGE.md) §2.2) теперь содержат `deviceModel`, `deviceModelId` и `works`; записи без этих полей остаются валидными (`""`, `""`, `[]`). При создании номенклатуры в `Model` подставляется `deviceModel`. Работы пока только хранятся в правиле: безопасного контракта для записи `PartServices` при создании нет, поэтому в POST они не отправляются.

Все сообщения `TODO_*` работают с локальным `chrome.storage.local.todoState`, не вызывают offscreen, не создают backend-endpoint расширения и не вызывают `queueEvent` с текстом задач, номерами заказов или ФИО. Исключение — скрытый маркер в истории заказа CrmFix: он пишется `TODO_UPSERT`, `TODO_SET_STATUS` и `TODO_LINK_ORDER`, читается `TODO_SYNC`. Ошибки валидации возвращаются как `{ok:false,error}` без исключения.

Настройки больше не живут в попапе расширения: выпадающее окно по клику на иконку удалено (`action` без `default_popup`). Родное окно настроек CrmFix не удалялось и остаётся на месте. `GET_STATE`/`SAVE_SETTINGS` вызывает модалку **только настроек CFMod** без таба «CrmFix»: поставщики, удержание сессий, параметры проверки, правила номенклатуры, полные настройки. Вход — одна плавающая кнопка-шестерёнка в правом нижнем углу вместо нативного чата поддержки CrmFix (чат скрывается); кнопки «Настройки» в header/group лаунчеров нет. Имена и формы сообщений от этого не зависят. `SUPPLIER_TABS_KEEPALIVE` обслуживает удержание вкладок поставщиков: открывает отсутствующие вкладки, закрывает дубли, складывает их в свёрнутую группу и перезагружает только неактивные; логин остаётся ручным. Подробности — [ARCHITECTURE.md](ARCHITECTURE.md) §5.4 и [STORAGE.md](STORAGE.md) §2.1.

`TODO_UPSERT` дополнительно принимает `suppressMarker` и `suppressRemote` (только `boolean`, оба входят в whitelist полей сообщения). При `suppressMarker:true` background **не пишет скрытый маркер** в историю заказа, при `suppressRemote:true` **не пушит** задачу в remote-канал. Так применяются удалённые записи без цикла «прочитали → записали → прочитали». Старые вызовы без полей работают как раньше.

### 2.1 Remote-канал отдельно от stats-бэкенда

`TODO_REMOTE_*` — это **другой сервис** (контракт §3 `server/SPEC.md`), а не stats-бэкенд расширения `http://127.0.0.1:8000`. Адрес remote-канала не хардкодится: background читает `apiPublicUrl` из `shared/local-web-url.json` через `shared/local-config.js` и проверяет сервер запросом `GET /api/health`. У каждого канала свой ключ storage, свои сообщения и свой белый список полей:

| Канал | Адрес | Ключ storage | Что уходит |
|---|---|---|---|
| Stats (обратная связь — только протокол совместимости, UI удалён) | `127.0.0.1:8000` | `install_id`, `backendInstallReported`, `settings` | только разрешённые метаданные из [STORAGE.md](STORAGE.md); внутренний регламент не публикуется, `queueEvent` |
| Маркер в истории заказа | CrmFix `odata()` | `todoState.syncHash` | хеш + статус/приоритет/срок + номер/СЦ |
| Remote Todo (новый) | `apiPublicUrl` из конфига инсталлятора | `cfRemoteSettings` | **только поля Task из §3.2** |
| Очередь push | тот же канал | `cfRemoteOutbox` | `{op,clientId,clientUpdatedAt,task}` |
| Server advert | broadcast из local | `cfRemoteAdverts` | `{id,title,text,url,qr,intervalDays}` |

Тело `POST /api/sync` — `{changes:[{op,clientId,clientUpdatedAt,task}], since}`; `task` собирается `buildRemoteTask()` и содержит только `id/title/notes/kind/status/priority/dueAt/checklist/orderRef/source/planKey/syncHash/syncUpdatedAt/assignee/createdAt/updatedAt/deleted`. **Никогда** не передаются: CrmFix token, `install_id`, JWT, логины/пароли, комментарии заказа, телеметрия, `serviceCenterId`, адрес вкладки. `GET /api/sync?since=…` применяет записи через внутренний сервис локальных мутаций с `suppressMarker:true` **и** `suppressRemote:true`. `lastRevision` обновляется после успешного pull **и** из ответа `POST`: ревизия из POST больше не теряется. При недоступном сервере все остальные `TODO_*` отвечают как обычно, планер работает локально.

Локальные мутации больше не отправляются «в никуда»: они ложатся в `cfRemoteOutbox` и уходят батчами (≤20) через `flushRemotePush()`. При ошибке записи остаются в очереди, счётчик попыток растёт, повтор идёт с задержкой 10 с → 20 с → … → 5 мин; новая мутация сбрасывает backoff. Один `clientId` = одно итоговое состояние: свежая запись (в том числе tombstone удаления) побеждает задержанную. `TODO_RESET` создаёт tombstones для всех задач, которые были в планере до подтверждённой очистки. `suppressRemote` принимается только как `boolean` и используется при применении удалённых записей, чтобы не было цикла «прочитали → записали → прочитали».

Обновления в реальном времени приходят отдельным SSE-потоком `GET /api/stream`: background читает `event: revision` через `fetch()` + `response.body.getReader()`, дебаунсит ревизии на 250 мс и дёргает `pullRemoteTasks()`. Применённые изменения рассылаются сообщением `REMOTE_TASKS_CHANGED` (`added` / `changed` / `removedIds`); системное уведомление создаётся только для новых задач (≤3 за цикл, `tag` = id). Fallback — будильник `cfmod-remote-resync` раз в 0.5 минуты, только pull без проверки сессии CRM. Ручного URL, кнопки «Обновить» и галочки в Todo больше нет.

Advert-рассылки с `notification_type:"advert"` приходят тем же local-каналом broadcast, но background передаёт их в CRM сообщением `SHOW_REMOTE_ADVERT` (content ↔ background). Контент-скрипт не делает `fetch` и не знает публичный домен; данные мапятся в карточку `__cfAdvertsUI.showRemoteAdvert()`, `message → text`, `notification_type:"advert"`. Server id — ключ отдельного `cfRemoteAdverts`, локальный реестр остаётся ровно из одной рекламки. Повтор показа в пределах `intervalDays` и кнопка «Подписан» работают по общим правилам adverts.

`UpdateStatus` (`cfUpdateStatus`) — whitelist полей: `mode` (`confirm-before-unpack`), `phase` (`idle/available/downloading/verified/applying/applied/error`), `currentVersion`, `availableVersion`, `versionName`, `sha256`, `size`, `notes`, `publishedAt`, `minUpgradeFrom`, `sha256Verified`, `pendingConfirm`, `confirmationRequired`, `lastError`, `lastCheckAt`, `appliedAt`. `pendingConfirm` может быть `true` только вместе с `sha256Verified:true`. Модалка показывает кнопку распаковки только при `pendingConfirm`; сетевые запросы делает background, адреса берутся из `shared/endpoints.js`, публичные CloudPub-хосты в `manifest.json` не добавляются.

Комментарии с маркерами `[crmfix-transfer:v1]…[/crmfix-transfer:v1]` и `[crmfix-task:v1]…[/crmfix-task:v1]` используются только для синхронизации перемещений и задач: панель их скрывает, из CrmFix они не удаляются. Это **локальный канал CrmFix через `odata()`** (`POST /api/orders/{id}/comment`, чтение `/odata/orderlogs`), а не бэкенд расширения: никаких новых endpoint, телеметрии и `queueEvent` с содержимым задач. `TODO_SYNC` дедуплицирует записи по `hash + sc` и при конфликте берёт большую `updatedAt`; заказов ≤ 100, записей ≤ 500.

Дополнительно: `CRMFIX_GET_CONTEXT` направляется из background в активную вкладку CrmFix и возвращает `{ok, token, serviceCenterId, url, host, error}`. Если слушателя нет, background повторно инъецирует `content/crmfix.js` через `scripting`.

## 3. Вызов offscreen: единственный тип `PARSER_CALL`

Раньше offscreen принимал отдельные команды `COLLECT`, `AUTH`, `LOGIN`, `PRICE_OPTIONS`, `CART_ALL`, `CART_ADD`, `CART_REMOVE`, `CART_QTY`, `WAREHOUSES`, `SET_WAREHOUSE`, `PLACE_ORDER`. После рефакторинга основной тип один — `PARSER_CALL`. Для совместимости со старыми вызовами в `offscreen.js` оставлен узкий белый список (`COLLECT`, `AUTH`, `LOGIN`, `PRICE_OPTIONS`, `CART_ADD`, `CART_REMOVE`, `CART_QTY`, `WAREHOUSES`, `SET_WAREHOUSE`, `PLACE_ORDER`) и агрегат `CART_ALL`: они просто преобразуются в `callParser()` без site-специфики. Новые типы туда добавлять запрещено:

```js
chrome.runtime.sendMessage({
  target: "offscreen",
  type: "PARSER_CALL",
  parser: "moba",                  // ключ модуля
  path: "cart.setQty",             // group.method из контракта
  ctx: { origin, label, warehouseId },
  args: { offer, qty: 3 }
}, sendResponse);
```

| Поле | Назначение |
|---|---|
| `target` | всегда `"offscreen"` |
| `type` | `"PARSER_CALL"`; из старых типов разрешены только перечисленные выше и `CART_ALL` |
| `parser` | ключ парсера из каталога |
| `path` | путь метода парсера по [PARSER_CONTRACT.md](PARSER_CONTRACT.md) |
| `ctx` | среда вызова: origin, подпись, выбранный склад и т. п. |
| `args` | параметры операции: запрос, предложение, количество |

Offscreen вызывает `callParser(parser, path, ctx, args)` и возвращает **тот же конверт**, что и сам вызов:

```js
// успех
{ ok: true, data: { items: [/* CartItem */], total: 6990, context: {...} }, meta?: {...} }
// ошибка
{ ok: false, error: "Сессия истекла", code: "SESSION_EXPIRED" }
```

Background не передаёт эту форму в UI напрямую: он собирает результат в форму из §2. Например, `SEARCH_PARTS` по нескольким парсерам превращает набор `offers.search` в `{ok:true, offers, suppliers:[…], message}`, где `suppliers[].error` содержит ошибку конкретного источника.

## 4. Конверты ответов

| Уровень | Успех | Ошибка |
|---|---|---|
| content-facing сообщение | `{ok:true, ...поля из §2}` | `{ok:false, error}` |
| `PARSER_CALL` / `callParser()` | `{ok:true, data, meta?}` | `{ok:false, error, code?}` |
| host-операция `callParserHost()` | `{ok:true, data, meta?}` | `{ok:false, error, code?}` |
| `UPDATE_STATUS` / `UPDATE_CHECK` / `UPDATE_APPLY` | `{ok:true, data:<UpdateStatus>}` | `{ok:false, error}` |

Правила:

- `ok:false` — нормальный результат, а не исключение. Исключения внутри парсера перехватываются и превращаются в конверт.
- Пустой массив при `ok:true` означает «нет данных», а не сбой.
- `error` и `code` не содержат токенов, паролей, номеров заказов и позиций корзины.
- `meta` — только диагностика (парсер, длительность, число страниц, предупреждения).

## 5. Повторы и watchdog

| Механизм | Правило |
|---|---|
| `askOffscreen()` | до 3 попыток с задержками 250 / 500 / 750 мс, если свежий документ ещё не зарегистрировал слушателя |
| Что повторять | только транспортные ошибки и таймауты операций чтения (`offers.search`, `cart.get`, `orders.list`, `warehouses.list`) |
| Что не повторять | мутации (`cart.add/remove/setQty`, `warehouses.set`, оформление) и `ok:false` с кодом приложения — повтор создаёт дубли |
| `AUTH_REQUIRED` / `SESSION_EXPIRED` / `BLOCKED` | повтор не помогает: нужен вход пользователя; капчу и 2FA не обходят |
| Watchdog заказов | 2000 мс: снимает зависшее состояние кнопки оформления, повторного запроса не делает |
| Перемонтирование панели | 1500 мс: повторная установка слушателей панели, если сетка CrmFix ещё не готова |
| Публикация контекста | каждые 60 с; при отсутствии моста background инъецирует `content/crmfix.js` |
| Очередь событий бэкенда | повтор 10 с → 5 мин; внутренний регламент не публикуется, публичные правила — в [STORAGE.md](STORAGE.md) |
| Очередь push remote Todo | батч ≤20, повтор 10 с → 5 мин, `cfRemoteOutbox`, tombstones и новая запись сбрасывают backoff |
| Обновление расширения | SHA-256 и скачивание автоматические; распаковка и «↻» только после `UPDATE_APPLY {confirm:true}` |
| Проверка рассылок | alarm раз в минуту; при недоступном бэкенде без уведомлений и частых повторов |

## 6. Чек-лист изменения протокола

- [ ] Новое сообщение для UI добавлено в таблицу §2; старые имена и формы ответов не переименованы.
- [ ] Работа с сайтом поставщика оформлена как `PARSER_CALL`, а не как новая offscreen-команда.
- [ ] Ответ имеет один из конвертов §4 и не выбрасывает исключения.
- [ ] Повторы разрешены только для операций чтения; мутации защищены от дублей.
- [ ] Таймауты и watchdog обновлены в §5 и в коде одновременно.
- [ ] `SUPPLIER_TABS_KEEPALIVE` не логинится на сайтах и не хранит пароли; он только открывает, дедуплицирует, группирует и перезагружает неактивные вкладки.
- [ ] Настройки привязаны к плавающей кнопке-шестерёнке и модалке CFMod без таба «CrmFix»; кнопки «Настройки» в header/group лаунчеров нет, имена `GET_STATE`/`SAVE_SETTINGS` не меняются.
- [ ] Документы [ARCHITECTURE.md](ARCHITECTURE.md) и [EXTENDING.md](EXTENDING.md) проверены на согласованность.

## Связанные документы

- [ARCHITECTURE.md](ARCHITECTURE.md) — кто отправляет сообщения.
- [PARSER_CONTRACT.md](PARSER_CONTRACT.md) — интерфейс и коды ошибок `callParser()`.
- Внутренний регламент не публикуется; ограничения на содержимое ответов и телеметрии — в [STORAGE.md](STORAGE.md) и [PARSER_CONTRACT.md](PARSER_CONTRACT.md).
- [EXTENDING.md](EXTENDING.md) — чек-лист добавления сообщения.
