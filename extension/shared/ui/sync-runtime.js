/**
 * Генератор единой UI-системы CFMod.
 *
 * Источник истины — tokens.css и components.css. Скрипт пересобирает
 * shared/ui/styles.js (ES-модуль с UI_CSS / injectUiStyles). Классический
 * бандл для content-скриптов собирает scripts/build-content.mjs.
 *
 * Запуск: node shared/ui/sync-runtime.js  (из корня crmfix-extension)
 */
const fs = require("node:fs");
const path = require("node:path");

const uiDir = __dirname;

const read = (name) => fs.readFileSync(path.join(uiDir, name), "utf8").trimEnd();
const esc = (css) => css.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${");

const tokensCss = read("tokens.css");
const componentsCss = read("components.css");

const stylesJs = `/**
 * CFMod UI style system — СГЕНЕРИРОВАНО из tokens.css + components.css.
 * Не редактировать вручную: node shared/ui/sync-runtime.js
 */
export const UI_STYLE_ID = "cf-ui-styles";

export const TOKENS_CSS = \`${esc(tokensCss)}\`;

export const COMPONENTS_CSS = \`${esc(componentsCss)}\`;

export const UI_CSS = \`\${TOKENS_CSS}\\n\${COMPONENTS_CSS}\`;

/**
 * Idempotentная инъекция стилей в Document или ShadowRoot.
 * Стиль вставляется ПЕРВЫМ, чтобы локальные правила компонента могли
 * переопределить базовые правила без !important.
 */
export function injectUiStyles(target = document) {
  if (!target) return;
  // Document, ShadowRoot или элемент внутри любого из них — сводим к корню.
  const root = typeof target.getRootNode === "function" ? target.getRootNode() : target;
  if (!root || typeof root.querySelector !== "function") return;
  if (root.querySelector("#" + UI_STYLE_ID)) return;
  const owner = root.ownerDocument || (typeof document !== "undefined" ? document : null);
  if (!owner || typeof owner.createElement !== "function") return;
  const style = owner.createElement("style");
  style.id = UI_STYLE_ID;
  style.textContent = UI_CSS;
  const parent = root.head || root.documentElement || root;
  if (parent.insertBefore) parent.insertBefore(style, parent.firstChild);
  else parent.appendChild(style);
}
`;
fs.writeFileSync(path.join(uiDir, "styles.js"), stylesJs, "utf8");

console.log("UI styles синхронизирован: shared/ui/styles.js");
