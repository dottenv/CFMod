

// ---------- offscreen: загрузка заказов поставщиков ----------
//
// После перезагрузки расширения chrome.offscreen.hasDocument() может вернуть
// true раньше, чем offscreen.js выполнит статические импорты и зарегистрирует
// onMessage. Тогда все параллельные PARSER_CALL получают один и тот же
// «Could not establish connection. Receiving end does not exist.».
// Считаем документ готовым только после ответа на OFFSCREEN_PING; если
// слушатель не появляется — пересоздаём документ, а не повторяем пустые отправки.

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function isNoReceiver(err) {
  const text = String((err && err.message) || err);
  return /Receiving end does not exist|Could not establish connection|message port closed|не отвечает|не ответила/i.test(text);
}

export async function pingOffscreen() {
  try {
    const res = await chrome.runtime.sendMessage({ target: "offscreen", type: "OFFSCREEN_PING" });
    return Boolean(res && res.ok);
  } catch (_) {
    return false;
  }
}

/** Ждём, пока module-скрипт offscreen повесит слушатель и ответит на ping. */
export async function waitOffscreenReady(timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  do {
    if (await pingOffscreen()) return true;
    await sleep(100);
  } while (Date.now() < deadline);
  return false;
}

export async function createOffscreenDocument() {
  if (!chrome.offscreen || !chrome.offscreen.createDocument) {
    throw new Error("Offscreen API недоступна в этой версии браузера.");
  }
  try {
    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["DOM_PARSER"],
      justification: "Разбор HTML страниц поставщиков для сверки заказов"
    });
  } catch (err) {
    // Документ мог появиться между hasDocument() и createDocument().
    if (!String(err).includes("Only a single offscreen")) throw err;
  }
}

export async function closeOffscreenDocument() {
  if (!chrome.offscreen || !chrome.offscreen.closeDocument) return;
  try {
    await chrome.offscreen.closeDocument();
  } catch (_) {
    /* документ уже закрыт */
  }
}

let offscreenCreating = null;
let offscreenReady = false;

async function openOffscreen() {
  let hasDocument = false;
  try {
    hasDocument = await chrome.offscreen.hasDocument();
  } catch (_) {
    /* старые версии Chrome */
  }
  if (!hasDocument) await createOffscreenDocument();
  if (await waitOffscreenReady()) return true;

  // Документ есть, но слушатель не отвечает — пересоздаём его один раз.
  await closeOffscreenDocument();
  await createOffscreenDocument();
  return await waitOffscreenReady();
}

export async function ensureOffscreen() {
  if (offscreenReady) return;
  if (offscreenCreating) return await offscreenCreating;
  offscreenCreating = openOffscreen()
    .then((ready) => {
      offscreenReady = Boolean(ready);
      if (!offscreenReady) throw new Error("Служебная страница расширения не отвечает.");
    })
    .finally(() => {
      offscreenCreating = null;
    });
  return await offscreenCreating;
}

/**
 * Отправить сообщение в offscreen. При отсутствии получателя сбрасываем флаг
 * готовности и повторяем: следующий ensureOffscreen() перепроверит документ
 * и при необходимости пересоздаст его, вместо четырёх одинаковых ошибок.
 */
export async function askOffscreen(message, attempts = 3) {
  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await ensureOffscreen();
      const res = await chrome.runtime.sendMessage({ target: "offscreen", ...message });
      if (res) return res;
      throw new Error("Служебная страница расширения не ответила.");
    } catch (err) {
      lastError = err;
      const noReceiver = isNoReceiver(err);
      if (noReceiver) offscreenReady = false;
      if (!noReceiver || attempt === attempts - 1) throw err;
      await sleep(200 * (attempt + 1));
    }
  }
  throw lastError;
}
