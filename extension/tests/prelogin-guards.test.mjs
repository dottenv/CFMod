// Регрессии «扩展到 авторизации»: лаунчеры, шестерёнка, рекламка и фоновые
// задачи CrmFix не должны работать до входа в CRM.
// Запуск: node --test tests/prelogin-guards.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const count = (text, needle) => text.split(needle).length - 1;

const crmfix = read("../content/crmfix.js");
const launcher = read("../shared/ui/launcher.js");
const cart = read("../content/cart.js");
const todo = read("../content/todo.js");
const settings = read("../content/cfmod-settings.js");
const adverts = read("../content/adverts.js");
// Фоновые guard-функции живут в background/*.js, поэтому исходник воркера
// читается вместе с модулями: иначе проверка «до входа ничего не стартует»
// потеряет точки вызова после рефакторинга.
const backgroundDir = fileURLToPath(new URL("../background/", import.meta.url));
const background = [
  read("../background.js"),
  ...readdirSync(backgroundDir)
    .filter((name) => name.endsWith(".js"))
    .sort()
    .map((name) => readFileSync(path.join(backgroundDir, name), "utf8"))
].join("\n");

const session = read("../background/session.js");

test("content/crmfix публикует флаг входа и чистит просроченный токен", () => {
  assert.match(crmfix, /window\.__cfCrmfixAuth = \{ loggedIn: Boolean\(loggedIn\)/);
  assert.match(crmfix, /document\.documentElement\.dataset\.cfCrmfixAuth/);
  assert.match(crmfix, /chrome\.storage\.local\.remove\("crmfixAuth"\)/);
  assert.match(crmfix, /setAuthState\(Boolean\(ctx\.token\)\)/);
});

test("лаунчер и content-скрипты не монтируются на форме логина", () => {
  assert.match(launcher, /function isAuthed\(\)/);
  assert.match(launcher, /if \(!isAuthed\(\)\)/);
  for (const [name, source] of [["cart", cart], ["todo", todo]]) {
    assert.match(source, /window\.__cfLauncher/, `${name}: нет делегирования в общий лаунчер`);
    assert.match(source, /isAuthed|launcher\.mount/, `${name}: mount не проверяет вход`);
  }
});

test("guard не кеширует «не авторизован»: смена loggedIn рассылает событие", () => {
  assert.match(crmfix, /document\.dispatchEvent\(new CustomEvent\("cf-crmfix-auth"/);
  assert.match(launcher, /AUTH_EVENT = "cf-crmfix-auth"/);
  assert.match(launcher, /document\.addEventListener\(AUTH_EVENT/);
  for (const [name, source] of [["cart", cart], ["todo", todo]]) {
    assert.match(source, /window\.__cfLauncher/, `${name}: должен использовать общий лаунчер`);
    assert.doesNotMatch(source, /AUTH_EVENT = "cf-crmfix-auth"/, `${name}: guard-зеркало вернулось`);
  }
  // При loggedIn:true флаг достоверен: отсутствие токена в localStorage не
  // должно прятать кнопки в авторизованном header (регрессия 2026-11-20).
  assert.doesNotMatch(launcher, /!localStorage\.getItem\("access_token"\)/);
  assert.match(launcher, /function isLoginScreen\(\)/);
});

test("до входа не стартуют автосканеры, шестерёнка и advertising UI", () => {
  assert.match(todo, /function todoAuthed\(\)/);
  assert.equal(count(todo, "if (!todoAuthed()) return Promise.resolve();"), 3);
  assert.match(settings, /if \(!isAuthed\(\)\)[\s\S]*?removeUi\(\)/);
  assert.match(adverts, /if \(!isAuthed\(\)\) return;/);
});

test("background не опрашивает CRM/поставщиков и не обновляет сессии без входа", () => {
  assert.match(background, /if \(ctx\.ok === false\) return \{ loggedOut: true \}/);
  assert.match(background, /async function ensureCrmfixSession\(\)/);
  // checkAuth, runCheck, applyOneSupplier, runApply: четыре точки входа.
  assert.equal(count(background, "await ensureCrmfixSession();"), 4);
  // ensureCrmfixSession + keepSupplierTabsAlive + шесть alarm-веток
  // (рассылки, сессии, сверка, статусы заказов, индекс заказов, курьер).
  assert.equal(count(background, "await hasCrmfixSession()"), 8);
  assert.match(background, /if \(!\(await hasCrmfixSession\(\)\)\) \{[\s\S]*?crmfix-not-logged-in/);
});

test("при loggedOut сохранённый токен не используется", () => {
  const getter = session.slice(
    session.indexOf("async function getContext()"),
    session.indexOf("// Код сервисного центра")
  );
  assert.match(getter, /if \(live && live\.loggedOut\) throw new Error\(CRMFIX_LOGIN_REQUIRED\)/);
  assert.ok(getter.indexOf("live.loggedOut") < getter.indexOf("stored.crmfixAuth"));
});
