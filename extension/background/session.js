
import { findCrmfixTab, sendToTab } from "./settings.js";

// ---------- контекст CrmFix (токен + филиал) ----------

export const CRMFIX_LOGIN_REQUIRED = "Нет доступа к CrmFix. Откройте crmfix.ru и войдите в систему.";

/**
 * Живой контекст из открытой вкладки CRM. Важно различать два случая:
 *   • вкладка ответила ok:false — пользователь реально не вошёл (форма логина),
 *     сохранённый токен использовать НЕЛЬЗЯ;
 *   • ответа нет (вкладка загружается / скрипт не вставился) — можно один раз
 *     положиться на кэш, пока crmfix.js его не обновит.
 */
export async function liveCrmfixContext() {
  const tab = await findCrmfixTab();
  if (!tab) return null;
  try {
    const ctx = await sendToTab(tab.id, "crmfix", { type: "CRMFIX_GET_CONTEXT" });
    if (!ctx) return null;
    if (ctx.ok && ctx.token) {
      return { token: ctx.token, serviceCenterId: ctx.serviceCenterId || null, source: "tab" };
    }
    if (ctx.ok === false) return { loggedOut: true };
    return null;
  } catch (_) {
    return null;
  }
}

export async function hasCrmfixSession() {
  try {
    await getContext();
    return true;
  } catch (_) {
    return false;
  }
}

/** Единый guard для всех фоновых задач: без входа в CRM они не стартуют. */
export async function ensureCrmfixSession() {
  if (!(await hasCrmfixSession())) throw new Error(CRMFIX_LOGIN_REQUIRED);
}

export async function getContext() {
  const live = await liveCrmfixContext();
  if (live && live.token) return live;
  if (live && live.loggedOut) throw new Error(CRMFIX_LOGIN_REQUIRED);

  const stored = await chrome.storage.local.get({ crmfixAuth: null });
  const auth = stored.crmfixAuth;
  if (auth && auth.token) {
    return { token: auth.token, serviceCenterId: auth.serviceCenterId || null, source: "storage" };
  }

  throw new Error(CRMFIX_LOGIN_REQUIRED);
}
