/**
 * Человеческие тексты сетевых ошибок для интерфейса расширения.
 *
 * Chrome при таймауте `AbortController` бросает `signal is aborted without
 * reason` — пользователю нужен не этот текст, а причина и что делать.
 * Чистые функции: никаких chrome.* и DOM.
 */

/** Сколько секунд ждали — для текста таймаута. */
function secondsOf(timeoutMs) {
  const value = Number(timeoutMs);
  return Number.isFinite(value) && value > 0 ? Math.round(value / 1000) : 0;
}

export function networkErrorText(err, options = {}) {
  const subject = String(options.subject || "Сервер CFMod");
  const seconds = secondsOf(options.timeoutMs);
  const raw = String(err && err.message ? err.message : err == null ? "" : err).trim();
  const name = String((err && err.name) || "");

  const aborted =
    name === "AbortError" ||
    name === "TimeoutError" ||
    /aborted without reason|operation was aborted|signal is aborted/i.test(raw);
  if (aborted) {
    return seconds
      ? `${subject} не ответил за ${seconds} с. Проверьте, что локальный сервер запущен.`
      : `${subject} не ответил. Проверьте, что локальный сервер запущен.`;
  }

  if (/failed to fetch|networkerror|load failed|err_connection|err_network/i.test(raw)) {
    return `${subject} недоступен: проверьте, что он запущен и туннель CloudPub активен.`;
  }

  return raw || `${subject}: ошибка соединения`;
}
