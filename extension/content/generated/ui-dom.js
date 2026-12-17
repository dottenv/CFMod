// СГЕНЕРИРОВАНО scripts/build-content.mjs. Не редактировать вручную.
(() => {
  "use strict";
  const GLOBAL = typeof window !== "undefined" && window ? window : globalThis;
  if (GLOBAL.__cfUiDom) return;

  // shared/ui/dom.js
  /**
   * Мелкие DOM-хелперы для content-скриптов.
   *
   * Раньше `escapeHtml`, `spinnerNode` и `replayOpenAnim` были скопированы в
   * cart/orders/todo/cfmod-settings/reconcile-ui. Одна реализация — одно
   * поведение: экранирование одинаковое везде, анимация открытия не расходится.
   * Собирается в `content/generated/ui-dom.js` (`window.__cfUiDom`).
   */

  /** Экранирование текста для вставки в innerHTML. */
  function escapeHtml(value) {
    return String(value === null || value === undefined ? "" : value).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    })[c]);
  }

  /** Спиннер загрузки: `<span class="cf-spinner" aria-hidden="true">`. */
  function spinnerNode(className = "cf-spinner") {
    const node = document.createElement("span");
    node.className = className;
    node.setAttribute("aria-hidden", "true");
    return node;
  }

  /**
   * Перезапуск CSS-анимации открытия: повторное навешивание того же класса не
   * переигрывает @keyframes, поэтому класс снимается и возвращается в кадре.
   */
  function replayOpenAnim(el, className) {
    if (!el || !className || !el.classList) return;
    el.classList.remove(className);
    const add = () => el.classList.add(className);
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(add);
    else add();
  }

  GLOBAL.__cfUiDom = Object.freeze({
    escapeHtml,
    spinnerNode,
    replayOpenAnim
  });
})();
