# PARSER_CONTRACT — контракт парсера

Полное описание интерфейса модуля парсера, конверта результата, нормализованных форм, флагов возможностей и кодов ошибок.

> Старые документы `PLUGIN.md` и `PARSERS.md` удалены. Настоящий комплект полностью заменяет их.

## 1. Назначение контракта

Модуль парсера — единственное место, где находится код конкретного сайта поставщика. Все остальные слои работают с одинаковым интерфейсом и одинаковыми форматами данных. Это позволяет заменить поставщика, не меняя UI, протокол сообщений и логику сверки.

- Модули находятся в `modules/suppliers/parsers/`, по одному на поставщика.
- Состав автозагрузки задаёт `modules/suppliers/manifest.js`; `modules/suppliers/loader.js` проверяет контракт каждого модуля и изолирует ошибки через реестр.
- Код ядра и модулей описан в [MODULES.md](MODULES.md).
- Вызовы из offscreen идут через `callParser()`.
- Привилегированные операции (вкладки, scripting) идут через `callParserHost()` только из background.
- Детали протоколов конкретных поставщиков описаны в [SUPPLIERS.md](SUPPLIERS.md).

## 2. Default export модуля

Каждый модуль default-экспортирует объект ровно со следующими полями:

```js
// modules/suppliers/parsers/newshop.js
export default {
  key: "newshop",                 // стабильный идентификатор, используется в сообщениях
  label: "Новый магазин",          // подпись в интерфейсе
  crmfixName: "Новый магазин",     // подпись поставщика в CrmFix
  origin: "https://newshop.ru",   // базовый адрес сайта

  capabilities: {
    orders: true,
    offers: true,
    cart: true,
    warehouses: false,
    autoPlaceOrder: false
  },

  auth: {
    isAuthorized: checkAuth       // ctx → Auth
  },
  orders: {
    list: listOrders              // ctx, args → Order[]
  },
  offers: {
    search: searchOffers          // ctx, args → Offer[]
  },
  cart: {
    get: getCart,                 // ctx → Cart
    add: addItem,                 // ctx, args → Mutation
    remove: removeItem,           // ctx, args → Mutation
    setQty: setQty                // ctx, args → Mutation
  },
  warehouses: {
    list: listWarehouses,         // ctx → WarehouseList
    set: setWarehouse             // ctx, args → Mutation (если сайт даёт API выбора)
  },
  checkout: {
    url: (ctx) => `${ctx.origin}/order/`   // ctx → строка URL
  }
};
```

| Поле | Тип | Обязательность | Назначение |
|---|---|---|---|
| `key` | string | обязательно | совпадает с именем в настройках `supplierLinks[].parser` |
| `label` | string | обязательно | отображаемое название |
| `crmfixName` | string | обязательно | имя для сопоставления с поставщиком CrmFix |
| `origin` | string | обязательно | базовый origin; конкретные адреса собираются от него |
| `capabilities` | object | обязательно | флаги из §5 |
| `auth` | object | обязательно | `isAuthorized` |
| `orders` | object | обязательно | `list` |
| `offers` | object | обязательно | `search` |
| `cart` | object | обязательно | `get`; `add/remove/setQty` или флаг `cart.host` |
| `warehouses` | object | обязательно | `list`; `set` или флаг `warehouses.hostSet` |
| `checkout` | object | обязательно | `url`, даже если оформление ручное |

Отсутствующий метод не должен вызываться: вызывающая сторона проверяет `capabilities` перед вызовом. Если метод всё же вызван, `callParser()` возвращает `{ok:false, code:"UNSUPPORTED_METHOD"}`; это же проверяется контрактным тестом.

### 2.1 Host-методы

Часть операций физически выполняется через вкладку сайта, а не через `fetch` в offscreen. Такой метод можно не реализовывать функцией, а объявить флагом:

```js
// mlservice: корзина и склад живут в localStorage вкладки
export default {
  // ...
  cart: { get: getCart, host: true },
  warehouses: { list: listWarehouses, hostSet: true }
};
```

| Группа | Флаг | Что означает |
|---|---|---|
| `cart` | `cart.host: true` | `add/remove/setQty` выполняет `callParserHost()` через вкладку |
| `warehouses` | `warehouses.hostSet: true` | `set` выполняет `callParserHost()` через вкладку |

Валидатор `loader.js` принимает метод, если он есть функцией **или** у группы стоит соответствующий флаг. `cart.get`, `warehouses.list`, `auth.isAuthorized`, `orders.list`, `offers.search` и `checkout.url` остаются обязательными функциями для всех парсеров.

## 3. Пути и вызовы

Путь — строка вида `group.method`, где `group` — одно из полей экспорта, `method` — функция внутри группы.

| Путь | Вход | Возвращаемые данные |
|---|---|---|
| `auth.isAuthorized` | ctx | `Auth` |
| `orders.list` | ctx | `{orders: Order[], skipped: []}`; `cutoffMs` берётся из ctx (по умолчанию 16 дней) |
| `offers.search` | ctx, args `{query}` | `Offer[]` |
| `cart.get` | ctx | `Cart` |
| `cart.add` | ctx, args `{offer}` | `Mutation` |
| `cart.remove` | ctx, args `{offer}` | `Mutation` |
| `cart.setQty` | ctx, args `{offer, qty}` | `Mutation` |
| `warehouses.list` | ctx | `WarehouseList` |
| `warehouses.set` | ctx, args `{warehouseId,warehouseName}` | `Mutation` |
| `checkout.url` | ctx | строка URL внутри `data` |
| `checkout.prepare` | ctx | `Mutation`; подготовка корзины Moba |
| `checkout.place` | ctx, args `{cart,options,context}` | `Checkout`; host-метод у парсеров с авто-submit |
| `checkout.open` | ctx | `Checkout`; всегда host-метод, открывает страницу ручного оформления |

`ctx` — среда вызова (`origin`, `label`, выбранный склад, признаки сессии). `args` — параметры операции (запрос, предложение, количество). Не подменять одно другим: `ctx` формирует background по настройкам поставщика, `args` приходит от UI.

### 3.1 Универсальный вызов

```js
const res = await callParser("moba", "cart.setQty",
  { origin: "https://novosibirsk.moba.ru", label: "Моба" },
  { offer, qty: 3 }
);

// res всегда один из двух видов:
// { ok: true,  data: <нормализованные данные>, meta?: {...} }
// { ok: false, error: "…", code?: "…" }
```

`callParser(parser, path, ctx, args)` **никогда не выбрасывает исключение**. Любой thrown error внутри парсера, сетевая ошибка, таймаут или ошибка разбора превращаются в `{ok:false,error,code?}`. Это единственный способ обработки ошибок для вызывающих сторон: проверять `try/catch` вокруг `callParser()` не нужно.

`callParserHost()` — тот же конверт и та же сигнатура, но реализация доступна только в background и предназначена для операций с `chrome.tabs` / `chrome.scripting`. Вызов `callParserHost()` из content или offscreen невозможен.

| Аспект | `callParser()` | `callParserHost()` |
|---|---|---|
| Где вызывается | offscreen (через `PARSER_CALL`) | только background |
| Доступ к API | `fetch`, `DOMParser`, cookie сайта | `chrome.tabs`, `chrome.scripting`, скрытые вкладки |
| Ошибки | конверт, без throw | конверт, без throw |
| Примеры | `offers.search`, `cart.get`, `orders.list` | чтение `localStorage` сайта через скрытую вкладку, открытие `checkout.url()` |

## 4. Конверт результата

| Поле | Тип | Когда присутствует | Назначение |
|---|---|---|---|
| `ok` | boolean | всегда | признак успеха |
| `data` | any | при `ok:true` | нормализованные данные нужной формы |
| `meta` | object | опционально | диагностика: парсер, длительность, число страниц, предупреждения |
| `error` | string | при `ok:false` | читаемое сообщение; без токенов, паролей и данных заказа |
| `code` | string | опционально | машинный код из §7 |

Правила:

- Пустой результат — это `ok:true` с пустым массивом/объектом, а не ошибка.
- Частичный отказ (один источник из нескольких недоступен) не должен портить остальные ответы: background собирает сводку с ошибкой конкретного парсера, сохраняя прежнюю форму ответа UI.
- В `error` не попадают токены, пароли, номера заказов и позиции корзины; внутренний регламент не публикуется, публичные правила — в [MESSAGE_PROTOCOL.md](MESSAGE_PROTOCOL.md).

## 5. Флаги возможностей

| Флаг | Даёт | Потребитель | Если `false` |
|---|---|---|---|
| `orders` | `orders.list` | сверка в background | парсер не участвует в сборе заказов |
| `offers` | `offers.search` | поиск деталей, инъекция цен | поиск по этому парсеру не выполняется |
| `cart` | `cart.get/add/remove/setQty` | корзина и счётчик в UI | раздел корзины для парсера недоступен |
| `warehouses` | `warehouses.list/set` | выбор склада | список складов не запрашивается |
| `autoPlaceOrder` | программное оформление парсером | `ORDER_PLACE` | см. ниже |

**Автологин удалён (1.0.5.0).** Флага `autoLogin` и метода `auth.login` в контракте больше нет: сайты с антиботом не дают логиниться программно, а хранение паролей — лишний риск. Сессию поддерживает удержание вкладок: background открывает вкладки поставщиков, закрывает дубли, группирует их и перезагружает только неактивные, чтобы сайт сам продлил сессию (см. [ARCHITECTURE.md](ARCHITECTURE.md) §5.4). Вход на сайт выполняет пользователь вручную; парсер отдаёт только `auth.isAuthorized`.

**Оформление заказа.** Двойное подтверждение требуется всегда, независимо от флага.

- `autoPlaceOrder: true` — после второго подтверждения background вызывает метод оформления парсера.
- `autoPlaceOrder: false` — background после второго подтверждения открывает `checkout.url()` в новой вкладке; заказ завершает пользователь на сайте поставщика. Никакого авто-submit'а.
- Автоматическая отправка заказа без подтверждения запрещена.

## 6. Нормализованные формы

| Форма | Поля | Источник |
|---|---|---|
| `Order` | `id`, `number`, `date`, `status`, `cancelled`, `items: [{name,qty,price}]`, `source` | `orders.list` |
| `Offer` | `id`, `productId`, `name`, `article`, `price`, `href`, `image`, `available`, `stock`, `maxQty`, `source` | `offers.search` |
| `CartItem` | все поля `Offer` + `cartItemId`, `qty`, `warehouseId?`, `warehouseName?` | `cart.get` |
| `Cart` | `items: CartItem[]`, `total`, `context` | `cart.get` |
| `WarehouseList` | `warehouses: [{id,name,address,current}]`, `currentId`, `note` | `warehouses.list` |
| `Auth` | `authorized`, `error?` | `auth.isAuthorized` |
| `Mutation` | `ok`, `qty?`, `cartItemId?`, `error?` | `cart.*`, `warehouses.set`, `checkout.prepare` |
| `Checkout` | `ok`, `url?`, `message?`, `error?` | `checkout.url`, `checkout.place`, `checkout.open` |

Правила нормализации:

1. `source` — всегда `parser.key`. Если сайт не даёт `id`, подставляется стабильный составной идентификатор на основе `productId`/`article`.
2. `price` — число. Цена `0` означает, что предложение отбрасывается.
3. `stock` — число или `null`, если сайт не отдаёт остаток. `maxQty` — целое число; предел счётчика = `min(maxQty, stock)`, если оба известны; неизвестный остаток UI трактует как 99.
4. `available` — булево значение. `available:false` или `stock:0` запрещает добавление в корзину.
5. `date` в `Order` — строка `dd.MM.yyyy` (нормализатор приводит к этому виду); фильтрацию по `cutoffMs` делает парсер. Легаси-поле `num` сохраняется для `reconcile.js` и логов.
6. `cancelled: true` — заказ исключается из сверки.
7. `href` и `image` — абсолютные URL.
8. `context` в `Cart` содержит выбранный склад и город, если они влияют на остатки.

Примеры:

```js
// Order
{ id: "pd-12345", number: "12345", date: "2026-11-18T10:00:00Z",
  status: "выполнен", cancelled: false,
  items: [{ name: "Аккумулятор", qty: 2, price: 3490 }], source: "partsdirect" }

// Offer
{ id: "3820", productId: "3820", name: "Винты для телефона", article: "SCR-PN-143",
  price: 105, href: "https://…/catalog/…/", image: "https://…/img.jpg",
  available: true, stock: 2, maxQty: 2, source: "moba" }

// WarehouseList
{ warehouses: [{ id: "6376", name: "Блюхера, 20", address: "Блюхера, 20", current: true }],
  currentId: "6376", note: "Остатки зависят от выбранного города" }
```

## 7. Коды ошибок

Коды, которые гарантированно возвращает диспетчер (`modules/suppliers/index.js`):

| Код | Когда возвращается | Что делает вызывающая сторона |
|---|---|---|
| `UNKNOWN_PARSER` | ключ не зарегистрирован | показать сообщение, не повторять |
| `UNKNOWN_METHOD` | нет такого `group.method` | ошибка интеграции, записать в журнал |
| `UNSUPPORTED_METHOD` | метод отсутствует у парсера | скрыть функцию в UI |
| `PARSER_ERROR` | исключение внутри обычного метода | показать `error`; повтор только для чтения |
| `NOT_A_HOST_METHOD` | `callParserHost()` вызван для обычного метода | ошибка интеграции |
| `UNKNOWN_HOST_METHOD` | неизвестный host-путь | ошибка интеграции |
| `HOST_ERROR` | исключение внутри host-метода | показать `error`, повтор не помогает |
| `OFFSCREEN_ERROR` | сбой доставки ответа из offscreen | повтор только для чтения по [MESSAGE_PROTOCOL.md](MESSAGE_PROTOCOL.md) |

Парсеры могут добавлять собственные коды (`AUTH_REQUIRED`, `SESSION_EXPIRED`, `BLOCKED`, `NOT_FOUND`, `OUT_OF_STOCK`, `NETWORK_ERROR`, `PARSE_ERROR`, `TIMEOUT`) в `error` как текст; единого формата для них нет, поэтому вызывающая сторона полагается на `ok` и `error`, а не на наличие конкретного кода. Контракт требует только присутствия `ok` и одного из `data`/`error`.

## 8. Как добавить парсер — 5 шагов

- [ ] **Шаг 1. Изучить сайт.** Зафиксировать URL поиска, корзины, заказов; понять, где хранится остаток (JSON, текст карточки или только boolean) и нужны ли cookie. Логин не автоматизируется: проверяется только `auth.isAuthorized`.
- [ ] **Шаг 2. Создать модуль.** Default export со всеми полями из §2. Не хардкодить `origin`: он приходит в `ctx`.
- [ ] **Шаг 3. Нормализовать.** Вернуть формы §6; убедиться, что `callParser()` не выбрасывает исключения и пустой результат не выглядит ошибкой.
- [ ] **Шаг 4. Зарегистрировать.** Добавить файл `parsers/<key>.js` в `modules/suppliers/manifest.js`, указать `host_permissions` для всех доменов (включая `www.` и редиректы), проверить, что настройки пользователя не сбрасываются. Реестр сам проверит контракт; ошибка модуля не ломает остальные парсеры.
- [ ] **Шаг 5. Проверить.** Вызвать каждый путь через `PARSER_CALL`, проверить поиск → остаток → `cart.setQty` → удаление → `checkout.url()`, а также отсутствие CRM-данных в телеметрии.

Подробный чек-лист — в [EXTENDING.md](EXTENDING.md), готовые поставщики — в [SUPPLIERS.md](SUPPLIERS.md).

## 9. Запреты для модуля парсера

- Не читать `chrome.storage.local`, не отправлять сообщения, не обращаться к DOM страницы CrmFix.
- Не хранить и не логировать логины, пароли и токены; автологин не реализуется.
- Не обходить капчу и 2FA: только вернуть `BLOCKED`.
- Не оформлять заказ без двойного подтверждения.
- Не отправлять в бэкенд данные заказов, клиентов и цен: только счётчики и флаги; внутренний регламент не публикуется, публичные границы — в [MESSAGE_PROTOCOL.md](MESSAGE_PROTOCOL.md).

## Связанные документы

- [ARCHITECTURE.md](ARCHITECTURE.md) — где выполняется парсер.
- [MODULES.md](MODULES.md) — ядро, автозагрузка и изоляция модулей.
- [MESSAGE_PROTOCOL.md](MESSAGE_PROTOCOL.md) — как `PARSER_CALL` проходит между слоями.
- [SUPPLIERS.md](SUPPLIERS.md) — реализация контракта у каждого поставщика.
- [EXTENDING.md](EXTENDING.md) — чек-лист сдачи изменений.
