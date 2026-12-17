/**
 * Последнее состояние каналов связи — для страницы настроек.
 *
 * Раньше сбои `remote`/`courier`/`schedule`/`crmfix` глушились в
 * `catch (_) { /* тихо *\/ }`, и пользователь видел «ничего не происходит».
 * Теперь каждый канал пишет сюда результат последней попытки: время, ok/fail
 * и понятный текст ошибки. Значение небольшое (без токенов и данных заказов)
 * и живёт в chrome.storage.local.
 */

export const CHANNEL_STATUS_KEY = "cfChannelStatus";

export const CHANNEL_LABELS = Object.freeze({
  remote: "Сервер синхронизации",
  courier: "Курьер",
  schedule: "График",
  crmfix: "CrmFix API"
});

const CHANNELS = Object.keys(CHANNEL_LABELS);

/** Чистая нормализация прочитанного значения (для тестов и чтения). */
export function normalizeChannelStatus(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  const result = {};
  for (const channel of CHANNELS) {
    const item = source[channel];
    if (!item || typeof item !== "object") continue;
    result[channel] = {
      ok: item.ok === true,
      at: Number(item.at) > 0 ? Number(item.at) : 0,
      error: typeof item.error === "string" ? item.error.slice(0, 300) : ""
    };
  }
  return result;
}

// CrmFix отвечает десятки раз в минуту: одинаковый успех не переписываем
// в storage чаще, чем раз в 15 секунд (ошибка пишется всегда).
const lastWrite = new Map();
const WRITE_THROTTLE_MS = 15_000;

/** Записать результат попытки; ошибки хранилища не должны ломать канал. */
export async function recordChannelStatus(channel, { ok, error = "", at = Date.now() } = {}) {
  if (!CHANNELS.includes(channel)) return;
  const previous = lastWrite.get(channel);
  const stamp = Number(at) || Date.now();
  if (previous && previous.ok === (ok === true) && stamp - previous.at < WRITE_THROTTLE_MS) return;
  lastWrite.set(channel, { ok: ok === true, at: stamp });
  try {
    const stored = await chrome.storage.local.get({ [CHANNEL_STATUS_KEY]: {} });
    const status = normalizeChannelStatus(stored[CHANNEL_STATUS_KEY]);
    status[channel] = {
      ok: ok === true,
      at: stamp,
      error: ok === true ? "" : String(error || "").slice(0, 300)
    };
    await chrome.storage.local.set({ [CHANNEL_STATUS_KEY]: status });
  } catch (_) {
    /* storage недоступен — диагностика не критична */
  }
}

export async function readChannelStatus() {
  try {
    const stored = await chrome.storage.local.get({ [CHANNEL_STATUS_KEY]: {} });
    return { ok: true, labels: { ...CHANNEL_LABELS }, channels: normalizeChannelStatus(stored[CHANNEL_STATUS_KEY]) };
  } catch (_) {
    return { ok: true, labels: { ...CHANNEL_LABELS }, channels: {} };
  }
}
