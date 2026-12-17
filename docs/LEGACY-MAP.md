# Карта зависимостей перед удалением старой реализации

> Исторический документ. `server-main/` и `admin-web/` удалены как неиспользуемые; ссылки на них ниже оставлены для истории.

Дата: 2026-12-04. Составлена до любых удалений. Проверки CRX 2.0.1 выполнены и записаны в §7.

## 1. Что считается старой реализацией

Старая административная часть была Flask-приложением: `backend/run_app.py`,
`backend/app/config.py`, шаблоны и статика админки. На этой машине её нет:

- поиск `run_app.py` по `C:\` не дал файлов;
- поиск каталога `backend` по профилю пользователя не дал результатов;
- в `cfmod/` каталога `backend/` нет;
- в архиве `C:\Users\щ\Downloads\cfmod-local.rar` (снимок от 2026-12-04 05:40)
  каталога `backend/` тоже нет.

Вывод: удалять нечего. Новая реализация уже находится в `server-main/` и
`admin-web/`. От старой реализации остались только совместимые точки и
устаревшие упоминания:

| Остаток | Где | Что это | Можно ли удалять |
|---|---|---|---|
| Legacy-канал расширения | `server-main/src/api.js`, порт 8000 | Новый сервер, а не Flask. Обслуживает `/api/v1/stats/events`, `/api/v1/feedback/submit`, `/api/v1/broadcasts` | Нет: на него завязан `extension/shared/backend-client.js` |
| Комментарии про Flask | `extension/shared/backend-client.js:6,23` | Ссылки на `backend/run_app.py` и `backend/app/config.py` | Да, это только текст |
| Документация про Flask | `extension/README.md:388-395,530` | Инструкция запускать `python run_app.py` | Да, это только текст |
| Ссылка на старый продукт | `extension/shared/endpoints.js:4-5` | Указывает на `cfmod-admin/src/server/constants.js` | Да, источник истины теперь `server-main/src/constants.js` |
| Монолитные content-скрипты | `extension/content/*.js` | Текущий рабочий код расширения, не Flask | Нет до завершения рефакторинга |

## 2. Что удалять нельзя

| Путь | Почему нельзя |
|---|---|
| `server-main/` | Новая административная часть: legacy-канал, API main, админ-API, тесты |
| `admin-web/` | Новый интерфейс админки, обращается только к относительному `/api` |
| `src/`, `web/` | Локальный продукт: API 8100, веб-хост 8080, React-планер |
| `extension/` | Исходники действующего CRX 2.0.1: `background.js`, content-скрипты, модули, тесты |
| `extension-signing-key.pem`, `extension-signing-key.pub` | Ключ подписи. Смена ключа меняет ID расширения |
| `crmfix-extension.crx` | Собранный и проверенный релиз 2.0.1 |
| `installer/`, `install.ps1`, `install.sh`, `tray.ps1` | Штатная установка, распаковка CRX, туннели, трей |
| `test/`, `test-installer/`, `scripts/` | Тесты и сборочные проверки. Удаление ломает доказательство готовности |
| `package.json`, `package-lock.json` | Точки входа `npm test`, `npm run main`, `npm run admin:build` |
| `data/`, `.installer-cache/`, `node_modules/`, `web/dist/`, `admin-web/dist/` | Локальные и сгенерированные артефакты, не исходники |

## 3. Точки входа расширения

| Вход | Файл | Тип |
|---|---|---|
| Service worker | `extension/background.js` | ES-модуль |
| Content для всех страниц CrmFix | `content/crmfix.js`, `content/panel.js`, `content/branding.js`, `content/messenger-qr.js`, `content/adverts.js`, `content/cart.js`, `content/todo.js`, `content/cfmod-settings.js`, `content/reconcile-ui.js` плюс общие `shared/messenger-qr/*`, `shared/ui/launcher.js`, `shared/ui/todo-stats.js`, `shared/ui/toast.js`, `shared/adverts/index.js` | Классические скрипты, без `import` |
| Content для `/orders*` | `content/orders.js`, `content/service-centers.js`, `shared/parts-filters.js` плюс общий набор выше | Классические скрипты, без `import` |
| Страница настроек | `options.html` -> `options.js` | Классический скрипт |
| Offscreen-документ | `offscreen.html` -> `offscreen.js`, `shared/messenger-qr/*` | ES-модуль |

`background.js` импортирует 22 модуля: ядро (`core/*`), модули (`modules/*`),
поставщиков, `shared/backend-client.js`, `shared/endpoints.js`, `shared/local-config.js`,
`shared/order-automation.js`, `shared/order-options.js`, `shared/reconcile.js`,
`shared/supplier-catalog.js`, `shared/supplier-tabs.js`, `shared/todo/*`,
`shared/updates/index.js`, `shared/web-login.js`.

## 4. Старые и дублирующие участки внутри расширения

Это не Flask, но именно эти участки описывают как "старую реализацию" при
рефакторинге. Удалять их можно только после замены, иначе CRX перестанет работать.

| Участок | Размер | Дублирует | Кто использует | Условие удаления |
|---|---|---|---|---|
| `extension/background.js` | 211.6 КБ | Ничего, это монолит | Service worker, 22 импорта | Разложить на `settings`, `sync`, `updates`, `suppliers-host` и перевести тесты на новые файлы |
| `content/todo.js`, строки 320-1097 | около 70 КБ | `shared/todo/tasks.js`, `fuzzy.js`, `filters.js`, `plan.js`, `plan-entries.js`, `overdue.js` | Классический content script | Дать content-скриптам сборку или динамический импорт, затем убрать зеркала |
| `content/todo.js`, строка 1423 и далее | около 20 КБ | `shared/todo/remote-client.js` | Классический content script | То же |
| `content/cart.js`, строка 3 | небольшой guard | `shared/ui/launcher.js` | Классический content script | То же |
| `content/branding.js`, строки 20-434 | около 28 КБ | Сгенерированный блок `CFMOD_UI_RUNTIME` из `shared/ui/styles.js` | Все content-скрипты через `window.__cfUi` | Заменить генератор на общий runtime-файл, который грузится из `manifest.json` |
| `shared/cart.js` | 63 строки | Нет | Никто: нет импортов и тестов | Удалить, если модуль не нужен для будущей агрегации корзин |
| `shared/prices.js` | 117 строк | Нет | Никто: нет импортов и тестов | Удалить, если модуль не нужен для будущего прайс-модуля |
| `shared/suppliers.js` | фасад | `modules/suppliers/index.js` | Только `tests/parser-contract.test.mjs` | Удалить после перевода теста на `modules/suppliers/index.js` |
| `shared/ui/sync-runtime.js` | генератор | `content/branding.js` | Ручной запуск, не runtime | Оставить до замены генерации runtime |

Примечание: `shared/todo/filters.js`, `overdue.js` и `validation.js` не являются
мертвыми. Они реэкспортируются через `shared/todo/index.js`, который импортирует
`background.js`, поэтому входят в граф service worker.

## 5. Совместимость, которую нельзя ломать

| Контракт | Значение | Кто зависит |
|---|---|---|
| Legacy-канал | `http://127.0.0.1:8000` | `extension/shared/backend-client.js`, `server-main/src/api.js` |
| Legacy-маршруты | `/api/v1/stats/events`, `/api/v1/feedback/submit`, `/api/v1/broadcasts` | `backend-client.js` |
| JWT | HS256, payload `install_id`, секрет по умолчанию `change-me-plugin-secret` | `backend-client.js`, `server-main/src/auth.js` |
| API main | `http://127.0.0.1:8200` | `src/main-client.js`, `src/outbox.js`, `server-main/src/api.js` |
| Заголовки main | `X-Device-Id`, `X-Extension-Version` | Манифест, ingest, ack |
| Локальный API | `http://127.0.0.1:8100` | `extension/shared/endpoints.js`, локальный сервер `src/` |
| Локальный веб | `http://127.0.0.1:8080` | Веб-клиент `web/` |
| Админка | `http://127.0.0.1:8300` | `admin-web/` |
| Хранилище расширения | Плоские ключи `settings`, `todoState`, `install_id` и другие | `core/storage.js` с `legacyKeys` |

## 6. Связи между зонами

- `extension/` -> legacy `8000`: телеметрия, обратная связь, рассылки.
- `extension/` -> main `8200`: манифест, ingest, ack, релизы.
- `extension/` -> local `8100`: QR-вход, обновления, синхронизация задач.
- `src/` -> main `8200`: опрос манифеста и outbox, только при `CFMOD_MAIN_POLL=1`
  и `CFMOD_OUTBOX=1`.
- `admin-web/` -> main `8300`: только относительный `/api`, токен админки.
- `server-main/` -> `admin-web/dist`: статика админки; без сборки отдаёт 503,
  API продолжает работать.
- `installer/` -> `crmfix-extension.crx`: распаковка, запись
  `shared/local-web-url.json`, запуск локальных сервисов.

## 7. Проверка CRX 2.0.1

Все команды выполнены 2026-12-04 после составления карты.

| Проверка | Команда | Результат |
|---|---|---|
| Тесты расширения | `cd extension; node --test tests/*.test.mjs` | 484 из 484 |
| Тесты локального сервера | `npm test` | 56 из 56 |
| Тесты сервера main | `npm run test:main` | 28 из 28 |
| Тесты инсталлятора | `npm run test:installer` | 94 из 94 |
| Синтаксис | `npm run check` | 59 файлов, 0 ошибок |
| Веб-сборка | `npm run web:build` | успешно, 59 модулей |
| Сборка админки | `npm run admin:build` | успешно, 39 модулей |
| CRX | `node scripts/verify-crx.mjs` | подпись верна, 157 файлов, версия 2.0.1 |

Параметры CRX: файл `crmfix-extension.crx` 680898 байт, ZIP 680305 байт,
SHA-256 `357b96bdfaf826e996124ac5517bd2380e42f9cf58f8d68bc2f21052447b9598`,
ID `dc79c53c1f3f12aee2003df0e33cc598`.

## 8. Порядок удаления

1. [x] Обновить только текст: убрать из `extension/README.md` и
   `extension/shared/backend-client.js` упоминания `backend/run_app.py`,
   `backend/app/config.py` и `python run_app.py`. Поведение не меняется.
2. [x] Обновить `extension/shared/endpoints.js`: источник истины теперь
   `server-main/src/constants.js`, а не `cfmod-admin/src/server/constants.js`.
3. Решить судьбу `shared/cart.js` и `shared/prices.js`: если они не нужны,
   удалить вместе с упоминаниями в `extension/README.md`; если нужны, добавить
   импорт и тест, иначе они остаются мертвым кодом.
4. Удалять зеркала в `content/todo.js` и `content/cart.js` только после того,
   как content-скрипты получат способ импортировать общие модули. До этого
   удаление ломает расширение.
5. После каждого шага повторять §7 полностью и обновлять `JOURNAL.md`.

Шаги 1-2 выполнены 2026-12-04: после правок текста CRX пересобран и проверен
заново (680898 байт, ZIP 680305 байт). Шаги 3-5 требуют отдельного решения:
без него удаление либо убирает нужный задел, либо ломает CRX.
