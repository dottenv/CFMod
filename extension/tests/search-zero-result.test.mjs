// Регрессия: ok:true + пустой offers.search не должен выглядеть как успех.
// Запуск: node --test tests/search-zero-result.test.mjs
//
// В этой версии функция называется searchPartsAcrossSuppliers (обработчик
// сообщений в background.js). Исходник проверяется по тексту, а сама функция
// исполняется в vm с подменёнными getSettings / activeSuppliers / invokeParser:
// сеть, chrome API и каталог поставщиков не загружаются.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const BACKGROUND_FILE = fileURLToPath(new URL("../background/messages.js", import.meta.url));
const source = readFileSync(BACKGROUND_FILE, "utf8");

const FN_START = "async function searchPartsAcrossSuppliers(";
const FN_END = "\n/** Сигнал «Запчастям»";
const ZERO_ERROR = "поиск вернул 0 товаров";
const NO_SUPPLIERS = "Нет активных поставщиков. Проверьте вкладку «Поставщики».";
const DEFAULT_SUPPLIERS = [
  { parser: "mlservice", label: "ML Service", origin: "https://mlservice.pro" }
];

function searchFunctionSource() {
  const start = source.indexOf(FN_START);
  assert.ok(start >= 0, `не найдена функция: ${FN_START}`);
  const end = source.indexOf(FN_END, start);
  assert.ok(end > start, `не найден конец функции: ${FN_END}`);
  return source.slice(start, end);
}

function loadSearch({ suppliers = DEFAULT_SUPPLIERS, envelope = { ok: true, data: [] } } = {}) {
  const fnSource = searchFunctionSource();
  const calls = { invocations: [], suppliersArgs: [] };
  const sandbox = {
    getSettings: async () => ({}),
    activeSuppliers: async (settings) => {
      calls.suppliersArgs.push(settings);
      return suppliers;
    },
    invokeParser: async (s, path, ctx, args) => {
      calls.invocations.push({ parser: s.parser, path, args });
      return typeof envelope === "function" ? envelope(s) : envelope;
    }
  };
  vm.runInNewContext(
    fnSource + "\n;globalThis.__runSearch = searchPartsAcrossSuppliers;",
    sandbox,
    { filename: BACKGROUND_FILE }
  );
  return { run: sandbox.__runSearch, calls };
}

// ---------- проверка исходника ----------

test("исходник: пустой offers после ok:true помечается ошибкой", () => {
  const fn = searchFunctionSource();
  assert.match(fn, /const offers = \(env\.data \|\| \[\]\)\.map\(/);
  assert.match(fn, /if \(offers\.length === 0 && info\.error == null\)/);
  assert.match(fn, /info\.error = "поиск вернул 0 товаров";/);

  const offersAt = fn.indexOf("const offers =");
  const guardAt = fn.indexOf("if (offers.length === 0");
  const returnAt = fn.indexOf("return { info, offers };");
  assert.ok(offersAt >= 0, "нет получения offers");
  assert.ok(guardAt > offersAt, "проверка нулевой выдачи должна быть после получения offers");
  assert.ok(returnAt > guardAt, "проверка нулевой выдачи должна быть до возврата результата");
});

test("исходник: сообщение «Нет активных поставщиков» осталось на месте", () => {
  const fn = searchFunctionSource();
  assert.match(
    fn,
    /throw new Error\("Нет активных поставщиков\. Проверьте вкладку «Поставщики»\."\);/
  );
  const checkAt = fn.indexOf("if (!sources.length)");
  const resultsAt = fn.indexOf("const results =");
  assert.ok(checkAt >= 0 && resultsAt > checkAt, "проверка активных поставщиков должна быть до поиска");
  assert.ok(source.includes(NO_SUPPLIERS), "исходное сообщение отсутствует в background.js");
});

// ---------- исполнение функции ----------

test("ok:true с пустой выдачей даёт явную ошибку поставщика", async () => {
  for (const data of [[], null, undefined]) {
    const { run, calls } = loadSearch({ envelope: { ok: true, data } });
    const res = await run("123456");

    assert.equal(res.offers.length, 0, `data=${String(data)}`);
    assert.equal(res.suppliers.length, 1);
    assert.equal(res.suppliers[0].error, ZERO_ERROR);
    assert.equal(res.suppliers[0].parser, "mlservice");
    assert.equal(calls.invocations.length, 1);
    assert.equal(calls.invocations[0].path, "offers.search");
    assert.deepEqual(JSON.parse(JSON.stringify(calls.invocations[0].args)), { query: "123456" });
  }
});

test("непустая выдача не помечается ошибкой и обогащается данными поставщика", async () => {
  const offer = { id: "1", title: "Деталь", price: 100 };
  const { run } = loadSearch({ envelope: { ok: true, data: [offer] } });
  const res = await run("123456");

  assert.equal(res.suppliers[0].error, null);
  assert.deepEqual(JSON.parse(JSON.stringify(res.offers)), [{
    ...offer,
    supplier: "mlservice",
    supplierLabel: "ML Service",
    origin: "https://mlservice.pro"
  }]);
});

test("реальная ошибка парсера не перезаписывается сообщением о нулевой выдаче", async () => {
  const { run } = loadSearch({ envelope: { ok: false, error: "Таймаут парсера" } });
  const res = await run("123456");

  assert.equal(res.offers.length, 0);
  assert.equal(res.suppliers[0].error, "Таймаут парсера");
});

test("без активных поставщиков сообщение не изменилось и поиск не вызывается", async () => {
  const { run, calls } = loadSearch({ suppliers: [] });

  await assert.rejects(() => run("123456"), /Нет активных поставщиков\. Проверьте вкладку «Поставщики»\./);
  assert.equal(calls.invocations.length, 0);
});
