// Центрирование просмотра фото товара в «Маркете» CFMod (content/cart.js).
// Причина смещения: UA-стили [popover] задают width/height: fit-content и
// margin:auto; локальный сброс снимал только margin, из-за чего окно сжималось
// по картинке и прижималось к левому краю. Тесты фиксируют явный сброс размеров
// и сохранение grid-центрирования, Popover API, z-index и способов закрытия.
// Запуск: node --test tests/photo-overlay-centering.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const source = readFileSync(
  fileURLToPath(new URL("../content/cart.js", import.meta.url)),
  "utf8"
);

function slice(from, to) {
  const start = source.indexOf(from);
  assert.ok(start >= 0, `не найден блок: ${from}`);
  const end = source.indexOf(to, start);
  assert.ok(end > start, `не найден конец блока: ${to}`);
  return source.slice(start, end);
}

function declarations(rule) {
  return rule.slice(rule.indexOf("{") + 1, rule.lastIndexOf("}"))
    .replace(/\/\*[\s\S]*?\*\//g, "");
}

test("фото-оверлей во всём viewport центрирует карточку по двум осям", () => {
  const base = declarations(slice("      .photo-overlay {", "      .photo-dialog {"));
  for (const decl of [
    "position: fixed", "inset: 0", "margin: 0", "width: 100vw", "height: 100vh",
    "max-width: none", "max-height: none", "z-index: 2147483005",
    "display: grid", "place-items: center"
  ]) {
    assert.match(base, new RegExp(decl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
      `в базовом стиле фото-модалки нет «${decl}»`);
  }
  assert.doesNotMatch(base, /#[0-9a-f]{3,6}\b/i);
});

test("Popover API: сброшены UA-размеры и auto-отступы фото-оверлея", () => {
  const match = source.match(/\.photo-overlay\[popover\], \.photo-overlay:popover-open \{[\s\S]*?\}/);
  assert.ok(match, "не найдено правило сброса UA-стилей [popover] для фото");
  assert.match(match[0], /\.photo-overlay\[popover\]/);
  assert.match(match[0], /\.photo-overlay:popover-open/);

  const css = declarations(match[0]);
  for (const decl of [
    "inset: 0", "margin: 0", "width: 100vw", "height: 100vh",
    "max-width: none", "max-height: none"
  ]) {
    assert.match(css, new RegExp(decl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
      `в состоянии :popover-open нет «${decl}»`);
  }
  // Старый неполный сброс (только inset/margin) больше не используется.
  assert.doesNotMatch(source, /\.photo-overlay:popover-open\s*\{\s*inset:\s*0;\s*margin:\s*0;\s*\}/);
});

test("совместимость с top layer: closed/open через setTopLayer, анимации cf-* на месте", () => {
  const open = slice("  function openLightbox(src, title) {", "  function closeLightbox() {");
  assert.match(open, /setTopLayer\(photoOverlay, true\)/);
  assert.match(open, /replayOpenAnim\(photoOverlay, "cf-anim-fade"\)/);
  assert.match(open, /replayOpenAnim\(\$\("\.photo-dialog"\), "cf-anim-pop"\)/);

  const close = slice("  function closeLightbox() {", "  // --- Плоский список результатов");
  assert.match(close, /setTopLayer\(photoOverlay, false\)/);
  assert.match(close, /photoOverlay\.classList\.remove\("cf-anim-fade"\)/);
  assert.match(close, /dialog\.classList\.remove\("cf-anim-pop"\)/);
});

test("закрытие по Esc и клику по фону сохранено", () => {
  const keydown = slice('  document.addEventListener("keydown", (e) => {', "  // --- Инъекция в модальное окно");
  assert.match(keydown, /if \(state\.lightbox\) closeLightbox\(\)/);
  assert.match(source, /if \(state\.lightbox && e\.target === photoOverlay\) closeLightbox\(\)/);
  assert.match(source, /data-act="photo-close"/);
});
