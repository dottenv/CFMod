// CFMod — QR привязки мессенджера внутри диалога «Авторизация в мессенджере».
// Диалог динамический (Ant Design / Radix), поэтому ищем его по тексту через
// контракт window.__cfMessengerQr (shared/messenger-qr/index.js). Никаких
// сетевых запросов, хранилищ и телеметрии: QR собирается локально.
(() => {
  "use strict";

  if (window.__crmfixMessengerQrMounted) return;
  window.__crmfixMessengerQrMounted = true;

  const BLOCK_SELECTOR = '[data-cf="messenger-qr"]';
  const STYLE_ID = "cf-messenger-qr-styles";
  const DIALOG_TITLE = "Авторизация в мессенджере";
  const SCAN_BUTTON_TEXT = "Ожидаем сканирование QR-кода клиентом";
  const QR_TITLE = "QR-код для привязки мессенджера";
  const QR_ALT = "QR-код для привязки мессенджера";
  const QR_ERROR = "Не удалось получить код сервисного центра";

  const QR_CSS = `
[data-cf="messenger-qr"] {
  margin: var(--cf-space-3) 0;
  padding: var(--cf-space-3);
  border: 1px solid var(--cf-border);
  border-radius: var(--cf-radius);
  background: var(--cf-soft-2);
  color: var(--cf-text);
  font-family: var(--cf-font);
  font-size: var(--cf-font-size);
  line-height: var(--cf-line-height);
}
[data-cf="messenger-qr"] .cf-messenger-qr__title {
  margin-bottom: var(--cf-space-2);
  color: var(--cf-text-3);
  font-weight: 600;
}
[data-cf="messenger-qr"] .cf-messenger-qr__img {
  display: block;
  width: 180px;
  height: auto;
  max-width: 100%;
  margin: 0 auto var(--cf-space-2);
  border: 1px solid var(--cf-border-soft);
  border-radius: var(--cf-radius-sm);
  background: var(--cf-white);
}
[data-cf="messenger-qr"] .cf-messenger-qr__error {
  color: var(--cf-err);
}`;

  // Токены cf-* публикует branding.js; при его отсутствии переменные просто
  // не применятся — блок останется в нативном потоке диалога и не сломает его.
  function ensureStyles(node) {
    try {
      if (window.__cfUi && typeof window.__cfUi.injectUiStyles === "function") {
        window.__cfUi.injectUiStyles(node);
      }
      const root = node && typeof node.getRootNode === "function" ? node.getRootNode() : document;
      if (!root || typeof root.querySelector !== "function") return;
      if (root.querySelector(`#${STYLE_ID}`)) return;
      const owner = root.ownerDocument || document;
      const style = owner.createElement("style");
      style.id = STYLE_ID;
      style.textContent = QR_CSS;
      const parent = root.head || root.documentElement || root;
      if (parent.insertBefore) parent.insertBefore(style, parent.firstChild);
      else parent.appendChild(style);
    } catch (_) {
      /* стили необязательны */
    }
  }

  function requestCode() {
    return new Promise((resolve) => {
      try {
        if (typeof chrome === "undefined" || !chrome.runtime || typeof chrome.runtime.sendMessage !== "function") {
          resolve(null);
          return;
        }
        chrome.runtime.sendMessage({ type: "MESSENGER_QR_CODE" }, (response) => {
          try {
            if (chrome.runtime.lastError) {
              resolve(null);
              return;
            }
          } catch (_) {
            /* lastError недоступен — продолжаем по ответу */
          }
          resolve(response && response.ok && typeof response.code === "string" ? response.code : null);
        });
      } catch (_) {
        resolve(null);
      }
    });
  }

  function buildQrSrc(code) {
    if (!code) return null;
    try {
      const api = window.__cfMessengerQr;
      if (!api || typeof api.buildPayload !== "function" || typeof api.renderQrDataUrl !== "function") {
        return null;
      }
      const payload = api.buildPayload(code);
      if (!payload) return null;
      const src = api.renderQrDataUrl(payload, { size: 240 });
      return typeof src === "string" && /^data:image\//.test(src) ? src : null;
    } catch (_) {
      return null;
    }
  }

  function fillBlock(block, src) {
    block.textContent = "";

    const title = document.createElement("div");
    title.className = "cf-messenger-qr__title";
    title.textContent = QR_TITLE;
    block.appendChild(title);

    if (!src) {
      const error = document.createElement("div");
      error.className = "cf-messenger-qr__error";
      error.textContent = QR_ERROR;
      block.appendChild(error);
      return;
    }

    const img = document.createElement("img");
    img.className = "cf-messenger-qr__img";
    img.src = src;
    img.alt = QR_ALT;
    block.appendChild(img);
  }

  function findTitle(dialog) {
    const selectors = [".ant-modal-title", '[role="heading"]', "h1, h2, h3, h4, h5, h6", ".ant-modal-header"];
    for (const selector of selectors) {
      try {
        const el = dialog.querySelector(selector);
        if (el) return el;
      } catch (_) {
        /* некорректный селектор — пропускаем */
      }
    }
    const nodes = dialog.querySelectorAll("span, div, p");
    for (const el of nodes) {
      if (!el.children.length && String(el.textContent || "").trim() === DIALOG_TITLE) return el;
    }
    return null;
  }

  function findScanButton(dialog) {
    const nodes = dialog.querySelectorAll("button, [role='button'], span, div");
    for (const el of nodes) {
      if (String(el.textContent || "").trim().includes(SCAN_BUTTON_TEXT)) return el;
    }
    return null;
  }

  function insertBlock(dialog, block) {
    const title = findTitle(dialog);
    if (title && title.parentNode) {
      // Заголовок Ant Design лежит внутри .ant-modal-header: вставляем после
      // всей шапки, чтобы QR не оказался в одной строке с текстом заголовка.
      const header = typeof title.closest === "function" ? title.closest(".ant-modal-header") : null;
      const anchor = header && header.parentNode ? header : title;
      anchor.parentNode.insertBefore(block, anchor.nextSibling);
      return;
    }
    const button = findScanButton(dialog);
    if (button && button.parentNode) {
      button.parentNode.insertBefore(block, button);
      return;
    }
    dialog.appendChild(block);
  }

  function paint(dialog, code) {
    ensureStyles(dialog);
    const src = buildQrSrc(code);
    let block = dialog.querySelector(BLOCK_SELECTOR);

    // Повторная мутация: не добавляем второй блок, а обновляем только src.
    if (block && src) {
      const img = block.querySelector("img.cf-messenger-qr__img");
      if (img) {
        img.src = src;
        return;
      }
    }
    if (!block) {
      block = document.createElement("div");
      block.setAttribute("data-cf", "messenger-qr");
      insertBlock(dialog, block);
    }
    fillBlock(block, src);
  }

  const state = new WeakMap(); // dialog -> 'pending' | 'done'

  function scan() {
    const api = window.__cfMessengerQr;
    if (!api || typeof api.findDialogContainer !== "function") return;

    let dialog = null;
    try {
      dialog = api.findDialogContainer(document);
    } catch (_) {
      return;
    }
    if (!dialog || dialog.querySelector(BLOCK_SELECTOR)) return;
    if (state.get(dialog) === "pending") return;

    state.set(dialog, "pending");
    requestCode().then((code) => {
      state.set(dialog, "done");
      if (!dialog.isConnected) return;
      paint(dialog, code);
    });
  }

  let scanQueued = false;
  function scheduleScan() {
    if (scanQueued) return;
    scanQueued = true;
    Promise.resolve().then(() => {
      scanQueued = false;
      scan();
    });
  }

  if (document.body) {
    const observer = new MutationObserver(scheduleScan);
    observer.observe(document.body, { subtree: true, childList: true });
  }
  scan();
})();
