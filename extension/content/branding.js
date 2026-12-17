// CFMod branding для сайдбара CRMfix.
//
// Реальные селекторы, найденные на живой странице CRMfix (crmfix.ru, Ant Design + CSS-модули):
//   • сайдбар:    aside.ant-layout-sider
//                 (в развёрнутом/свёрнутом виде класс ant-layout-sider-collapsed,
//                  внутри — .ant-layout-sider-children; CSS-модуль даёт_class вида `_sider_rqoug_87`)
//   • логотип:    aside.ant-layout-sider [class*="_logo_"] > img[alt="Pedant.ru"]
//                 (img — inline-data SVG, который рисует «CF»; сам контейнер имел класс `_logo_19ni9_33`)
//   • версия:     aside.ant-layout-sider [class*="appVersion"] (было `_appVersion_rqoug_158`
//                 вместе с `_appVersionWidth_rqoug_166`), внутри <span> с билдом CRMfix,
//                 например «96a31325».
//
// Хэши CSS-модулей (_logo_xxxx, _appVersion_xxxx) меняются при каждой сборке CRMfix,
// поэтому в коде используются устойчивые части: `aside.ant-layout-sider`,
// `[class*="_logo_"]`, `[class*="appVersion"]` + текст «CF» / «CRMFIX» / «версия» /
// похожий на версию или хэш сборки как fallback.
//
// Правки идемпотентны и переживают перерисовку SPA: MutationObserver + страховочный
// интервал, как в content/panel.js. ORDER_PLACE и observePriceModal не трогаются.

(() => {
  "use strict";

  if (window.__cfmodBrandingMounted) return;
  window.__cfmodBrandingMounted = true;


  const BRAND = "CFMod";
  const AUTHOR = "by @globenvi";

  let manifest = {};
  try {
    manifest = chrome.runtime.getManifest() || {};
  } catch (_) {
    /* расширение могло перезагрузиться — покажем хоть что-то осмысленное */
  }
  const fullVersion = String(manifest.version_name || manifest.version || "").trim();
  const version = String(manifest.version || fullVersion || "").trim();
  const versionLine = `${BRAND} ${version || fullVersion || "unknown"}`;

  const uniq = (nodes) => Array.from(new Set(nodes));
  const ownText = (el) => {
    let out = "";
    for (const n of el.childNodes) if (n.nodeType === 3) out += n.nodeValue || "";
    return out.trim();
  };
  const isBrandText = (text) => /^(CF|CRMFIX)$/i.test(String(text || "").trim());
  const isVersionText = (text) => {
    const t = String(text || "").trim();
    if (!t || t.length > 120) return false;
    return (
      /CRMFIX|верс|version|build/i.test(t) ||
      /^(?:v?\d[\w.\-]*|[0-9a-f]{6,12})$/i.test(t)
    );
  };

  function findSider() {
    const nodes = uniq([
      ...document.querySelectorAll("aside.ant-layout-sider"),
      ...document.querySelectorAll("[class*='ant-layout-sider']"),
      ...document.querySelectorAll("aside[class*='sider'], aside[class*='sidebar'], [class*='_sider_']")
    ]);
    // Берём тот сайдбар, где реально есть логотип/блок версии.
    for (const node of nodes) {
      if (node.querySelector("[class*='_logo_'], [class*='appVersion'], [class*='AppVersion']")) return node;
    }
    return nodes.find((n) => n && n.tagName === "ASIDE") || nodes[0] || null;
  }

  function findLogo(sider) {
    if (!sider) return null;
    const candidates = uniq([
      ...sider.querySelectorAll("[class*='_logo_']"),
      ...sider.querySelectorAll("[class*='logo'], [class*='brand']"),
      ...Array.from(sider.querySelectorAll("img[alt='Pedant.ru'], img[src^='data:image/svg+xml']"))
        .map((img) => img.parentElement)
        .filter(Boolean)
    ]);
    for (const el of candidates) {
      if (el && el !== sider && (el.querySelector("img") || isBrandText(ownText(el)) || isBrandText(el.textContent))) {
        return el;
      }
    }
    // Fallback: листовой элемент с точным текстом «CF» / «CRMFIX».
    const leaves = Array.from(sider.querySelectorAll("*")).filter(
      (el) => el.children.length === 0 && isBrandText(el.textContent)
    );
    return leaves[0] || null;
  }

  function findVersionBox(sider) {
    if (!sider) return null;
    const usable = (el) =>
      el &&
      el !== sider &&
      !el.hasAttribute("data-cfmod-version-block") &&
      // closest() включает сам элемент: смотрим только предков, чтобы повторно
      // находить уже помеченный блок версии и восстанавливать его после перерисовки.
      !(el.parentElement && el.parentElement.closest("[data-cfmod-version]")) &&
      (/appversion/i.test(String(el.className || "")) || isVersionText(el.textContent));

    const byClass = Array.from(
      sider.querySelectorAll("[class*='appVersion'], [class*='AppVersion'], [class*='version'], [class*='Version']")
    ).filter(usable);
    if (byClass.length) return byClass[byClass.length - 1]; // версия — внизу сайдбара

    // Fallback: последний листовой элемент с текстом версии/сборки.
    const leaves = Array.from(sider.querySelectorAll("*")).filter(
      (el) => el.children.length === 0 && usable(el)
    );
    return leaves[leaves.length - 1] || null;
  }

  function applyLogo(logo) {
    if (!logo) return;
    logo.setAttribute("data-cfmod-logo", "1");

    // Оригинальный SVG-логотип оставляем в DOM (React всё равно может его перерисовать),
    // но скрываем — так перерисовка не вернёт старый «CF».
    const img = logo.querySelector("img");
    if (img) {
      img.style.setProperty("display", "none", "important");
      img.setAttribute("data-cfmod-original-logo", "1");
    }
    for (const n of logo.childNodes) {
      if (n.nodeType !== 3) continue;
      const raw = (n.nodeValue || "").trim();
      if (!raw) continue;
      logo.setAttribute("data-cfmod-original-logo-text", raw);
      if (isBrandText(raw)) n.nodeValue = " ";
    }

    let label = logo.querySelector("[data-cfmod-logo-label]");
    if (!label) {
      label = document.createElement("span");
      label.setAttribute("data-cfmod-logo-label", "1");
      label.setAttribute("title", `${BRAND} ${AUTHOR}`);
      Object.assign(label.style, {
        display: "block",
        width: "100%",
        textAlign: "center",
        font: "700 14px/1.2 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif",
        color: "#fff",
        letterSpacing: "-0.2px",
        whiteSpace: "nowrap",
        userSelect: "none"
      });
      logo.appendChild(label);
    }
    if (label.textContent !== BRAND) label.textContent = BRAND;
  }

  function applyVersion(box) {
    if (!box) return;
    box.setAttribute("data-cfmod-version", "1");

    // Исходный текст версии CRMfix не удаляем: читаем его при каждом проходе
    // (на случай смены билда) и показываем отдельной приглушённой строкой.
    let original = "";
    for (const child of Array.from(box.childNodes)) {
      if (child.nodeType === 3) {
        const t = (child.nodeValue || "").trim();
        if (t) original = t;
      } else if (child.nodeType === 1 && !child.hasAttribute("data-cfmod-version-block")) {
        const t = (child.textContent || "").trim();
        if (t && t.length < 120) original = t;
        child.style.setProperty("display", "none", "important");
      }
    }
    if (original) box.setAttribute("data-cfmod-original-version", original);
    else original = box.getAttribute("data-cfmod-original-version") || "";

    let block = box.querySelector("[data-cfmod-version-block]");
    if (!block) {
      block = document.createElement("div");
      block.setAttribute("data-cfmod-version-block", "1");
      block.style.textAlign = "center";
      block.style.lineHeight = "1.25";
      block.style.overflowWrap = "anywhere";

      const line1 = document.createElement("div");
      const line2 = document.createElement("div");
      const line3 = document.createElement("div");
      line1.setAttribute("data-cfmod-v1", "1");
      line2.setAttribute("data-cfmod-v2", "1");
      line3.setAttribute("data-cfmod-v3", "1");
      Object.assign(line1.style, { fontSize: "10px", fontWeight: "600", color: "#fff" });
      Object.assign(line2.style, { fontSize: "10px", color: "rgba(255,255,255,.72)", marginTop: "1px" });
      Object.assign(line3.style, { fontSize: "9px", color: "rgba(255,255,255,.45)", marginTop: "2px" });
      block.append(line1, line2, line3);
      box.appendChild(block);
    }
    block.setAttribute("title", fullVersion || versionLine);

    const line1 = block.querySelector("[data-cfmod-v1]");
    const line2 = block.querySelector("[data-cfmod-v2]");
    const line3 = block.querySelector("[data-cfmod-v3]");
    if (line1 && line1.textContent !== versionLine) line1.textContent = versionLine;
    if (line2 && line2.textContent !== AUTHOR) line2.textContent = AUTHOR;
    const originalLine = original ? `CRMFIX ${original}` : "CRMFIX";
    if (line3 && line3.textContent !== originalLine) line3.textContent = originalLine;
  }

  let applying = false;
  function applyAll() {
    if (applying) return;
    applying = true;
    try {
      const sider = findSider();
      if (!sider) return;
      sider.setAttribute("data-cfmod-branding", "1");
      applyLogo(findLogo(sider));
      applyVersion(findVersionBox(sider));
    } catch (_) {
      /* брендинг не должен ломать интерфейс CRMfix */
    } finally {
      applying = false;
    }
  }

  let scheduled = false;
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    const run = () => {
      scheduled = false;
      applyAll();
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
    else setTimeout(run, 16);
  }

  try {
    const observer = new MutationObserver(schedule);
    observer.observe(document.documentElement || document, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["class", "style", "src"]
    });
  } catch (_) {
    /* MutationObserver есть во всех поддерживаемых Chrome, но страховка ниже */
  }

  document.addEventListener("DOMContentLoaded", schedule, { once: true });
  window.addEventListener("load", schedule, { once: true });
  applyAll();
  [0, 400, 1200, 2500, 5000].forEach((delay) => setTimeout(schedule, delay));
  setInterval(schedule, 1500);
})();
