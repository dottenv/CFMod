// Офлайн-тесты планировщика вкладок поставщиков (замена автологина).
// Запуск: node --test tests/supplier-tabs.test.mjs
//
// Модуль чистый: никаких chrome API, сети и таймеров — подмены не нужны.
// Проверяем только решение «открыть / закрыть дубли / сгруппировать /
// перезагрузить» и нормализацию настроек удержания сессий.

import test from "node:test";
import assert from "node:assert/strict";

import {
  KEEPALIVE_ALARM,
  DEFAULT_KEEPALIVE_MINUTES,
  MIN_KEEPALIVE_MINUTES,
  MAX_KEEPALIVE_MINUTES,
  normalizeKeepAlive,
  originOf,
  siteKey,
  supplierTargets,
  tabsForOrigin,
  planTabActions,
  groupPlan
} from "../shared/supplier-tabs.js";

test("KEEPALIVE_ALARM — стабильное имя будильника", () => {
  assert.equal(KEEPALIVE_ALARM, "cfmod-supplier-tabs");
  assert.equal(DEFAULT_KEEPALIVE_MINUTES, 10);
  assert.equal(MIN_KEEPALIVE_MINUTES, 1);
  assert.equal(MAX_KEEPALIVE_MINUTES, 1440);
});

test("normalizeKeepAlive: значения по умолчанию и выключение", () => {
  assert.deepEqual(normalizeKeepAlive(), { enabled: true, minutes: 10 });
  assert.deepEqual(normalizeKeepAlive(null), { enabled: true, minutes: 10 });
  assert.deepEqual(normalizeKeepAlive("мусор"), { enabled: true, minutes: 10 });
  assert.deepEqual(normalizeKeepAlive({}), { enabled: true, minutes: 10 });
  assert.deepEqual(
    normalizeKeepAlive({ supplierKeepAlive: false }),
    { enabled: false, minutes: 10 }
  );
  // Явное true и валидные минуты.
  assert.deepEqual(
    normalizeKeepAlive({ supplierKeepAlive: true, supplierKeepAliveMinutes: 15 }),
    { enabled: true, minutes: 15 }
  );
});

test("normalizeKeepAlive: минуты зажимаются в 1..1440, мусор — к 10", () => {
  assert.equal(normalizeKeepAlive({ supplierKeepAliveMinutes: 1 }).minutes, 1);
  assert.equal(normalizeKeepAlive({ supplierKeepAliveMinutes: 1440 }).minutes, 1440);
  assert.equal(normalizeKeepAlive({ supplierKeepAliveMinutes: 1441 }).minutes, 1440);
  assert.equal(normalizeKeepAlive({ supplierKeepAliveMinutes: 5000 }).minutes, 1440);
  assert.equal(normalizeKeepAlive({ supplierKeepAliveMinutes: 0.4 }).minutes, 1);
  assert.equal(normalizeKeepAlive({ supplierKeepAliveMinutes: 7.6 }).minutes, 8);
  assert.equal(normalizeKeepAlive({ supplierKeepAliveMinutes: "15" }).minutes, 15);
  // Невалидные значения (0, отрицательные, NaN, строки) дают значение по умолчанию.
  assert.equal(normalizeKeepAlive({ supplierKeepAliveMinutes: 0 }).minutes, 10);
  assert.equal(normalizeKeepAlive({ supplierKeepAliveMinutes: -5 }).minutes, 10);
  assert.equal(normalizeKeepAlive({ supplierKeepAliveMinutes: "abc" }).minutes, 10);
  assert.equal(normalizeKeepAlive({ supplierKeepAliveMinutes: NaN }).minutes, 10);
});

test("originOf отдаёт origin только для http(s)", () => {
  assert.equal(originOf("https://www.moba.ru/catalog?x=1#y"), "https://www.moba.ru");
  assert.equal(originOf("http://liberti.ru"), "http://liberti.ru");
  assert.equal(originOf("https://mlservice.pro:8443/x"), "https://mlservice.pro:8443");
  for (const bad of ["ftp://x", "javascript:alert(1)", "not a url", "", null, undefined, 42]) {
    assert.equal(originOf(bad), "", String(bad));
  }
});

test("siteKey: сайт без протокола, порта, www и городского поддомена", () => {
  assert.equal(siteKey("https://novosibirsk.moba.ru/catalog?x=1"), "moba.ru");
  assert.equal(siteKey("http://moba.ru"), "moba.ru");
  assert.equal(siteKey("https://www.partsdirect.ru/order/"), "partsdirect.ru");
  assert.equal(siteKey("https://liberti.ru:8443/x"), "liberti.ru");
  assert.equal(siteKey("https://mlservice.pro"), "mlservice.pro");
  // Многозвенный суффикс не схлопывается до co.uk.
  assert.equal(siteKey("https://shop.example.co.uk/x"), "example.co.uk");
  assert.equal(siteKey("https://a.b.example.co.uk"), "example.co.uk");
  // IP-адреса не режутся по точкам.
  assert.equal(siteKey("http://127.0.0.1:8100/api"), "127.0.0.1");
  for (const bad of ["ftp://x", "not a url", "", null, undefined, 42]) {
    assert.equal(siteKey(bad), "", String(bad));
  }
});

test("supplierTargets: дедуп по origin, пропуск выключенных и невалидных", () => {
  const targets = supplierTargets([
    { parser: "moba", name: "Моба", origin: "https://www.moba.ru", enabled: true },
    { parser: "moba2", name: "Дубль", origin: "https://www.moba.ru/catalog" },
    { parser: "liberti", name: "Liberti", origin: "https://liberti.ru", enabled: false },
    { parser: "partsdirect", origin: "ftp://bad" },
    { parser: "mlservice", origin: "https://mlservice.pro" },
    null,
    { parser: "x" }
  ]);
  assert.deepEqual(targets.map((t) => t.origin), [
    "https://www.moba.ru",
    "https://mlservice.pro"
  ]);
  assert.deepEqual(targets[0], {
    parser: "moba",
    label: "Моба",
    origin: "https://www.moba.ru"
  });
  // Без name/label подпись падает на parser.
  assert.equal(targets[1].label, "mlservice");
  assert.deepEqual(supplierTargets(null), []);
  assert.deepEqual(supplierTargets("мусор"), []);
});

test("tabsForOrigin находит вкладки по origin и не падает на мусоре", () => {
  const tabs = [
    { id: 1, url: "https://www.moba.ru/a" },
    { id: 2, url: "https://www.moba.ru/b" },
    { id: 3, url: "https://liberti.ru/" },
    { url: "https://www.moba.ru/no-id" },
    { id: 5, url: "not a url" }
  ];
  assert.deepEqual(tabsForOrigin(tabs, "https://www.moba.ru").map((t) => t.id), [1, 2]);
  // Редирект www ↔ без www не должен считаться «новым» поставщиком.
  assert.deepEqual(tabsForOrigin(tabs, "https://moba.ru").map((t) => t.id), [1, 2]);
  assert.deepEqual(tabsForOrigin(tabs, "https://liberti.ru/").map((t) => t.id), [3]);
  assert.deepEqual(tabsForOrigin(tabs, ""), []);
  assert.deepEqual(tabsForOrigin(tabs, "ftp://x"), []);
  assert.deepEqual(tabsForOrigin(null, "https://www.moba.ru"), []);
});

test("tabsForOrigin: https-редирект и поддомен — та же вкладка поставщика", () => {
  // Сайт уводит вкладку с http на https и на городской поддомен: раньше
  // такая вкладка считалась отсутствующей и расширение открывало новую
  // каждый цикл, пока не кончались вкладки в браузере.
  const tabs = [
    { id: 1, url: "https://novosibirsk.moba.ru/catalog" },
    { id: 2, url: "https://liberti.ru/" }
  ];
  assert.deepEqual(tabsForOrigin(tabs, "http://moba.ru").map((t) => t.id), [1]);
  assert.deepEqual(tabsForOrigin(tabs, "https://www.liberti.ru").map((t) => t.id), [2]);
  assert.deepEqual(tabsForOrigin([{ id: 3, pendingUrl: "https://www.moba.ru/" }], "https://moba.ru").map((t) => t.id), [3]);
  // Другой поставщик не подхватывается.
  assert.deepEqual(tabsForOrigin(tabs, "https://mlservice.pro"), []);
});

test("planTabActions: вкладка на поддомене гасит повторное открытие", () => {
  const plan = planTabActions(
    [{ id: 7, url: "https://novosibirsk.moba.ru/", active: false, pinned: false, status: "complete" }],
    [{ parser: "moba", label: "Моба", origin: "https://moba.ru" }]
  );
  assert.deepEqual(plan.open, []);
  assert.deepEqual(plan.close, []);
});

test("planTabActions: нет вкладки — открыть", () => {
  const plan = planTabActions([], [
    { parser: "moba", label: "Моба", origin: "https://www.moba.ru" }
  ]);
  assert.deepEqual(plan.open, [
    { parser: "moba", label: "Моба", origin: "https://www.moba.ru" }
  ]);
  assert.deepEqual(plan.close, []);
  assert.deepEqual(plan.unpin, []);
  assert.deepEqual(plan.reload, []);
  assert.deepEqual(plan.group, []);
});

test("planTabActions: неактивную вкладку перезагружаем и группируем", () => {
  const tabs = [
    { id: 1, url: "https://www.moba.ru/catalog", pinned: false, active: false, status: "complete" }
  ];
  const plan = planTabActions(tabs, [
    { parser: "moba", label: "Моба", origin: "https://www.moba.ru" }
  ]);
  assert.deepEqual(plan.open, []);
  assert.deepEqual(plan.close, []);
  assert.deepEqual(plan.unpin, []);
  assert.deepEqual(plan.reload, [1]);
  assert.deepEqual(plan.group, [1]);
});

test("planTabActions: активную вкладку не трогаем совсем", () => {
  const tabs = [
    { id: 2, url: "https://www.moba.ru/", pinned: true, active: true, status: "complete" }
  ];
  const plan = planTabActions(tabs, [
    { parser: "moba", label: "Моба", origin: "https://www.moba.ru" }
  ]);
  assert.deepEqual(plan.open, []);
  assert.deepEqual(plan.close, []);
  assert.deepEqual(plan.unpin, []);
  assert.deepEqual(plan.reload, []);
  assert.deepEqual(plan.group, []);
});

test("planTabActions: загружающуюся вкладку не перезагружаем", () => {
  const tabs = [
    { id: 3, url: "https://www.moba.ru/", pinned: false, active: false, status: "loading" }
  ];
  const plan = planTabActions(tabs, [
    { parser: "moba", label: "Моба", origin: "https://www.moba.ru" }
  ]);
  assert.deepEqual(plan.reload, []);
  assert.deepEqual(plan.group, [3]);
});

test("planTabActions: дубли закрываются, активная вкладка остаётся", () => {
  const tabs = [
    { id: 10, url: "https://www.moba.ru/a", pinned: false, active: false, status: "complete" },
    { id: 11, url: "https://www.moba.ru/b", pinned: false, active: true, status: "complete" }
  ];
  const plan = planTabActions(tabs, [
    { parser: "moba", label: "Моба", origin: "https://www.moba.ru" }
  ]);
  assert.deepEqual(plan.close, [10]);
  assert.deepEqual(plan.reload, []);
  assert.deepEqual(plan.group, []);
});

test("planTabActions: www и без www считаются одной вкладкой", () => {
  const tabs = [
    { id: 20, url: "https://www.partsdirect.ru/catalog", active: false, pinned: false, status: "complete" },
    { id: 21, url: "https://partsdirect.ru/", active: true, pinned: false, status: "complete" }
  ];
  const plan = planTabActions(tabs, [
    { parser: "partsdirect", label: "PartsDirect", origin: "https://www.partsdirect.ru" }
  ]);
  assert.deepEqual(plan.open, []);
  assert.deepEqual(plan.close, [20]);
  assert.deepEqual(plan.group, []);
});

test("planTabActions: активные вкладки разных окон не закрываются", () => {
  const tabs = [
    { id: 30, url: "https://liberti.ru/a", active: true, windowId: 1, pinned: false, status: "complete" },
    { id: 31, url: "https://liberti.ru/b", active: true, windowId: 2, pinned: false, status: "complete" },
    { id: 32, url: "https://liberti.ru/c", active: false, windowId: 2, pinned: false, status: "complete" }
  ];
  const plan = planTabActions(tabs, [
    { parser: "liberti", label: "Liberti", origin: "https://liberti.ru" }
  ]);
  assert.deepEqual(plan.close, [32]);
  assert.deepEqual(plan.group, []);
});

test("groupPlan: группа большинства переиспользуется, новая не создаётся", () => {
  // Типичный цикл: две вкладки уже в группе 5, только что открытая — вне группы.
  assert.deepEqual(
    groupPlan([
      { id: 1, windowId: 10, groupId: 5 },
      { id: 2, windowId: 10, groupId: 5 },
      { id: 3, windowId: 10, groupId: -1 }
    ]),
    [{ windowId: 10, tabIds: [1, 2, 3], groupId: 5 }]
  );
  // Групп нет — нужно создать (groupId === null), но id не теряются.
  assert.deepEqual(
    groupPlan([
      { id: 4, windowId: 10, groupId: -1 },
      { id: 5, windowId: 10, groupId: -1 }
    ]),
    [{ windowId: 10, tabIds: [4, 5], groupId: null }]
  );
  // Две группы: выбирается та, где вкладок больше, иначе младшая по id.
  assert.deepEqual(
    groupPlan([
      { id: 6, windowId: 10, groupId: 9 },
      { id: 7, windowId: 10, groupId: 3 },
      { id: 8, windowId: 10, groupId: 3 }
    ])[0].groupId,
    3
  );
  assert.equal(
    groupPlan([
      { id: 6, windowId: 10, groupId: 9 },
      { id: 7, windowId: 10, groupId: 3 }
    ])[0].groupId,
    3
  );
  // Окна разводятся по своим группам, дубли id не попадают.
  assert.deepEqual(
    groupPlan([
      { id: 1, windowId: 10, groupId: 5 },
      { id: 1, windowId: 10, groupId: 5 },
      { id: 2, windowId: 11, groupId: -1 }
    ]),
    [
      { windowId: 10, tabIds: [1], groupId: 5 },
      { windowId: 11, tabIds: [2], groupId: null }
    ]
  );
  assert.deepEqual(groupPlan(null), []);
  assert.deepEqual(groupPlan([null, { id: 1 }]), []);
});

test("planTabActions: цели дедуплицируются, невалидный origin пропускается", () => {
  const plan = planTabActions([], [
    { parser: "moba", label: "Моба", origin: "https://www.moba.ru" },
    { parser: "moba2", label: "Дубль", origin: "https://www.moba.ru/catalog" },
    { parser: "bad", label: "Bad", origin: "ftp://bad" }
  ]);
  assert.deepEqual(plan.open, [
    { parser: "moba", label: "Моба", origin: "https://www.moba.ru" }
  ]);
});
