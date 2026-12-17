// Регрессия: счётчик комментариев/задач в ячейке номера не должен
// приклеиваться к номеру заказа ("2644-01818 \n1" → "2644-018181").
// Запуск: node --test tests/orders-number.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const source = readFileSync(fileURLToPath(new URL("../content/orders.js", import.meta.url)), "utf8");
const start = source.indexOf("  function normNum(text) {");
const end = source.indexOf("  // После нажатия", start);
assert.ok(start >= 0 && end > start, "не найден блок чтения номера заказа");

const sandbox = { document: { querySelectorAll: () => [] } };
vm.createContext(sandbox);
vm.runInContext(source.slice(start, end), sandbox, { filename: "content/orders.js#number" });

function cellWith(textBefore, badges = []) {
  const childNodes = [{ nodeType: 3, nodeValue: textBefore }];
  for (const badge of badges) {
    childNodes.push({
      nodeType: 1,
      matches: (selector) => /crmfix-orders-icon|crmfix-task-icon|crmfix-transfer-badge|\.cnt|\.lbl/.test(selector),
      innerText: badge,
      textContent: badge
    });
  }
  return { childNodes, innerText: textBefore + badges.join(""), textContent: textBefore + badges.join("") };
}

function numFrom(cell) {
  return sandbox.numOfRow({ querySelector: () => cell });
}

test("счётчик комментариев после перевода строки не склеивается с номером", () => {
  assert.equal(numFrom(cellWith("2644-01818 \n", ["1"])), "2644-01818");
  assert.equal(numFrom(cellWith("2644-01818\n", ["12"])), "2644-01818");
  assert.equal(numFrom(cellWith("2644-01818\n", ["99+"])), "2644-01818");
});

test("счётчик задач и подпись перемещения тоже не попадают в номер", () => {
  assert.equal(numFrom(cellWith("2644-01818 ", ["3", "Отправлен в СЦ"])), "2644-01818");
  assert.equal(numFrom(cellWith("2644-01818\n", ["2", "3", "Прибыл в СЦ"])), "2644-01818");
});

test("если DOM уже перерисован, берётся первая строка.innerText", () => {
  const cell = { childNodes: [], innerText: "2644-01818 \n1", textContent: "2644-01818 \n1" };
  assert.equal(numFrom(cell), "2644-01818");
});

test("чистый номер без бейджей читается как есть", () => {
  assert.equal(numFrom(cellWith("2644-01818")), "2644-01818");
  assert.equal(numFrom(cellWith("2644–01818")), "2644-01818");
});
