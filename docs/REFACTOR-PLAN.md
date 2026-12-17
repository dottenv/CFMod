# План рефакторинга расширения CFMod

Дата: 2026-12-04. Основание: 2.0.1 выпущен как «ядро модулей», но доменная
логика осталась в монолите. Этот план фиксирует, что именно считается новой
архитектурой, в каком порядке переносится код и как проверяется каждый шаг.

## 1. Честный статус на 2.0.1

| Утверждение | Факт |
|---|---|
| Ядро модулей есть | да: `core/contract.js`, `core/registry.js`, `core/storage.js`, `core/events.js`, `core/logger.js`, `modules/autoload.js` |
| Парсеры поставщиков в модулях | да: `modules/suppliers/parsers/*`, реестр `modules/suppliers/index.js` |
| Доменная логика в модулях | нет: `background.js` - 4894 строки, 239 объявлений верхнего уровня |
| Content-скрипты без зеркал | нет: `content/todo.js`, `content/cart.js`, `content/branding.js` содержат копии общих модулей |
| Релиз проверяет новую архитектуру | нет: 2.0.1 проверяет монолит с подключённым ядром |

Вывод: 2.0.1 - релиз ядра модулей, а не новой архитектуры. Следующий релиз,
который действительно проверяет новую архитектуру, - 2.1.0, и он выпускается
только после этапов 1-7 ниже.

## 2. Целевая структура service worker

`background.js` становится тонким входом (несколько строк), вся логика - в
`background/*.js` с явными `import`/`export`. Ядро модулей остаётся для
системных модулей и реестра; доменные файлы не обязаны быть модулями ядра,
но не должны образовывать циклических зависимостей.

```
extension/
  background.js            # import "./background/index.js"
  background/
    index.js               # bootstrap, подписки chrome.*, будильники
    settings.js            # DEFAULT_SETTINGS, getSettings, saveSettings, chrome helpers
    crmfix-api.js          # API, OData, classifyCrmfixApiError, sanitizeApiDetail
    suppliers.js           # каталог, флаги, удержание вкладок, доступ к сайтам
    parser-call.js         # invokeParser, offscreen, корзина, склады
    reconcile.js           # сверка, незнакомые номенклатуры
    orders.js              # комментарии, перемещения, автоматика статусов, индекс, watch
    broadcasts.js          # рассылки и уведомления
    updates.js             # статус и применение обновлений
    todo.js                # локальный планер и мутации
    remote.js              # remote-настройки, outbox, SSE
    messages.js            # единый onMessage-роутер
```

Правила:

- один файл - одна зона ответственности, 200-400 строк, максимум 800;
- зависимости идут в одну сторону: `messages` -> домены -> `settings`/`crmfix-api`;
- циклических импортов нет, проверяется скриптом;
- поведение, имена сообщений и форма ответов не меняются.

## 3. Этапы

Статус: все этапы 1-8 выполнены (2026-12-05). Итоговая проверка: `arch-report`
показывает тонкий `background.js`, 0 зеркал и 0 циклов импортов.

Каждый этап заканчивается прогоном всех проверок из §5 и записью в
`JOURNAL.md`. Этап не считается выполненным, пока тесты не зелёные.

Решение по зависимостям для этапов 2-6: домен оформляется фабрикой
`create<Domain>(deps)`, где `deps` - явные функции и значения (`runApply`,
`findCrmfixTab`, `getSettings`, `saveSettings`, логгер). Слушатели `chrome.*`
регистрируются в `background/index.js`, а не внутри домена. Глобальное
состояние в домены не передаётся.

### Этап 1. Чистые листья

- Вынести `crmfix-api.js`: `API`, `MAX_TOP`, `ApiError`, `classifyCrmfixApiError`,
  `sanitizeApiDetail`, `odataQuery`, `odataAll` и связанные константы.
- Вынести сериализацию закупки (`serializePurchase` и зависимости) в
  `background/order-serialize.js`.
- Обновить тесты, которые читают `background.js` как текст или грузят его в VM
  ради этих функций: `orders-comment-map-errors`, `orders-index`,
  `outsourcers`, `invoice-comment`.
- Проверка: `background.js` уменьшается примерно на 350 строк, все тесты зелёные.

### Этап 2. Настройки и поставщики

- `settings.js`: `DEFAULT_SETTINGS`, `getSettings`, `saveSettings`,
  `purgeLegacyCredentials`, chrome-хелперы (`matchesHost`, `hasCrmfixSession`,
  `notifyCrmfix`).
- `suppliers.js`: кэш каталога, флаги, `supplierTargets`, `planTabActions`,
  `keepSupplierTabsAlive`, доступ к сайтам.
- Обновить `supplier-catalog*`, `supplier-enabled`, `supplier-keepalive`,
  `prelogin-guards`.

### Этап 3. Заказы

- `orders.js`: комментарии, перемещения, автоматика «статус -> перемещения»,
  watch статусов, индекс заказов.
- Обновить `order-automation-window`, `orders-index`, `outsourcers`,
  `orders-comment-map-errors`.

### Этап 4. Сверка, рассылки, обновления

- `reconcile.js`, `broadcasts.js`, `updates.js`, `parser-call.js`.
- Обновить `ext-bridge-advert`, `ext-bridge-update`, `search-zero-result`,
  `part-mappings`.

### Этап 5. Todo и remote

- `todo.js`, `remote.js`.
- Обновить `todo`, `todo-dedup`, `ext-bridge-remote-queue`,
  `ext-bridge-remote-stream`.

### Этап 6. Тонкий вход и роутер

- `messages.js` и `background/index.js`; `background.js` становится входом.
- Добавить тест бюджета: `background.js` не больше 30 строк, `background/*`
  без циклических импортов.
- Обновить `module-graph`, `feedback-ui-removed`, `local-config`,
  `messenger-qr-integration`, `offscreen-handshake`, `web-login`.

### Этап 7. Content-скрипты без зеркал

- Ввести сборку content-скриптов из ESM в классические бандлы (собственный
  сборщик на Node или esbuild, если доступен офлайн).
- Убрать зеркала из `content/todo.js` (строки 320-1097, 1423+), `content/cart.js`
  (guard) и сгенерированный `CFMOD_UI_RUNTIME` из `content/branding.js`.
- `manifest.json` подключает собранные бандлы; порядок остаётся прежним.
- Добавить тест: в `content/*.js` нет маркеров зеркал.

### Этап 8. Релиз 2.1.0

- Обновить `manifest.json` (`version`, `version_name`), `extension/docs/CHANGELOG.md`,
  `extension/docs/00_START_HERE.md`, `README.md`.
- Полный прогон §5, сборка и проверка CRX, запись размера, ZIP и SHA-256.
- Только после этого CRX 2.1.0 считается релизом новой архитектуры.

## 3.1. План развития 2.2 (ревью 2026-12-08)

Основание: код-ревью всего расширения. Восемь пунктов, каждый проверяется
тестом или скриптом; порядок — от дешёвых стражей к структурным правкам.

| № | Пункт | Что делаем | Проверка | Статус |
|---|---|---|---|---|
| 1 | Линтер | `extension/eslint.config.js` + `eslint`/`globals` в devDependencies; правила `no-redeclare`, `no-undef`, `no-dupe-keys`, `no-unused-vars`, `no-unreachable`; `npm run check` в корне зовёт линтер расширения | `npm run check` = 0 ошибок; дубль `openOrderTask` в `content/orders.js` больше не проходит | [x] |
| 2 | Разбиение `content/cart.js` | первый слой вынесен в `shared/cart-offers.js` (`categoryOf`/`matchesFilters`/`sortOffers`), собирается в `content/generated/cart-offers.js` и грузится до `cart.js`; состояние остаётся в ядре | `tests/cart-offers` проверяет чистые правила, старый тест `categoryOf` переведён на общий модуль | [x] |
| 3 | Реестр сообщений | `background/messages.js` проверяет домены до `switch`; первый домен — `background/handlers/todo.js` (11 сообщений `TODO_*`/remote). Остальные домены переносятся тем же способом | `tests/message-handlers`: домен отдаёт объект функций, дублей нет, в `messages.js` не осталось `case "TODO_` | [x] |
| 4 | Общие UI-хелперы | `shared/ui/bridge.js` (единый `send` с таймаутом и понятной ошибкой) и `shared/ui/dom.js` (`escapeHtml`, `spinnerNode`, `replayOpenAnim`), собираются в `content/generated/ui-dom.js` | grep: в `content/*.js` нет локальных копий; `content-no-mirrors` дополнен | [x] |
| 5 | Диагностика каналов | background пишет последнюю ошибку/время ответа по каналам `remote`, `courier`, `schedule`, `crmfix`; страница настроек показывает блок «Состояние каналов» с кнопкой обновления | тест на нормализацию `cfChannelStatus`; блок рендерится в `options.html` | [x] |
| 6 | Узкие разрешения | необязательные домены поставщиков переезжают в `optional_host_permissions`; при включении поставщика настройки просят доступ через `chrome.permissions.request` из жеста пользователя, статус показывается в UI | тест: у каждого домена поставщика есть разрешение (обязательное или необязательное); ручной сценарий: включение поставщика просит доступ | [x] |
| 7 | Кэш CrmFix | TTL-кэш в памяти воркера для `watchOrderStatuses`/`pushOrdersIndex` (30–60 с) с ключом по СЦ | тест `crmfix-cache.test.mjs`: попадание, истечение, сброс при смене СЦ | [x] |
| 8 | Manifest из списка | единый список content-скриптов в `scripts/build-content.mjs`, `manifest.content_scripts` собирается из него; ручные копии списка удалены | тест: `manifest.json` совпадает с генерацией; порядок бандлов сохранён | [x] |

Правило: пункт не считается сделанным без теста/скрипта и записи в
`JOURNAL.md`; релиз версии не поднимаем.

## 4. Судьба мертвых модулей

`shared/cart.js` и `shared/prices.js` не импортируются ни кодом, ни тестами.
Решение принимается на этапе 1: либо удалить, либо подключить и покрыть тестом.
`shared/suppliers.js` используется только `tests/parser-contract.test.mjs`;
после перевода теста на `modules/suppliers/index.js` фасад удаляется.

## 5. Проверки после каждого этапа

```powershell
cd extension; node --test tests/*.test.mjs
cd ..; npm test
npm run test:installer
npm run check
npm run web:build
node scripts/build-crx.mjs
node scripts/verify-crx.mjs
```

Дополнительно на этапах 6-7:

```powershell
node scripts/arch-report.mjs
```

`arch-report.mjs` печатает размер `background.js`, число файлов в
`background/`, число зеркал в content-скриптах и циклы импортов. Отчёт нужен,
чтобы релиз нельзя было снова объявить новым без фактического переноса.

## 6. Риски

| Риск | Мера |
|---|---|
| 24 теста читают `background.js` как текст или грузят его как модуль | обновлять тесты в том же этапе, где переносится код; не оставлять временных заглушек |
| Циклические импорты при переносе | выносить общие хелперы в `settings`/`crmfix-api` первыми; проверять скриптом |
| Потеря слушателей `chrome.*` при переносе | все подписки остаются в `background/index.js`, домены экспортируют функции |
| Порядок загрузки content-скриптов | бандлы собираются в том же порядке, что и сейчас в `manifest.json`; тест на порядок |
| MV3-воркер останавливается между вызовами | никакого `top-level await`; состояние только в `chrome.storage.local` |
