// СГЕНЕРИРОВАНО scripts/build-content.mjs. Не редактировать вручную.
(() => {
  "use strict";
  const GLOBAL = typeof window !== "undefined" && window ? window : globalThis;
  if (GLOBAL.__cfBridge) return;

  // shared/ui/bridge.js
  /**
   * Мост content → service worker: одно место для таймаута, повтора и текстов.
   *
   * Раньше `send`/`sendOnce` были скопированы в шесть content-скриптов, у трёх
   * из них не было таймаута вообще — зависший ответ фона оставлял вечный
   * спиннер. Теперь таймаут по умолчанию есть у всех, а текст ошибки тот же,
   * что у сетевых сбоев: «не ответил», а не техническая причина.
   *
   * Собирается в `content/generated/ui-bridge.js` (`window.__cfBridge`).
   */

  const BRIDGE_TIMEOUT_MS = 15000;
  const RETRY_TIMEOUT_MS = 5000;
  const RETRY_DELAY_MS = 350;

  /**
   * @param {object} options
   * @param {number} [options.timeoutMs]      таймаут одного запроса
   * @param {boolean} [options.retry]         повторить один раз при обрыве связи
   * @param {string} [options.timeoutText]    текст таймаута
   * @param {string} [options.brokenText]     текст обрыва связи
   * @param {string} [options.finalText]      текст после безуспешного повтора
   */
  function createBridge(options = {}) {
    const defaultTimeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : BRIDGE_TIMEOUT_MS;
    const retry = options.retry !== false;
    const timeoutText = options.timeoutText || "Нет ответа от расширения. Обновите страницу.";
    const brokenText = options.brokenText || "Связь с расширением прервалась. Обновите страницу.";
    const finalText = options.finalText || brokenText;
    const retryDelayMs = Number(options.retryDelayMs) >= 0 ? Number(options.retryDelayMs) : RETRY_DELAY_MS;

    function sendOnce(message, timeoutMs = defaultTimeoutMs) {
      return new Promise((resolve) => {
        let settled = false;
        const finish = (value) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          resolve(value);
        };
        const timer = setTimeout(() => {
          finish({ ok: false, error: timeoutText, transient: true });
        }, timeoutMs);
        try {
          chrome.runtime.sendMessage(message, (res) => {
            if (chrome.runtime.lastError) {
              finish({ ok: false, error: brokenText, transient: true });
              return;
            }
            finish(res);
          });
        } catch (_) {
          finish({ ok: false, error: brokenText, transient: true });
        }
      });
    }

    async function send(message, timeoutMs = defaultTimeoutMs) {
      let res = await sendOnce(message, timeoutMs);
      if (retry && res && res.transient) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
        res = await sendOnce(message, Math.min(timeoutMs, RETRY_TIMEOUT_MS));
      }
      if (!res) return { ok: false, error: timeoutText };
      if (res.transient && finalText) return { ...res, error: finalText };
      return res;
    }

    return { send, sendOnce, timeoutMs: defaultTimeoutMs };
  }

  GLOBAL.__cfBridge = Object.freeze({
    BRIDGE_TIMEOUT_MS,
    RETRY_TIMEOUT_MS,
    RETRY_DELAY_MS,
    createBridge
  });
})();
