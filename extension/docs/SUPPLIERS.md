# SUPPLIERS — поставщики и их протоколы

Четыре поставщика реализуют один и тот же интерфейс из [PARSER_CONTRACT.md](PARSER_CONTRACT.md). Ниже — как именно это выглядит для каждого модуля, а в приложениях собраны raw-адреса и селекторы, которые меняются чаще всего.

> Старые документы `PLUGIN.md` и `PARSERS.md` удалены. Настоящий комплект полностью заменяет их: протоколы перенесены сюда и привязаны к интерфейсу парсера.

## 1. Общая рамка

| Поставщик | `key` | `origin` | Домен в `host_permissions` |
|---|---|---|---|
| Моба | `moba` | `https://novosibirsk.moba.ru` | `https://*.moba.ru/*` |
| Либерти | `liberti` | `https://liberti.ru` | `https://liberti.ru/*`, `https://*.liberti.ru/*` |
| PartsDirect | `partsdirect` | `https://www.partsdirect.ru` | `https://www.partsdirect.ru/*`, `https://partsdirect.ru/*` |
| ML Service / MOS-LCD | `mlservice` | `https://mlservice.pro` | `https://mlservice.pro/*`, `https://*.mlservice.pro/*` |

### 1.1 Флаги возможностей

| Поставщик | `orders` | `offers` | `cart` | `warehouses` | `autoPlaceOrder` |
|---|---|---|---|---|---|
| `moba` | ✓ | ✓ | ✓ | ✓ (`list` + `set`) | ✓ — `POST /api/order` после двойного подтверждения |
| `liberti` | ✓ | ✓ | ✓ | ✓ (`list`, без API выбора) | ✓ — submit формы в скрытой вкладке после двойного подтверждения |
| `partsdirect` | ✓ | ✓ | ✓ | ✓ (`list`, выбор города только на сайте) | ✗ — открыть `checkout.url()` вручную после двойного подтверждения |
| `mlservice` | ✓ | ✓ | ✓ | ✓ (`list`, выбор через `localStorage` сайта) | ✓ — `POST /api/orders` после двойного подтверждения |

`autoPlaceOrder:false` у PartsDirect означает: background после второго подтверждения открывает `{origin}/order/` в новой вкладке. Заказ завершает пользователь. Авто-submit запрещён.

Флага `autoLogin` нет: автологин удалён. Сессию поддерживает удержание вкладок — background открывает и закрепляет вкладки поставщиков и перезагружает только неактивные ([ARCHITECTURE.md](ARCHITECTURE.md) §5.4). Вход выполняет пользователь вручную, пароли не хранятся.

### 1.2 Соответствие путей и выполнение

| Путь | Где выполняется | Host-метод |
|---|---|---|
| `auth.isAuthorized` | offscreen | — |
| `orders.list` | offscreen | — |
| `offers.search` | offscreen | — |
| `cart.get` | offscreen | для `mlservice` — чтение `localStorage` через скрытую вкладку (`callParserHost()`) |
| `cart.add/remove/setQty` | offscreen | для `mlservice` — запись `localStorage` через скрытую вкладку (`callParserHost()`) |
| `warehouses.list` | offscreen | — |
| `warehouses.set` | offscreen | у `liberti`/`partsdirect` отсутствует, сохраняется только настройка |
| `checkout.url` | background, строка из парсера | открытие вкладки — host-операция |
| `checkout.prepare` | offscreen | подготовка корзины Moba перед оформлением |
| `checkout.place` | background, если парсер умеет авто-submit | у `moba`/`liberti`/`mlservice` — отправка формы/API |
| `checkout.open` | background | всегда host-метод; для `partsdirect` открывает `/order/` вручную |

При добавлении поставщика **нельзя** добавлять новую команду в offscreen: все вызовы идут через `PARSER_CALL`.

## 2. Моба (`moba`)

**Модель.** JSON API + HTML-каталог. В search-ответе часть полей приходит JSON-строками, а не объектами.

| Путь | Что делает парсер |
|---|---|
| `orders.list` | читает список заказов, фильтрует по `cutoffMs`, отбрасывает отменённые |
| `offers.search` | GET каталога, достаёт inline JSON по маркеру `payload: {"products"`; остаток из `basket` и `meta` |
| `cart.get` | GET `/api/cart`, позиции в `cartProducts`, название в `title` |
| `cart.add` | POST `/api/cart/items`, всегда 1 шт.; если нужен `qty > 1`, делает второй запрос `setQty` |
| `cart.setQty` | POST `/api/cart/items/quantity` с `quantity`, `productId`, `basketItemId` |
| `cart.remove` | POST `/api/cart/items/remove` |
| `warehouses.list/set` | города → магазины → выбор магазина в сессии |
| `checkout.url` | `{origin}/order/` (используется при ручном сценарии) |
| оформление | `POST /api/order` после двойного подтверждения |

**Нормализация.** `basket` и `meta` — строки JSON: их разбирают перед чтением `in_stock`, `max`, `discountPrice`. Предел счётчика = `min(max, in_stock)`. `price` = `discountPrice`, если он есть, иначе `price`. `image` собирается абсолютным URL через `imageOf()`.

**Нюансы.** `/api/cart/update` не меняет количество — он включает чекбоксы «готов к заказу»; без него кнопка оформления на сайте неактивна. Конфиг полей заказа берётся из публичного бандла (`FB_MOBA.modules.order`) или `POST /api/order/sync {promo:""}`. Один парсер может обслуживать несколько аккаунтов — `origin` всегда приходит в `ctx`.

### Приложение A. Moba: адреса и разметка (нестабильные детали)

| Назначение | Значение |
|---|---|
| Поиск | `GET /catalog/?q=…`, inline JSON по маркеру `payload: {"products"` (разбор начинать с открывающей скобки) |
| Поля товара | `id`, `article`, `name`, `price`, `discountPrice`, `link`, `meta` (JSON-строка), `basket` (JSON-строка) |
| Корзина | `GET /api/cart`, массив `cartProducts` |
| Добавить | `POST /api/cart/items {productId}` |
| Количество | `POST /api/cart/items/quantity {quantity, productId, basketItemId}` |
| Удалить | `POST /api/cart/items/remove {productId, basketItemId}` |
| Готов к заказу | `POST /api/cart/update {data:[{basketItemId, quantity}]}` |
| Заказ | `POST /api/order/sync {promo:""}` (конфиг), затем `POST /api/order` |
| Города/склады | `GET /api/cities`, `GET /api/stores?city_id=717`, `POST /api/choose-store {store_id, city_id}` |
| Пример складов | Новосибирск: `6374` «Мичурина,10/1», `6376` «Блюхера, 20» |

## 3. Либерти (`liberti`)

**Модель.** HTML-страницы Bitrix, корзина с сессией `bitrix_sessid`.

| Путь | Что делает парсер |
|---|---|
| `orders.list` | HTML-список заказов за период, детали по ссылке |
| `offers.search` | GET `/search/?q=…`, карточки `.product-list-item[data-id]` |
| `cart.get` | GET `/personal/cart/`, id строки — `data-id` у `.basket-item`, цена в `[data-var='price']` |
| `cart.add` | POST `/local/public/basket.php`, `method=add`, `id`, `quantity` из `offer.qty`, `sessid` |
| `cart.setQty` | POST `/local/public/basket.php`, `method=changeQuantity`, `itemId`, `quantity`, `ajax=Y`, `sessid` |
| `cart.remove` | POST `/local/public/basket.php`, `method=delete`, `itemId`, `ajax=Y`, `sessid` |
| `warehouses.list` | текущий склад читается из `.store-manager__store`; API выбора нет |
| `warehouses.set` | отсутствует; выбор сохраняется только в настройках расширения |
| `checkout.url` | `{origin}/personal/order/make/` |
| оформление | submit формы в скрытой вкладке после двойного подтверждения |

**Нормализация.** `stock` и `maxQty` из текста availability-блока regex `В наличии\s+(\d+)\s*шт`; `href` — абсолютный; `image` — первый `img` карточки. В корзине предел — `data-max`.

**Нюансы.** `bitrix_sessid` берётся из HTML `/personal/cart/`. Протокол корзины подсмотрен в `build/basket.js` сайта. Стабильного API выбора склада нет.

### Приложение B. Либерти: селекторы и параметры (нестабильные детали)

| Назначение | Значение |
|---|---|
| Поиск | `GET /search/?q=…` |
| Карточка | `.product-list-item[data-id]` |
| Название | `.product-list-item__name-link` |
| Артикул | `.product-list-item__article` |
| Цена | `.product-list-item__price-value` |
| Остаток | `.product-list-item__availability`, пример: «В наличии 4 шт. Доступен в 3 пунктах выдачи» |
| Корзина | `GET /personal/cart/`, `.basket-item[data-id]`, `[data-var='price']`, `data-max` |
| Все мутации | `POST /local/public/basket.php` (urlencoded, `sessid`) |
| method=`add` | `id` товара, `quantity` |
| method=`changeQuantity` | `itemId` строки корзины, `quantity`, `ajax=Y` |
| method=`delete` | `itemId` строки корзины, `ajax=Y` |
| Склад | текст `.store-manager__store` |
| Оформление | `/personal/order/make/` |

## 4. PartsDirect (`partsdirect`)

**Модель.** Bitrix с кастомной корзиной. Ключевая особенность: **остатки зависят от города** (куки `current_region` / `current_location`). Один и тот же товар может быть в наличии в одном городе и отсутствовать в другом. Поэтому парсер читает живой HTML с cookie пользователя, а не «голый» HTTP-ответ.

| Путь | Что делает парсер |
|---|---|
| `orders.list` | `GET /personal/orders/?filter_history=Y` с пагинацией `PAGEN_1`, детали `/personal/orders/<id>/` |
| `offers.search` | живой HTML `GET /catalog/?q=…`, остаток из текста и `data-max-quantity` |
| `cart.get` | HTML `/basket/` плюс серверный JSON `/ajax/partsdirect_basket.php` для сверки |
| `cart.add` | `POST /ajax/item.php` с `quantity` сразу; при расхождении — дополнительный update |
| `cart.setQty` | `POST /ajax/item.php?update_basket_id=<basketId>&quantity=N` |
| `cart.remove` | `POST /ajax/item.php?delete_basket_id=<basketId>` |
| `warehouses.list` | города через `aspro:regionality.list.max`, флаг `CURRENT` |
| `warehouses.set` | отсутствует: город меняется на сайте |
| `checkout.url` | `{origin}/order/` |
| оформление | `autoPlaceOrder:false`: background открывает URL после двойного подтверждения, без авто-submit |

**Нормализация.**

- цена — первая (розничная) цена в карточке; вторая цена — оптовая, не берётся;
- артикул — текст `.partsdirect-card__sku` без префикса «Артикул:»;
- `НЕТ В НАЛИЧИИ` → `available:false`, `maxQty:0`; при «В наличии» предел = `data-max-quantity`;
- для строки корзины адаптер дополнительно открывает страницу товара и берёт `data-max-quantity` из `.partsdirect-cart-control`: общий остаток из inline-конфига (`AVAILABLE_QUANTITY`) может расходиться с лимитом конкретной карточки;
- после мутации ответ часто пустой, поэтому адаптер перечитывает `/ajax/partsdirect_basket.php`;
- `context` в `Cart` содержит выбранный город, чтобы UI не показывал «остаток» как абсолютный.

**Нюансы.** Все мутации — `POST` urlencoded с заголовком `bx-ajax: true` и `credentials:"include"`. В тестовом аккаунте заказов не было, поэтому основной парсер заказов написан по реальной вёрстке шаблона `aspm-pd`; оставлен fallback на стандартную разметку Bitrix.

### Приложение C. PartsDirect: адреса и селекторы (нестабильные детали)

| Назначение | Значение |
|---|---|
| Поиск | `GET /catalog/?q=…`, карточки `article[data-product-id]` |
| Название | `.pd-cart-name` / `.partsdirect-card__name-link` |
| Артикул | `.partsdirect-card__sku` (срезать «Артикул:») |
| Цена | `.partsdirect-card__pricebox--primary .partsdirect-card__price-current` |
| Фото | первый `img` в `.partsdirect-card__gallery` |
| Остаток | текст `.item-stock .value` и `data-max-quantity` у `.partsdirect-cart-control` |
| Корзина (HTML) | `GET /basket/`, строки `tr[data-entity="basket-item"]` |
| id строки / товара | `data-id` / `.fast_view[data-param-id]` |
| Количество в корзине | `input[data-entity="basket-item-quantity-field"]` |
| Цена в корзине | `.partsdirect-basket__pricebox:not(.partsdirect-basket__pricebox--wholesale) .partsdirect-basket__price-current` |
| Общий лимит | `AVAILABLE_QUANTITY` в inline-конфиге `BX.Sale.BasketComponent.init` (искать в исходном HTML: `parseHtml()` вырезает скрипты) |
| Корзина (JSON) | `GET /ajax/partsdirect_basket.php` → `{"items":{"26211":{"basketId":27333,"quantity":1}},"total":1}` |
| Добавить | `POST /ajax/item.php`, тело `prop[]=0&quantity=N&add_item=Y&rid=&offers=N&iblockID=33&part_props=&add_props=N&props=""&item=<productId>&basket_props=` |
| Изменить | `POST /ajax/item.php?update_basket_id=<basketId>&quantity=N` |
| Удалить | `POST /ajax/item.php?delete_basket_id=<basketId>` |
| Ответ добавления | `{"STATUS":"OK","MESSAGE":"CATALOG_SUCCESSFUL_ADD_TO_BASKET",…}` |
| Заказы | `GET /personal/orders/?filter_history=Y`, карточки `.partsdirect-orders-card`, детали `.partsdirect-order-detail__product` |
| Fallback заказов | `.sale-order-list-container` / `.sale-order-detail-order-item-tr` |
| Города | `POST /bitrix/services/main/ajax.php?mode=ajax&c=aspro:regionality.list.max&action=getMainCities&sessid=…&SITE_ID=s1&siteId=s1&url=/basket/&lastId=0&lang=ru`, ответ `data.cities[]` с `ID`, `NAME`, `PATH`, `CURRENT`; `bitrix_sessid` из HTML `/basket/` |
| Оформление | `{origin}/order/`, вручную |

## 5. ML Service / MOS-LCD (`mlservice`)

**Модель.** JSON API для каталога, но корзина живёт в `localStorage` сайта (zustand persist). Чтение и запись выполняются через скрытую вкладку — это host-метод в background (`callParserHost()`), а не offscreen.

| Путь | Что делает парсер |
|---|---|
| `orders.list` | заказы через API сайта |
| `offers.search` | `GET /api/products?search=…&page_size=200`; HTML-fallback `GET /search?q=…` |
| `cart.get` | `localStorage["parts-cart"]` через скрытую вкладку; поиск строки по `variant_id`, `product_slug`, названию, `sku` |
| `cart.add` | `add`: добавить `qty` или увеличить существующую строку |
| `cart.setQty` | `set`: точное `quantity`; `qty:0` трактуется как удаление |
| `cart.remove` | удалить строку |
| `warehouses.list` | `GET /api/warehouses` |
| `warehouses.set` | записать `localStorage["ml_selected_warehouse"]`, передать `warehouse_id` в заказ |
| `checkout.url` | страница оформления сайта |
| оформление | `POST /api/orders` с `variant_id`, `warehouse_id`, контактами из `ml_checkout_profile` |

**Нормализация.**

- `first_variant_id` → `variantId`; `tier_prices` и `warehouse_availability` — JSON-строки, разбирать через `jsonObject()`;
- `stock` = `null`: API не отдаёт числовой остаток ни в списке, ни в карточке `/api/products/{slug}` — только `in_stock` и `warehouse_availability` (boolean);
- UI показывает «остаток уточняется» и проверяет только факт наличия;
- после изменения `localStorage` рассылается `StorageEvent`, чтобы открытые вкладки сайта обновились.

**Нюансы.** публичный API поиска не требует авторизации. Можно хранить `page_size=200`, не обрезая результаты до 20.

### Приложение D. ML Service: адреса и поля (нестабильные детали)

| Назначение | Значение |
|---|---|
| Поиск | `GET /api/products?search=…&page_size=200` |
| Поля товара | `id`, `sku`, `name`, `slug`, `min_price`, `first_variant_id`, `in_stock`, `tier_prices` (JSON-строка), `warehouse_availability` (JSON-строка) |
| Карточка | `GET /api/products/{slug}` |
| HTML-fallback | `GET /search?q=…`, `a.product-card-surface[href^='/catalog/']` |
| Корзина | `localStorage["parts-cart"]` (zustand persist) |
| Выбранный склад | `localStorage["ml_selected_warehouse"]` |
| Профиль оформления | `ml_checkout_profile` |
| Склады | `GET /api/warehouses` |
| Заказ | `POST /api/orders` |

## 6. Чек-лист проверки адаптера

- [ ] Модуль default-экспортирует все поля из [PARSER_CONTRACT.md](PARSER_CONTRACT.md).
- [ ] `origin` и `label` приходят в `ctx`, не хардкодятся.
- [ ] Каждый путь проверен отдельным `PARSER_CALL`.
- [ ] Остаток и `maxQty` возвращаются в нормализованной форме; при unknown — `stock:null`.
- [ ] Для PartsDirect проверены сценарии с разными городами и `available:false`.
- [ ] Для `mlservice` проверена работа скрытой вкладки и рассылка `StorageEvent`.
- [ ] Оформление происходит только после двойного подтверждения; у PartsDirect открывается `/order/`.
- [ ] В телеметрию не попадают товары, цены, номера заказов; внутренний регламент не публикуется, публичные правила — в [MESSAGE_PROTOCOL.md](MESSAGE_PROTOCOL.md).

## Связанные документы

- [PARSER_CONTRACT.md](PARSER_CONTRACT.md) — интерфейс, конверты и нормализованные формы.
- [EXTENDING.md](EXTENDING.md) — как добавить ещё одного поставщика.
- [MESSAGE_PROTOCOL.md](MESSAGE_PROTOCOL.md) — как адаптер вызывается из background.
- [ARCHITECTURE.md](ARCHITECTURE.md) — почему сеть идёт из offscreen.
