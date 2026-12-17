// Прайс-лист CrmFix для коммерческого предложения.
import test from "node:test";
import assert from "node:assert/strict";
import {
  findModelByName,
  listModelPrices,
  modelMatchScore,
  normalizeModelQuery,
  platformOfModel,
  priceCategoryForServiceCenter,
  searchServices
} from "../background/pricing.js";

const TOKEN = "test-token";
const SC = "84aacdc2-1211-11f1-81e7-005056011ef2";
const MODEL = { Id: "model-13", Name: "iPhone 13" };

test("платформа определяется по названию модели", () => {
  assert.equal(platformOfModel("iPhone 13"), "apple");
  assert.equal(platformOfModel("iPad Air"), "apple");
  assert.equal(platformOfModel("Samsung Galaxy A54"), "android");
  assert.equal(platformOfModel(""), "android");
});

test("запрос модели нормализуется: регистр, ё и русские бренды", () => {
  assert.equal(normalizeModelQuery("  IPHONE  13 "), "iphone 13");
  assert.equal(normalizeModelQuery("Айфон 13"), "iphone 13");
  assert.equal(normalizeModelQuery("Самсунг Galaxy"), "samsung galaxy");
  assert.equal(normalizeModelQuery("Redmi Note 12"), "redmi note 12");
});

test("модель ищется по части названия, точное совпадение важнее", async () => {
  const rows = [
    { Id: "m2", Name: "iPhone 13 Pro" },
    { Id: "m1", Name: "iPhone 13" }
  ];
  let filter = "";
  const odataAllImpl = async (_token, _path, options) => {
    filter = String(options && options.filter);
    return rows;
  };
  const model = await findModelByName(TOKEN, "iphone 13", { odataAllImpl });
  assert.equal(model.Id, "m1");
  // Сервер чувствителен к регистру: в фильтре tolower.
  assert.match(filter, /contains\(tolower\(Name\)/);
  assert.match(filter, /'iphone 13'/);
  assert.equal(await findModelByName("", "iPhone 13"), null);
  assert.ok(modelMatchScore("iPhone 13", "iphone 13") > modelMatchScore("iPhone 13 Pro Max", "iphone 13"));
});

test("поиск по всему прайсу: все слова запроса должны найтись", () => {
  const services = [
    { name: "Замена аккумулятора", modelName: "iPhone 13", price: 5590 },
    { name: "Замена дисплея", modelName: "iPhone 13", price: 8990 },
    { name: "Замена аккумулятора", modelName: "Samsung A54", price: 4990 }
  ];
  assert.deepEqual(
    searchServices(services, "аккумулятор iphone").map((s) => s.modelName),
    ["iPhone 13"]
  );
  assert.equal(searchServices(services, "дисплей")[0].modelName, "iPhone 13");
  assert.deepEqual(searchServices(services, ""), []);
});

test("если модель не найдена, ищем по всему прайс-листу", async () => {
  const result = await listModelPrices({
    token: TOKEN,
    serviceCenterId: SC,
    modelQuery: "аккумулятор iphone",
    odataAllImpl: async () => [],
    odataImpl: async () => ({ PriceCategoryId: "pc-1" }),
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => [
        { serviceName: "Замена аккумулятора", modelName: "iPhone 13", modelId: "m1", price: 5590 },
        { serviceName: "Замена дисплея", modelName: "iPhone 13", modelId: "m1", price: 8990 }
      ]
    })
  });
  assert.equal(result.ok, true);
  assert.equal(result.model, null);
  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0].modelName, "iPhone 13");
});

test("категория прайса берётся из текущего СЦ", async () => {
  const id = await priceCategoryForServiceCenter(TOKEN, SC, {
    odataImpl: async () => ({ PriceCategoryId: "pc-1" })
  });
  assert.equal(id, "pc-1");
  assert.equal(await priceCategoryForServiceCenter("", SC), "");
});

test("listModelPrices собирает услуги и отдаёт платформу", async () => {
  let requested = "";
  const result = await listModelPrices({
    token: TOKEN,
    serviceCenterId: SC,
    modelQuery: "iPhone 13",
    odataAllImpl: async () => [MODEL],
    odataImpl: async () => ({ PriceCategoryId: "pc-1" }),
    fetchImpl: async (url) => {
      requested = String(url);
      return {
        ok: true,
        status: 200,
        json: async () => [
          { id: "s1", serviceId: "sv1", serviceName: "Замена дисплея", price: 8990, cityPrice: 8390, categoryPrice: 8500 },
          { id: "s2", serviceId: "sv2", serviceName: "Аккумулятор", price: 5590 }
        ]
      };
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.platform, "apple");
  assert.equal(result.model.name, "iPhone 13");
  assert.equal(result.services.length, 2);
  assert.equal(result.services[0].cityPrice, 8390);
  const url = new URL(requested);
  assert.equal(url.pathname, "/api/prices");
  assert.equal(url.searchParams.get("modelId"), MODEL.Id);
  assert.equal(url.searchParams.get("priceCategoryId"), "pc-1");
  assert.equal(url.searchParams.get("serviceCenterId"), SC);
});

test("нет модели или категории прайса — понятная ошибка", async () => {
  const noModel = await listModelPrices({
    token: TOKEN,
    serviceCenterId: SC,
    modelQuery: "нет такой",
    odataAllImpl: async () => [],
    odataImpl: async () => ({ PriceCategoryId: "pc-1" })
  });
  assert.equal(noModel.ok, false);
  assert.match(noModel.error, /Модель не найдена/);

  const noCategory = await listModelPrices({
    token: TOKEN,
    serviceCenterId: SC,
    modelQuery: "iPhone 13",
    odataAllImpl: async () => [MODEL],
    odataImpl: async () => ({ PriceCategoryId: "" })
  });
  assert.equal(noCategory.ok, false);
  assert.match(noCategory.error, /категория прайса/);
});
