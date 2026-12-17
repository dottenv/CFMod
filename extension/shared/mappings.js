// Правила классификации незнакомой номенклатуры.
// Чистые функции без chrome.* — их можно проверять отдельно от service worker.
import { normName } from "./reconcile.js";

/**
 * Нормализует сохранённые правила.
 * Ключ — нормализованное название из заказа поставщика, поэтому регистр,
 * лишние пробелы и «ё» не мешают повторно применять настройку.
 */
function text(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

/**
 * Список справочника [{id,name}]: убирает мусор и дубли по id/name.
 * Принимает как уже нормализованные записи, так и сырые строки OData/API
 * (Id/Name), поэтому подходит и для works правила, и для моделей/работ
 * из PART_OPTIONS.
 */
export function normalizeOptionList(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const ids = new Set();
  const names = new Set();
  for (const raw of value) {
    const row = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const id = text(row.id ?? row.Id);
    let name = text(row.name ?? row.Name);
    if (!name) name = id;
    if (!id && !name) continue;
    const idKey = id ? normName(id) : "";
    const nameKey = name ? normName(name) : "";
    if ((idKey && ids.has(idKey)) || (nameKey && names.has(nameKey))) continue;
    if (idKey) ids.add(idKey);
    if (nameKey) names.add(nameKey);
    out.push({ id, name });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, "ru"));
}

export function normalizePartMappings(value) {
  const out = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;

  for (const [key, raw] of Object.entries(value)) {
    const mapping = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const name = String(mapping.name || key || "").trim();
    if (!name) continue;
    const typeId = text(mapping.typeId);
    if (!typeId) continue;

    out[normName(name)] = {
      name,
      // Пустая строка — группа «Склад» (в CrmFix это FolderId: null).
      folderId: mapping.folderId ? String(mapping.folderId) : "",
      folderName: String(mapping.folderName || "").trim(),
      typeId,
      // Незнакомая модель и работы хранятся в правиле. Старые записи без
      // этих полей остаются валидными: "", "" и [] соответственно.
      deviceModel: text(mapping.deviceModel),
      deviceModelId: text(mapping.deviceModelId),
      works: normalizeOptionList(mapping.works),
      updatedAt: mapping.updatedAt || new Date().toISOString()
    };
  }
  return out;
}

/** Правило для названия из заказа или null, если его ещё не задавали. */
export function mappingFor(settings, name) {
  const map = (settings && settings.partMappings) || {};
  const mapping = map[normName(name)];
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)) return null;
  return {
    ...mapping,
    deviceModel: text(mapping.deviceModel),
    deviceModelId: text(mapping.deviceModelId),
    works: normalizeOptionList(mapping.works)
  };
}
