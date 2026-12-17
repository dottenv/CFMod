
import { callParserHost, isHostMethod } from "../modules/suppliers/index.js";
import { askOffscreen } from "./offscreen.js";
import { missingAccessText, originPatternFor } from "../shared/host-access.js";

// Сайты поставщиков — необязательные разрешения. Без выданного доступа
// сетевой запрос дал бы невнятный «Failed to fetch», поэтому проверяем явно.
async function ensureParserAccess(origin) {
  const pattern = originPatternFor(origin);
  if (!pattern) return { ok: true };
  const api = typeof chrome !== "undefined" ? chrome.permissions : null;
  if (!api || typeof api.contains !== "function") return { ok: true };
  try {
    if (await api.contains({ origins: [pattern] })) return { ok: true };
  } catch (_) {
    return { ok: true };
  }
  return { ok: false, error: missingAccessText(origin), code: "HOST_ACCESS" };
}

// ---------- единый вызов парсера ----------
//
// Где выполнять метод, решается по capabilities парсера, а не по названию
// поставщика: host-методы (chrome.tabs/scripting) идут в background через
// callParserHost, остальные — в offscreen через универсальный PARSER_CALL.
// Всегда возвращается envelope { ok, data, meta? } | { ok:false, error, code? }.
export async function invokeParser(supplier, path, ctx = {}, args = {}) {
  const parserKey = supplier.parser || supplier.key;
  const mergedCtx = {
    origin: supplier.origin || "",
    label: supplier.label || supplier.parser || "",
    key: supplier.key || supplier.parser || "",
    ...(ctx || {})
  };
  const access = await ensureParserAccess(mergedCtx.origin);
  if (!access.ok) return access;
  if (isHostMethod(parserKey, path)) {
    return await callParserHost(parserKey, path, mergedCtx, args || {});
  }
  const env = await askOffscreen({
    type: "PARSER_CALL",
    parser: parserKey,
    path,
    ctx: mergedCtx,
    args: args || {}
  });
  if (!env || typeof env !== "object") {
    return { ok: false, error: "Парсер не ответил", code: "NO_RESPONSE" };
  }
  return env;
}
