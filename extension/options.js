// Полная страница настроек CFMod.
// Здесь только уникальные настройки: глобальные значения оформления заказов
// и диагностика. Реестр поставщиков, сессии, проверка и номенклатура
// редактируются в модалке CRM через плавающую шестерёнку.
// Общие токены/компоненты подключаются из shared/ui.
import { injectUiStyles } from "./shared/ui/styles.js";
import { normalizeOrderDefaults } from "./shared/order-options.js";

injectUiStyles(document);

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

let state = {
  settings: null
};

async function send(message) {
  try {
    return await chrome.runtime.sendMessage(message);
  } catch (_) {
    return { ok: false, error: "Расширение недоступно — обновите страницу настроек." };
  }
}

function showDiag(text) {
  const out = $("#diagOutput");
  out.style.display = "block";
  out.textContent = text;
}

async function loadSettings() {
  const res = await send({ type: "GET_STATE" });
  if (!res || !res.ok) throw new Error(res?.error || "Не удалось загрузить настройки");
  state.settings = res.settings;
  // Сервер — источник истины для КП; локальные настройки остаются fallback.
  const server = await send({ type: "KP_PRICING_GET" });
  if (server && server.ok && server.kpPricing && typeof server.kpPricing === "object") {
    state.settings = { ...state.settings, kpPricing: server.kpPricing };
  }
  renderAll();
}

function renderAll() {
  if (!state.settings) return;
  renderOrderOptions();
  renderPricing();
}

async function saveAndReload(patch) {
  const res = await send({ type: "SAVE_SETTINGS", settings: patch });
  if (!res || !res.ok) throw new Error(res?.error || "Не удалось сохранить");
  state.settings = res.settings;
  renderAll();
  return res.settings;
}

async function saveKpPricing(next) {
  // Сервер — источник истины. Сначала сохраняем на сервер, затем зеркалим локально для offline fallback.
  const server = await send({ type: "KP_PRICING_SAVE", kpPricing: next });
  if (!server || !server.ok) {
    throw new Error((server && server.error) || "Не удалось сохранить настройки КП на сервере");
  }
  const saved = (server.kpPricing && typeof server.kpPricing === "object") ? server.kpPricing : next;
  const local = await send({ type: "SAVE_SETTINGS", settings: { kpPricing: saved } });
  if (!local || !local.ok) {
    // Сервер уже сохранил — отразим в UI, но предупредим про локальное зеркало.
    state.settings = { ...(state.settings || {}), kpPricing: saved };
    renderAll();
    throw new Error((local && local.error) || "КП сохранён на сервере, но не удалось обновить локальный кэш");
  }
  state.settings = local.settings || { ...(state.settings || {}), kpPricing: saved };
  renderAll();
  return state.settings;
}

// --- вкладки ---
$$(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    $$(".tab").forEach((t) => t.classList.remove("active"));
    $$(".panel").forEach((p) => p.classList.remove("active"));
    tab.classList.add("active");
    // Панель может отсутствовать (старые вкладки поставщиков и общих
    // настроек удалены) — переключение не должно падать.
    $(`[data-panel="${tab.dataset.tab}"]`)?.classList.add("active");
  });
});

// --- Оформление заказов: только глобальные значения по умолчанию ---
function renderOrderOptions() {
  const def = normalizeOrderDefaults(state.settings.orderDefaults);
  $("#orderDefaultFulfillment").value = def.fulfillment;
  $("#orderDefaultPayment").value = def.payment;
}

// Обработчики вешаются один раз, а не при каждом renderAll(),
// чтобы не накапливать дубли при сохранении настроек.
$("#orderDefaultFulfillment").addEventListener("change", () => {
  const def = normalizeOrderDefaults(state.settings.orderDefaults);
  saveAndReload({ orderDefaults: { ...def, fulfillment: $("#orderDefaultFulfillment").value } });
});

$("#orderDefaultPayment").addEventListener("change", () => {
  const def = normalizeOrderDefaults(state.settings.orderDefaults);
  saveAndReload({ orderDefaults: { ...def, payment: $("#orderDefaultPayment").value } });
});

// --- Доступ к сайтам поставщиков (необязательные разрешения) ---
// chrome.permissions.request доступен только со страницы расширения и только
// из жеста пользователя, поэтому кнопки живут здесь, а не в панели CRM.
const SUPPLIER_HOSTS = [
  { label: "Moba", pattern: "https://*.moba.ru/*" },
  { label: "Liberti", pattern: "https://liberti.ru/*" },
  { label: "Liberti (поддомены)", pattern: "https://*.liberti.ru/*" },
  { label: "MLService", pattern: "https://mlservice.pro/*" },
  { label: "PartsDirect", pattern: "https://www.partsdirect.ru/*" },
  { label: "PartsDirect (без www)", pattern: "https://partsdirect.ru/*" },
  { label: "Remag", pattern: "https://remag-opt.ru/*" },
  { label: "Remag (поддомены)", pattern: "https://*.remag-opt.ru/*" }
];

async function hostAccessGranted(pattern) {
  try {
    if (!(chrome.permissions && chrome.permissions.contains)) return true;
    return await chrome.permissions.contains({ origins: [pattern] });
  } catch (_) {
    return false;
  }
}

async function renderHostAccess() {
  const host = $("#hostAccess");
  if (!host) return;
  host.textContent = "";
  for (const item of SUPPLIER_HOSTS) {
    const granted = await hostAccessGranted(item.pattern);
    const row = document.createElement("div");
    row.className = "host-row";
    const name = document.createElement("span");
    name.className = "host-name";
    name.textContent = item.label;
    const state = document.createElement("span");
    state.className = "channel-state " + (granted ? "is-ok" : "is-idle");
    state.textContent = granted ? "доступ есть" : "нет доступа";
    row.append(name, state);
    if (!granted) {
      const button = document.createElement("button");
      button.className = "btn cf-btn btn-default";
      button.textContent = "Выдать доступ";
      button.addEventListener("click", async () => {
        button.disabled = true;
        try {
          await chrome.permissions.request({ origins: [item.pattern] });
        } catch (_) {
          /* отказ пользователя — статус останется прежним */
        }
        button.disabled = false;
        renderHostAccess();
      });
      row.appendChild(button);
    }
    host.appendChild(row);
  }
}

// --- Состояние каналов связи ---
function channelTimeLabel(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value <= 0) return "ещё не было попыток";
  const date = new Date(value);
  return `${date.toLocaleDateString("ru-RU")} ${date.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}`;
}

async function renderChannels() {
  const host = $("#channelStatus");
  if (!host) return;
  host.textContent = "Проверяю…";
  const res = await send({ type: "CHANNEL_STATUS_GET" });
  if (!res || !res.ok) {
    host.textContent = "Не удалось прочитать состояние каналов.";
    return;
  }
  host.textContent = "";
  const labels = res.labels || {};
  const channels = res.channels || {};
  for (const key of Object.keys(labels)) {
    const item = channels[key];
    const row = document.createElement("div");
    row.className = "channel-row";
    const name = document.createElement("span");
    name.className = "channel-name";
    name.textContent = labels[key];
    const state = document.createElement("span");
    state.className = "channel-state " + (item ? (item.ok ? "is-ok" : "is-fail") : "is-idle");
    state.textContent = !item ? "нет данных" : item.ok ? "работает" : "ошибка";
    const detail = document.createElement("span");
    detail.className = "channel-detail";
    detail.textContent = item
      ? `${channelTimeLabel(item.at)}${item.error ? " · " + item.error : ""}`
      : "";
    row.append(name, state, detail);
    host.appendChild(row);
  }
}

$("#refreshChannelsBtn")?.addEventListener("click", () => {
  renderChannels();
});

// --- Диагностика ---
$("#checkAuthBtn").addEventListener("click", async () => {
  const btn = $("#checkAuthBtn");
  btn.disabled = true;
  btn.textContent = "Проверяю…";
  try {
    const res = await send({ type: "AUTH_ALL" });
    if (res && res.ok) {
      showDiag(JSON.stringify(res.suppliers, null, 2));
    } else {
      showDiag("Ошибка: " + (res?.error || "неизвестная ошибка"));
    }
  } catch (e) {
    showDiag("Исключение: " + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "Проверить доступы поставщиков";
  }
});

$("#openCrmfixBtn").addEventListener("click", async () => {
  await send({ type: "OPEN_CRMFIX" });
});

// --- Инициализация ---
loadSettings().catch((e) => {
  console.error(e);
  showDiag("Ошибка загрузки: " + e.message);
});
renderChannels().catch(() => {});
renderHostAccess().catch(() => {});

// --- Коммерческое предложение: конструктор скидок и маржи (kpPricing) ---
const KP_DEFAULT = {
  minMargin: 0.25,
  discountTiers: [
    { minItems: 2, discount: 0.03 },
    { minItems: 3, discount: 0.05 },
    { minItems: 4, discount: 0.08 },
    { minItems: 5, discount: 0.1 }
  ],
  pricingMode: "smart",
  lineRules: { _default: { multiplier: 2, markup: 0, add: 590, rounding: "hundred-up", min: 0, max: null }, workRules: {} }
};

function escOpt(v) {
  return String(v == null ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function kpPricing() {
  const s = state.settings && state.settings.kpPricing;
  if (!s || typeof s !== "object") {
    return {
      minMargin: KP_DEFAULT.minMargin,
      discountTiers: KP_DEFAULT.discountTiers.map((t) => ({ ...t })),
      pricingMode: KP_DEFAULT.pricingMode,
      lineRules: { _default: { ...KP_DEFAULT.lineRules._default }, workRules: {} }
    };
  }
  const tiers = Array.isArray(s.discountTiers) && s.discountTiers.length
    ? s.discountTiers.map((t) => ({ minItems: Math.max(1, Math.floor(Number(t && t.minItems) || 0)), discount: Math.min(Math.max(Number(t && t.discount) || 0, 0), 0.95) })).sort((a, b) => a.minItems - b.minItems)
    : KP_DEFAULT.discountTiers.map((t) => ({ ...t }));
  const mm = Number(s.minMargin);
  const lineRules = (s.lineRules && typeof s.lineRules === "object") ? s.lineRules : { _default: { ...KP_DEFAULT.lineRules._default }, workRules: {} };
  return {
    minMargin: Number.isFinite(mm) ? Math.min(Math.max(mm, 0), 0.95) : KP_DEFAULT.minMargin,
    discountTiers: tiers,
    pricingMode: s.pricingMode === "legacy" ? "legacy" : "smart",
    lineRules: {
      _default: { ...KP_DEFAULT.lineRules._default, ...((lineRules && lineRules._default) || {}) },
      ...(lineRules || {}),
      workRules: (lineRules && lineRules.workRules && typeof lineRules.workRules === "object") ? lineRules.workRules : {}
    }
  };
}

function renderPricing() {
  const host = $("#kpPricing");
  if (!host) return;
  const p = kpPricing();
  const marginPct = Math.round(p.minMargin * 100);
  const rows = p.discountTiers.map((tier, index) => `
    <tr>
      <td><input type="number" min="1" step="1" value="${tier.minItems}" data-kp="minItems" data-index="${index}" aria-label="С какого количества позиций"></td>
      <td><input type="number" min="0" max="95" step="0.5" value="${Math.round(tier.discount * 1000) / 10}" data-kp="discount" data-index="${index}" aria-label="Скидка, %"></td>
      <td style="color:var(--cf-text-2);font-size:12px;">с ${tier.minItems}-й позиции → ${Math.round(tier.discount * 1000) / 10}%</td>
      <td><button type="button" class="btn cf-btn btn-default" data-kp-remove="${index}">Удалить</button></td>
    </tr>`).join("");
  const defRule = (p.lineRules && p.lineRules._default) || KP_DEFAULT.lineRules._default;
  host.innerHTML = `
    <div class="field" style="max-width:240px;margin-bottom:14px;">
      <label>Минимальная маржа, %</label>
      <input type="number" min="0" max="95" step="1" value="${marginPct}" data-kp-margin="1" aria-label="Минимальная маржа, %">
      <small style="color:var(--cf-text-2);">Минимальный итог = себестоимость ÷ (1 − маржа). Сейчас ${marginPct}%.</small>
    </div>

    <div class="field" style="max-width:320px;margin-bottom:14px;">
      <label>Режим цены позиции</label>
      <select class="cf-select" data-kp-mode="1" aria-label="Режим формирования цены">
        <option value="smart" ${p.pricingMode === "legacy" ? "" : "selected"}>Гибкий движок КП (умный)</option>
        <option value="legacy" ${p.pricingMode === "legacy" ? "selected" : ""}>Legacy (старая таблица)</option>
      </select>
      <small style="color:var(--cf-text-2);">Legacy оставлен для совместимости. Smart использует lineRules/условия.</small>
    </div>

    <div class="field" style="max-width:520px;margin-bottom:14px;">
      <label>Базовое правило цены (_default)</label>
      <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;">
        <label style="font-size:12px;color:var(--cf-text-2);">Множитель ×<input type="number" min="0" step="0.05" value="${escOpt(defRule.multiplier ?? 2)}" data-kp-lr="_default" data-kp-key="multiplier"></label>
        <label style="font-size:12px;color:var(--cf-text-2);">Надбавка +, ₽ (можно убрать / 0; пусто = 0)<input type="number" step="10" value="${escOpt(defRule.add ?? 590)}" data-kp-lr="_default" data-kp-key="add"></label>
        <label style="font-size:12px;color:var(--cf-text-2);">Наценка, ₽<input type="number" step="10" value="${escOpt(defRule.markup ?? 0)}" data-kp-lr="_default" data-kp-key="markup"></label>
      </div>
      <small style="color:var(--cf-text-2);">Расширенные поля (rounding/min/max/flagMultipliers/conditions/custom workRules) сохраняются и не стираются при сохранении на этой странице.</small>
    </div>

    <h3 style="font-size:13px;margin:8px 0 6px;">Конструктор скидок за комплекс</h3>
    <table class="crmfix-settings-table" style="width:100%;border-collapse:collapse;font-size:13px;">
      <thead><tr><th align="left">От скольких позиций</th><th align="left">Скидка, %</th><th align="left">Что получится</th><th></th></tr></thead>
      <tbody>${rows || `<tr><td colspan="4" style="color:var(--cf-text-2);padding:8px;">Нет порогов — скидки нет. Добавьте порог.</td></tr>`}</tbody>
    </table>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;">
      <button type="button" class="btn cf-btn btn-default" data-kp-add="1">+ Добавить порог</button>
      <button type="button" class="btn cf-btn btn-default" data-kp-reset="1">Сбросить по умолчанию</button>
    </div>
    <p style="color:var(--cf-text-2);font-size:12px;margin-top:8px;">
      По умолчанию: 2→3%, 3→5%, 4→8%, 5→10%; мин. маржа 25%. Пороги сортируются; скидка не уменьшается с ростом количества.
    </p>`;

  const onKpSave = (next) => {
    void saveKpPricing(next).catch((err) => {
      showDiag("Ошибка сохранения КП: " + ((err && err.message) || err));
      renderPricing();
    });
  };

  const margin = host.querySelector("[data-kp-margin]");
  margin?.addEventListener("change", () => {
    const parsed = Number(margin.value);
    const minMargin = Math.min(Math.max(Number.isFinite(parsed) ? parsed / 100 : p.minMargin, 0), 0.95);
    onKpSave({ ...p, minMargin });
  });

  host.querySelector("[data-kp-mode]")?.addEventListener("change", (e) => {
    onKpSave({ ...p, pricingMode: e.target.value === "legacy" ? "legacy" : "smart" });
  });

  host.querySelectorAll("[data-kp-lr]").forEach((el) => el.addEventListener("change", () => {
    const scope = el.dataset.kpLr;
    const key = el.dataset.kpKey;
    if (!scope || !key) return;
    const parsed = Number(el.value);
    if (!Number.isFinite(parsed)) return;
    const lineRules = { ...(p.lineRules || {}), _default: { ...((p.lineRules && p.lineRules._default) || {}) }, workRules: { ...((p.lineRules && p.lineRules.workRules) || {}) } };
    if (scope === "_default") lineRules._default[key] = parsed;
    else lineRules.workRules[scope] = { ...(lineRules.workRules[scope] || {}), [key]: parsed };
    onKpSave({ ...p, lineRules });
  }));

  host.querySelectorAll("[data-kp]").forEach((el) => el.addEventListener("change", () => {
    const index = Number(el.dataset.index);
    const key = el.dataset.kp;
    if (!Number.isInteger(index) || index < 0 || index >= p.discountTiers.length) return;
    const tiers = p.discountTiers.map((t) => ({ ...t }));
    if (key === "minItems") tiers[index].minItems = Math.max(1, Math.floor(Number(el.value) || 1));
    else if (key === "discount") tiers[index].discount = Math.min(Math.max((Number(el.value) || 0) / 100, 0), 0.95);
    tiers.sort((a, b) => a.minItems - b.minItems);
    let max = 0;
    for (const tier of tiers) { if (tier.discount < max) tier.discount = max; max = tier.discount; }
    onKpSave({ ...p, discountTiers: tiers });
  }));

  host.querySelectorAll("[data-kp-remove]").forEach((el) => el.addEventListener("click", () => {
    const index = Number(el.dataset.kpRemove);
    if (!Number.isInteger(index)) return;
    onKpSave({ ...p, discountTiers: p.discountTiers.filter((_, i) => i !== index).map((t) => ({ ...t })) });
  }));

  host.querySelector("[data-kp-add]")?.addEventListener("click", () => {
    const tiers = p.discountTiers.map((t) => ({ ...t }));
    const maxMin = tiers.reduce((acc, t) => Math.max(acc, t.minItems), 0);
    const maxDisc = tiers.reduce((acc, t) => Math.max(acc, t.discount), 0);
    tiers.push({ minItems: maxMin + 1, discount: maxDisc });
    tiers.sort((a, b) => a.minItems - b.minItems);
    onKpSave({ ...p, discountTiers: tiers });
  });

  host.querySelector("[data-kp-reset]")?.addEventListener("click", () => {
    // Сброс к адекватным дефолтам (включая pricingMode/lineRules), но без молчаливой потери при ошибке.
    onKpSave({
      minMargin: KP_DEFAULT.minMargin,
      discountTiers: KP_DEFAULT.discountTiers.map((t) => ({ ...t })),
      pricingMode: KP_DEFAULT.pricingMode,
      lineRules: { _default: { ...KP_DEFAULT.lineRules._default }, workRules: {} }
    });
  });
}
