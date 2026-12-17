# Поставщик Remag (remag-opt.ru)

Модуль парсера: `extension/modules/suppliers/parsers/remag.js`.
Зарегистрирован в `extension/modules/suppliers/manifest.js` (`PARSER_MODULES`).
Ключ `remag`, `crmfixName` **Remag**, `origin` `https://remag-opt.ru`.
Host-права в `extension/manifest.json`: `https://remag-opt.ru/*`, `https://*.remag-opt.ru/*`.
Выключение/включение — обычная связка поставщика (`supplierLinks`, `cfSupplierPrefs`).

## Движок сайта

Webasyst **Shop-Script**. Классические адреса:

- каталог `/shop/all`, товар `/shop/{id}/desc/{slug}`;
- поиск `GET /shop/search?query=...` (не `/shop/all?q=`, он не фильтрует);
- **корзина = страница оформления ** ( перенаправляет на неё); строки ; мутации :
  - `mode=add`, `id`, `pref=id`, `opt=`, `cnt`;
  - `mode=del`, `id` (id строки корзины `basket-item-N`, а не id товара);
  - `mode=clear`;
- оформление `/shop/order`;
- вход `/login`, личный кабинет `/my`, `Вход через uID`.

## Реализовано

- `auth.isAuthorized` — `checkHtmlAuth` по `/shop/order` (наличие формы входа/пароля = не авторизован);
- `auth.login` — `loginWithForm` по `/login`;
- `offers.search` — парсинг карточек `.list-item .product-card`:
  - имя `a.product-card-title`, ссылка, картинка `img.product-img`;
  - цена `.price-box`, `money()`;
  - остаток `.product-field .product-field-val` («Наличие: N»); `0`/`Уточнить наличие` = недоступно;
  - `productId` из `id="id-item-N"`, `id="id-gphoto-N"`, `add2Basket('N',...)`;
- `cart.get` — `/shop/checkout`, `tr.order-item`, `#order-item-N`, `.order-item-name`, `.order-item-price`, `.order-item-cnt input[name=cnt_N]`, `productId` из `/shop/{id}/desc/`, `cartItemId=N`; «В корзине пусто» = `[]`; legacy `[id^=basket-item-]` тоже поддержан;
- `cart.add` — `mode=add`;
- `cart.remove` — `mode=del`;
- `cart.setQty` — Shop-Script не имеет отдельного «set quantity»: `mode=del` + `mode=add` заново; `qty=0` — только удаление;
- `warehouses.list` — один свой склад (сайт не отдаёт API выбора склада выдачи); `capabilities.warehouses=false`;
- `checkout.url` — `/shop/checkout`.

## Оформление заказа

`capabilities.autoPlaceOrder=false`. CFMod **не оформляет заказ автоматически**: открывает стандартную `/shop/checkout` один раз (`checkout.open`), пользователь подтверждает. Требуется вход и заполнение обязательных полей заказа на сайте. `checkout.place` не реализован.

## Заказы (orders.list) — что проверено, а что нет

`orders.list` реализован **консервативно** и **не выдумывает данные**. Требует входа в личный кабинет.

Перебираются адреса (`/my/orders/`, `/my/orders`, `/shop/my/orders/`, `/my/order/`, `/shop/order/`); `404`/нераспознанная вёрстка/`looksLikeLogin` пропускаются; страницы заказов парсятся по типовым Shop-Script-классам (`.s-order-wrapper`, `[data-order-id]`, `.s-order-status`, `.s-order-item`, `Заказ №`, дата `DD.MM.YYYY`, `ctx.cutoffMs`); позиции подтягиваются со страницы заказа параллельно (`mapLimit 4`). Если ничего не найдено — возвращается `[]`.

**Не проверено вживую**: точные классы личного кабинета Remag и итоговый адрес списка заказов. Это тема сайта + закрытый аккаунт. Для полноценной сверки по заказам нужно один раз проверить на реальном аккаунте `/my/orders/` (или актуальный адрес кабинета) и при необходимости подстроить селекторы/`candidates`. До этого `orders.list` корректно возвращает `[]`, а каталог/корзина работают.

## Тесты

`extension/tests/remag.test.mjs`: контракт модуля, `autoPlaceOrder=false`, `checkout.url`, `cart.add`/`cart.remove` тело POST, `warehouses`. Полный набор `node --test extension/tests/*.test.mjs`.
