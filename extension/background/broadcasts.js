// Рассылки админки: получаем активные элементы, показываем их в CRM или
// системным уведомлением. Ошибки сети не ломают офлайн-работу расширения.

import { BROADCAST_DEFAULT_URL } from "../shared/endpoints.js";
import { fetchBroadcasts } from "../shared/backend-client.js";
import { findCrmfixTab, sendToTab } from "./settings.js";

const BROADCASTS_ALARM = "cfmod-broadcasts-check";
const SHOWN_BROADCASTS_KEY = "shownBroadcastIds";
const BROADCAST_URLS_KEY = "broadcastUrls";
const SHOWN_BROADCAST_LIMIT = 200;
const BROADCASTS_PER_CHECK = 3;
const BROADCASTS_NOTIFY_PREFIX = "cfmod-broadcast-";

function safeBroadcastUrl(raw) {
  try {
    const u = new URL(String(raw || ""));
    if (u.protocol === "http:" || u.protocol === "https:") return u.toString();
  } catch (_) { /* невалидную ссылку просто не сохраняем */ }
  return BROADCAST_DEFAULT_URL;
}

/** Показать рассылку: системное уведомление, UI-плашку или advert-карточку. */
async function showBroadcast(item) {
  const id = String(item.id);
  const title = String(item.title || "CFMod: рассылка").slice(0, 200);
  const message = String(item.message || "Новая рассылка").slice(0, 500);

  // Advert-ветка целиком живёт в контент-скрипте: контент не делает fetch и
  // не знает публичный домен. Broadcast просто передаётся сообщением, а
  // дедупликация интервалов — в отдельном storage-пространстве (__cfAdverts).
  if (item.notification_type === "advert") {
    const tab = await findCrmfixTab();
    if (!tab) return false;
    try {
      const res = await sendToTab(tab.id, "crmfix", {
        type: "SHOW_REMOTE_ADVERT",
        broadcast: item
      });
      return Boolean(res && res.ok !== false);
    } catch (_) {
      return false;
    }
  }

  if (item.notification_type === "ui") {
    const tab = await findCrmfixTab();
    if (tab) {
      try {
        await sendToTab(tab.id, "crmfix", { type: "SHOW_BROADCAST_NOTIFICATION", broadcast: item });
        return true;
      } catch (_) {
        // Вкладка закрылась/перезагрузилась — fallback к системному уведомлению.
      }
    }
  }
  try {
    await chrome.notifications.create(`${BROADCASTS_NOTIFY_PREFIX}${id}`, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("icons/48.png"),
      title,
      message
    });
    return true;
  } catch (_) {
    return false;
  }
}

async function performBroadcastsCheck() {
  const result = await fetchBroadcasts();
  // Админка выключена/нет сети — молча выходим, плагин работает офлайн.
  if (!result || !result.ok || !Array.isArray(result.items)) {
    return { ok: false, count: 0, shown: 0 };
  }

  const stored = await chrome.storage.local.get({
    [SHOWN_BROADCASTS_KEY]: {},
    [BROADCAST_URLS_KEY]: {}
  });
  const shown =
    stored[SHOWN_BROADCASTS_KEY] && typeof stored[SHOWN_BROADCASTS_KEY] === "object"
      ? { ...stored[SHOWN_BROADCASTS_KEY] }
      : {};
  const urls =
    stored[BROADCAST_URLS_KEY] && typeof stored[BROADCAST_URLS_KEY] === "object"
      ? { ...stored[BROADCAST_URLS_KEY] }
      : {};

  let count = 0;
  for (const item of result.items) {
    if (count >= BROADCASTS_PER_CHECK) break;
    const id = item && item.id != null ? String(item.id) : "";
    if (!id || shown[id]) continue;
    if (!(await showBroadcast(item))) continue;
    shown[id] = true;
    urls[id] = safeBroadcastUrl(item.url);
    count += 1;
  }

  if (count) {
    const trimmed = {};
    const trimmedUrls = {};
    for (const id of Object.keys(shown).slice(-SHOWN_BROADCAST_LIMIT)) {
      trimmed[id] = true;
      if (urls[id]) trimmedUrls[id] = urls[id];
    }
    await chrome.storage.local.set({
      [SHOWN_BROADCASTS_KEY]: trimmed,
      [BROADCAST_URLS_KEY]: trimmedUrls
    });
  }
  return { ok: true, count, shown: Object.keys(shown).length };
}

async function syncBroadcastsAlarm() {
  const current = await chrome.alarms.get(BROADCASTS_ALARM);
  if (!current || current.periodInMinutes !== 1) {
    await chrome.alarms.create(BROADCASTS_ALARM, { periodInMinutes: 1, delayInMinutes: 0.5 });
  }
}

export {
  BROADCASTS_ALARM,
  BROADCAST_URLS_KEY,
  BROADCASTS_NOTIFY_PREFIX,
  performBroadcastsCheck,
  syncBroadcastsAlarm
};
