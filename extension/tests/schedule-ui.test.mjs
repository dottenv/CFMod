// «График работы» в расширении: кнопка рядом с «Маркетом», полноэкранная
// панель и чтение табеля через background.
// Запуск: node --test tests/schedule-ui.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const manifest = JSON.parse(read("manifest.json"));
const schedule = read("content/schedule.js");
const messages = read("background/messages.js");
const launcher = read("shared/ui/launcher.js");
const backgroundSchedule = read("background/schedule.js");

test("manifest подключает панель графика на страницах CrmFix", () => {
  for (const entry of manifest.content_scripts) {
    assert.ok(entry.js.includes("content/schedule.js"), "content/schedule.js не подключён");
    assert.ok(
      entry.js.indexOf("content/schedule.js") > entry.js.indexOf("content/cart.js"),
      "панель грузится раньше лаунчера"
    );
  }
});

test("кнопка «График» стоит в общей группе лаунчеров рядом с «Маркетом»", () => {
  assert.ok(launcher.includes("crmfix-schedule-widget"), "лаунчер не знает про виджет графика");
  const order = launcher.match(/const HOST_ORDER = \[([^\]]+)\]/);
  assert.ok(order, "HOST_ORDER не найден");
  assert.match(order[1], /crmfix-cart-widget",\s*"crmfix-schedule-widget/);
  assert.ok(schedule.includes("__cfLauncher.mount(host)"), "кнопка не монтируется в лаунчер");
});

test("панель открывается на весь экран и живёт в body", () => {
  assert.ok(schedule.includes("data-schedule-open"), "нет атрибута открытой панели");
  assert.ok(schedule.includes("document.body.appendChild(host)"), "панель не выносится в body");
  assert.ok(schedule.includes("position: fixed; inset: 0"), "панель не полноэкранная");
  assert.ok(schedule.includes("data-act=\"open\""), "нет кнопки открытия");
});

test("у каждого сотрудника свой цветовой оттенок в табеле", () => {
  assert.match(schedule, /function employeeHue\(/, "нет устойчивого цвета сотрудника");
  assert.match(schedule, /--emp-hue/, "цвет не прокидывается в строку");
  assert.match(schedule, /class="avatar"/, "нет цветной метки с инициалами");
  assert.match(schedule, /td\.cell\.work \{[^}]*hsl\(var\(--emp-hue\)/, "смена не окрашена оттенком сотрудника");
});

test("панель показывает только открытый в CRM сервисный центр", () => {
  assert.doesNotMatch(schedule, /<select[^>]*data-role="center"/, "выбор всех СЦ остался");
  assert.match(schedule, /response\.serviceCenterId/, "панель не берёт СЦ из ответа background");
  assert.match(backgroundSchedule, /getContext\(\)[^;]*serviceCenterId/, "background не читает контекст CRM");
  assert.match(backgroundSchedule, /serviceCenterId: center/, "ответ не сообщает выбранный СЦ");
});

test("табель читается через background, а не напрямую из content", () => {
  assert.ok(schedule.includes('type: "SCHEDULE_GET"'), "панель не запрашивает табель");
  assert.equal(/fetch\(/.test(schedule), false, "content не должен ходить в сеть напрямую");
  assert.ok(messages.includes('case "SCHEDULE_GET"'), "background не обрабатывает SCHEDULE_GET");
  assert.ok(backgroundSchedule.includes("/api/schedule"), "background не читает /api/schedule");
  assert.ok(backgroundSchedule.includes("/api/courier/directory"), "background не читает справочник СЦ");
});
