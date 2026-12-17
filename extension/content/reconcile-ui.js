// CFMod — in-page окна подтверждения сверки/прихода и настройки незнакомой
// номенклатуры. Заменяет выпадающее меню плагина (popup/): логика рендера
// перенесена из popup/popup.js (renderCheck, renderSupplier, unknownList,
// updateApplyState) и popup/unknown.js.
//
// Монтаж: обычный content script (IIFE, без import), идемпотентный.
// Открытие: сообщение фона { type: "CFMOD_RECONCILE_READY" } либо вручную —
// window.__cfReconcileUi.open() (например, из таба настроек).
// Стили и палитра — только cf-* из shared/ui (мост window.__cfUi).
(() => {
  "use strict";

  // Защита от повторной инъекции.
  if (window.__cfReconcileUi) return;
  const HOST_ID = "cfmod-reconcile-ui";
  if (document.getElementById(HOST_ID)) return;

  const CHOOSE = "__choose__";
  const PENDING_KEY = "pendingUnknownParts";
  const ARM_TIMEOUT = 6000;

  const state = {
    auth: null,
    check: null,
    settings: null,
    pending: [],
    folders: [],
    types: [],
    models: [],
    works: [],
    drafts: {},
    busy: false,
    armed: false,
    armTimer: null,
    expanded: new Set(),
    log: []
  };

  // ---------- сообщения фона ----------

  const { send } = window.__cfBridge.createBridge({
    timeoutMs: 20000,
    retry: false,
    timeoutText: "Расширение не ответило — обновите страницу и повторите.",
    brokenText: "Расширение перезагружено — обновите страницу и повторите."
  });

  // ---------- хелперы ----------

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function spinnerEl() {
    const node = el("span", "cf-spinner");
    node.setAttribute("aria-hidden", "true");
    return node;
  }

  function norm(value) {
    return String(value || "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase()
      .replace(/ё/g, "е");
  }

  function money(n) {
    return new Intl.NumberFormat("ru-RU").format(n || 0);
  }

  // Заказы поставщиков приходят как "17.11.2026"; на всякий случай понимаем и ISO.
  function orderDate(value) {
    const text = String(value || "").trim();
    if (!text) return "";
    if (/^\d{2}\.\d{2}\.\d{4}$/.test(text)) return text;
    const d = new Date(text);
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric" });
    }
    return text;
  }

  function issuesOf(res) {
    if (!res || !res.ok) return 0;
    return (res.updates || 0) + (res.creates || 0);
  }

  function totalIssues() {
    if (!state.check || !state.check.results) return 0;
    return state.check.results.reduce((s, r) => s + issuesOf(r), 0);
  }

  function disarm() {
    state.armed = false;
    if (state.armTimer) clearTimeout(state.armTimer);
    state.armTimer = null;
  }

  // Перезапуск CSS-анимации открытия из shared/ui (components.css).
  // Повторное навешивание того же класса не переигрывает @keyframes, поэтому
  // класс снимается синхронно и возвращается в следующем кадре.
  const replayOpenAnim = window.__cfUiDom.replayOpenAnim;

  // ---------- монтаж ----------

  const host = document.createElement("div");
  host.id = HOST_ID;
  document.documentElement.appendChild(host);

  let root;
  try {
    root = host.attachShadow({ mode: "open" });
  } catch (_) {
    host.remove();
    return;
  }

  root.innerHTML = `
    <style>
      :host {
        all: initial;
        position: fixed;
        inset: 0;
        z-index: 2147483006;
        pointer-events: none;
        font: var(--cf-font-size) / var(--cf-line-height) var(--cf-font);
        color: var(--cf-text);
      }
      * { box-sizing: border-box; }
      .hidden { display: none !important; }
      .muted { color: var(--cf-muted); }

      .overlay {
        position: fixed; inset: 0; display: flex; align-items: center; justify-content: center;
        padding: 16px; background: var(--cf-overlay); pointer-events: auto;
      }
      .overlay.hidden { display: none !important; }
      .panel {
        width: min(540px, 100%); max-height: min(84vh, 780px);
        display: flex; flex-direction: column; overflow: hidden;
      }
      .panel--wide { width: min(780px, 100%); }
      .cf-body { flex: 1 1 auto; }
      .actions { display: flex; gap: 8px; align-items: center; }
      .actions .spacer { flex: 1 1 auto; }
      .sub { margin: 0 0 10px; color: var(--cf-muted); font-size: 11.5px; }

      .auth-list {
        border: 1px solid var(--cf-border); border-radius: var(--cf-radius);
        overflow: hidden; background: var(--cf-white);
      }
      .auth-row {
        display: flex; align-items: center; gap: 8px; padding: 7px 10px;
        border-bottom: 1px solid var(--cf-border-soft);
      }
      .auth-row:last-child { border-bottom: 0; }
      .auth-name { font-weight: 600; font-size: 12.5px; }
      .auth-status { margin-left: auto; font-size: 11px; font-weight: 600; white-space: nowrap; }
      .auth-status.ok { color: var(--cf-ok); }
      .auth-status.err { color: var(--cf-err); cursor: pointer; }
      .auth-status.err:hover { text-decoration: underline; }

      .check-body { margin-top: 10px; }
      .sup {
        padding: 9px 11px; margin-bottom: 8px;
        border: 1px solid var(--cf-border); border-radius: var(--cf-radius); background: var(--cf-white);
      }
      .sup:last-child { margin-bottom: 0; }
      .sup-head { display: flex; align-items: baseline; gap: 7px; }
      .sup-name { font-weight: 700; font-size: 13px; }
      .sup-meta { margin-top: 3px; color: var(--cf-muted); font-size: 11px; }
      .count {
        margin-left: auto; font-size: 11.5px; font-weight: 700;
        padding: 1px 7px; border-radius: var(--cf-radius-pill);
        background: var(--cf-ok-bg); color: var(--cf-ok);
      }
      .count.warn { background: var(--cf-warn-bg); color: var(--cf-warn); }
      .count.err { background: var(--cf-err-bg); color: var(--cf-err); }
      .count.muted { background: var(--cf-soft); color: var(--cf-muted); }

      .row {
        display: flex; gap: 6px; align-items: center;
        padding: 6px 8px; margin-top: 4px; border-radius: var(--cf-radius-sm);
        cursor: pointer; font-size: 11.5px;
      }
      .row:hover { background: var(--cf-primary-soft); }
      .row .num { font-weight: 700; color: var(--cf-primary-dark); }
      .row .date { color: var(--cf-muted); }
      .row .sum { margin-left: auto; font-weight: 600; color: var(--cf-text); }
      .row .tag {
        font-size: 10.5px; font-weight: 600; color: var(--cf-err);
        padding: 1px 6px; border-radius: var(--cf-radius); background: var(--cf-err-bg);
      }
      .row .tag.part { color: var(--cf-warn); background: var(--cf-warn-bg); }

      .miss {
        margin: 3px 0 4px 12px; padding: 5px 8px;
        border-left: 2px solid var(--cf-err-border); border-radius: 0 5px 5px 0;
        background: var(--cf-err-bg); color: var(--cf-err); font-size: 11.5px;
      }
      .miss div { padding: 1px 0; }
      .unknown-note {
        margin: 6px 0 2px; padding: 6px 9px; border-radius: var(--cf-radius-sm);
        background: var(--cf-warn-bg); color: var(--cf-warn-strong); font-size: 11px;
      }
      .empty { padding: 12px 2px; color: var(--cf-muted); text-align: center; }
      .log {
        margin-top: 9px; padding: 8px 10px; border: 1px solid var(--cf-border-soft);
        border-radius: var(--cf-radius); background: var(--cf-soft); color: var(--cf-text-4);
        font-size: 11.5px; max-height: 130px; overflow-y: auto;
      }
      .open-unknown {
        width: 100%; margin-top: 8px; border-color: var(--cf-warn-border);
        background: var(--cf-warn-bg); color: var(--cf-warn-strong); font-size: 11.5px;
      }
      .apply-hint { padding: 7px 1px 0; color: var(--cf-warn); font-size: 11px; }

      .cf-btn--primary.armed { border-color: var(--cf-err); background: var(--cf-err); color: var(--cf-white); }
      .cf-btn--primary.armed:not(:disabled):hover {
        border-color: var(--cf-warn-strong); background: var(--cf-warn-strong); color: var(--cf-white);
      }

      .status-line { min-height: 18px; padding-bottom: 8px; color: var(--cf-muted); font-size: 11.5px; }
      .status-line.ok { color: var(--cf-ok); }
      .status-line.err { color: var(--cf-err); }

      .rows {
        border: 1px solid var(--cf-border); border-radius: var(--cf-radius);
        overflow-x: auto; overflow-y: hidden;
      }
      .u-row {
        display: grid;
        grid-template-columns:
          minmax(150px, 1.3fr) minmax(100px, .8fr) 132px 132px
          minmax(130px, 1fr) minmax(170px, 1.2fr);
        gap: 8px; align-items: center; padding: 9px 11px; min-width: 880px;
        border-bottom: 1px solid var(--cf-border-soft);
      }
      .u-row:last-child { border-bottom: 0; }
      .u-row.head { background: var(--cf-soft); font-size: 11px; color: var(--cf-muted); font-weight: 700; }
      .u-row.saved { background: var(--cf-ok-bg); }
      .u-row .name { font-weight: 600; word-break: break-word; }
      .u-row .suppliers { color: var(--cf-muted); font-size: 11px; word-break: break-word; }
      .u-row select, .u-row input.cf-input { width: 100%; max-width: none; height: 32px; }
      .model-field { min-width: 0; }
      .works-field { display: flex; min-width: 0; flex-direction: column; gap: 5px; }
      .works-selected { display: flex; min-height: 20px; flex-wrap: wrap; gap: 4px; align-items: center; }
      .works-list {
        max-height: 92px; padding: 5px 6px; overflow-y: auto;
        border: 1px solid var(--cf-border-soft); border-radius: var(--cf-radius-sm);
        background: var(--cf-white);
      }
      .works-empty { color: var(--cf-muted); font-size: 11px; }
      .work-item { display: flex; gap: 6px; align-items: flex-start; font-size: 11.5px; cursor: pointer; }
      .work-name { overflow-wrap: anywhere; }
      .u-row input.works-input { height: 30px; font-size: 11.5px; }
      .done { color: var(--cf-ok-fg); padding: 16px 12px; font-weight: 600; }
      .hint { color: var(--cf-muted); font-size: 11.5px; }
    </style>

    <div class="overlay hidden" data-role="main">
      <section class="panel cf-panel" role="dialog" aria-modal="true" aria-label="CFMod — сверка поставщиков">
        <div class="cf-panel__head">
          <span class="cf-panel__title">Сверка поставщиков</span>
          <button class="cf-panel__close" type="button" title="Закрыть" aria-label="Закрыть">✕</button>
        </div>
        <div class="cf-body">
          <p class="sub" data-el="sub">доступ и закупки CrmFix</p>
          <div class="auth-list" data-el="auth"></div>
          <div class="check-body" data-el="check"></div>
          <div class="log hidden" data-el="log"></div>
          <div class="apply-hint hidden" data-el="hint"></div>
          <button class="cf-btn open-unknown hidden" type="button" data-el="open-unknown">
            Открыть список незнакомых позиций
          </button>
        </div>
        <div class="cf-footer actions">
          <button class="cf-btn" type="button" data-el="check-btn">Проверить</button>
          <button class="cf-btn cf-btn--primary" type="button" data-el="apply" disabled>Провести</button>
          <span class="spacer"></span>
          <button class="cf-btn cf-btn--ghost" type="button" data-el="close">Закрыть</button>
        </div>
      </section>
    </div>

    <div class="overlay hidden" data-role="unknown">
      <section class="panel panel--wide cf-panel" role="dialog" aria-modal="true"
               aria-label="CFMod — незнакомые номенклатуры">
        <div class="cf-panel__head">
          <span class="cf-panel__title">Незнакомые номенклатуры</span>
          <button class="cf-panel__close" type="button" title="Закрыть" aria-label="Закрыть">✕</button>
        </div>
        <div class="cf-body">
          <p class="sub">Задайте группу и тип — правила применятся при следующем приходе.</p>
          <div class="status-line hidden" data-el="u-status"></div>
          <div class="rows" data-el="u-rows"></div>
        </div>
        <div class="cf-footer actions">
          <span class="hint" data-el="u-hint"></span>
          <span class="spacer"></span>
          <button class="cf-btn cf-btn--primary" type="button" data-el="u-save" disabled>Сохранить настройки</button>
          <button class="cf-btn cf-btn--ghost" type="button" data-el="u-close">Закрыть</button>
        </div>
      </section>
    </div>
  `;

  // Единые токены/компоненты: мост публикует injectUiStyles в isolated world.
  // __cfUi приходит из другого content-скрипта и может появиться позже
  // монтирования; injectUiStyles идемпотентен, поэтому повторяем попытку.
  function ensureUiStyles() {
    if (!window.__cfUi || typeof window.__cfUi.injectUiStyles !== "function") return false;
    window.__cfUi.injectUiStyles(root);
    return true;
  }
  if (!ensureUiStyles()) {
    setTimeout(ensureUiStyles, 0);
    setTimeout(ensureUiStyles, 300);
  }

  const $ = (selector) => root.querySelector(selector);
  const els = {
    main: $('[data-role="main"]'),
    mainPanel: $('[data-role="main"] .panel'),
    sub: $('[data-el="sub"]'),
    auth: $('[data-el="auth"]'),
    check: $('[data-el="check"]'),
    log: $('[data-el="log"]'),
    hint: $('[data-el="hint"]'),
    openUnknown: $('[data-el="open-unknown"]'),
    checkBtn: $('[data-el="check-btn"]'),
    apply: $('[data-el="apply"]'),
    close: $('[data-el="close"]'),
    unknown: $('[data-role="unknown"]'),
    unknownPanel: $('[data-role="unknown"] .panel'),
    uStatus: $('[data-el="u-status"]'),
    uRows: $('[data-el="u-rows"]'),
    uHint: $('[data-el="u-hint"]'),
    uSave: $('[data-el="u-save"]'),
    uClose: $('[data-el="u-close"]')
  };

  // Возврат к главному окну после закрытия второго (незнакомые позиции).
  let returnToMain = false;

  function ensureMounted() {
    if (!host.isConnected) (document.documentElement || document.body).appendChild(host);
  }

  // ---------- открытие/закрытие ----------

  function showMain() {
    els.unknown.classList.add("hidden");
    els.unknown.classList.remove("cf-anim-fade");
    els.unknownPanel.classList.remove("cf-anim-pop");
    els.main.classList.remove("hidden");
    replayOpenAnim(els.main, "cf-anim-fade");
    replayOpenAnim(els.mainPanel, "cf-anim-pop");
  }

  async function openMain() {
    ensureMounted();
    returnToMain = false;
    showMain();
    await load();
  }

  function closeMain() {
    disarm();
    els.main.classList.add("hidden");
    els.main.classList.remove("cf-anim-fade");
    els.mainPanel.classList.remove("cf-anim-pop");
  }

  function openUnknown() {
    ensureMounted();
    returnToMain = !els.main.classList.contains("hidden");
    els.main.classList.add("hidden");
    els.main.classList.remove("cf-anim-fade");
    els.mainPanel.classList.remove("cf-anim-pop");
    els.unknown.classList.remove("hidden");
    replayOpenAnim(els.unknown, "cf-anim-fade");
    replayOpenAnim(els.unknownPanel, "cf-anim-pop");
    loadUnknown();
  }

  function closeUnknown() {
    els.unknown.classList.add("hidden");
    els.unknown.classList.remove("cf-anim-fade");
    els.unknownPanel.classList.remove("cf-anim-pop");
    if (returnToMain) {
      returnToMain = false;
      showMain();
      renderCheck();
    }
  }

  // ---------- загрузка состояния ----------

  async function load() {
    const st = await send({ type: "GET_STATE" });
    if (!st || !st.ok) {
      state.log = [(st && st.error) || "Не удалось загрузить состояние расширения."];
      renderCheck();
      return;
    }
    state.settings = st.settings || state.settings || {};
    state.check = st.lastCheck || state.check;
    state.pending = st[PENDING_KEY] || st.pendingUnknownParts || [];
    if (st.authStatus && st.authStatus.suppliers) state.auth = st.authStatus.suppliers;
    renderCheck();
  }

  // ---------- главное окно: сверка ----------

  function renderCheck() {
    const box = els.auth;
    box.innerHTML = "";
    const auth = state.check && Array.isArray(state.check.auth) && state.check.auth.length
      ? state.check.auth
      : state.auth;
    if (!auth) {
      box.appendChild(el("div", "muted", "Доступ поставщиков не проверен."));
    } else {
      for (const a of auth) {
        const row = el("div", "auth-row");
        row.appendChild(el("span", "auth-name", a.label));
        const status = el(
          "span",
          `auth-status ${a.authorized ? "ok" : "err"}`,
          a.authorized ? "✓ авторизован" : "✗ не авторизован"
        );
        if (!a.authorized) {
          status.title = a.error || "Войдите в личный кабинет в этом браузере";
          status.addEventListener("click", () => {
            if (a.origin) chrome.tabs.create({ url: a.origin });
          });
        }
        row.appendChild(status);
        box.appendChild(row);
      }
    }

    const body = els.check;
    body.innerHTML = "";
    const check = state.check;
    if (!check || !check.results) {
      if (state.busy) {
        const busy = el("div", "empty");
        busy.setAttribute("aria-label", "Проверяю");
        busy.appendChild(spinnerEl());
        body.appendChild(busy);
      } else {
        body.appendChild(el("div", "empty", "Нажмите «Проверить»."));
      }
    } else {
      for (const res of check.results) body.appendChild(renderSupplier(res));
    }

    const at = check && check.at
      ? new Date(check.at).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })
      : null;
    els.sub.textContent = at ? `проверено в ${at}` : "доступ и закупки CrmFix";

    const log = els.log;
    log.innerHTML = "";
    log.classList.toggle("hidden", !state.log.length);
    for (const line of state.log) log.appendChild(el("div", null, line));

    const n = totalIssues();
    updateApplyState(n);

    const unmappedCount = unknownList().filter((p) => !isPartMapped(p)).length;
    els.openUnknown.classList.toggle("hidden", unmappedCount === 0);
    els.openUnknown.textContent = `Открыть список незнакомых позиций (${unmappedCount})`;
    els.checkBtn.disabled = state.busy;
    els.checkBtn.replaceChildren();
    if (state.busy) {
      els.checkBtn.setAttribute("aria-label", "Проверяю");
      els.checkBtn.appendChild(spinnerEl());
    } else {
      els.checkBtn.removeAttribute("aria-label");
      els.checkBtn.textContent = "Проверить";
    }
  }

  /** Состояние кнопки «Провести» с учётом незаполненной классификации. */
  function updateApplyState(issues = totalIssues()) {
    const check = state.check;
    const apply = els.apply;
    const unmapped = unknownList().filter((p) => !isPartMapped(p));
    apply.disabled = state.busy || issues === 0 || unmapped.length > 0;
    apply.classList.toggle("armed", state.armed);
    apply.textContent = state.armed
      ? "Подтвердить"
      : check
        ? (issues ? `Провести (${issues})` : "Проведено")
        : "Провести";
    apply.title = unmapped.length
      ? "Сначала задайте группу и тип для незнакомых позиций"
      : "";

    const hint = els.hint;
    hint.classList.toggle("hidden", unmapped.length === 0);
    hint.textContent = unmapped.length
      ? `Задайте группу и тип для ${unmapped.length} незнаком${
          unmapped.length === 1 ? "ой позиции" : "ых позиций"
        } — иначе «Провести» не создаст их в CrmFix.`
      : "";
  }

  /** Уникальные незнакомые позиции из последней проверки. */
  function unknownList() {
    const seen = new Map();
    for (const res of (state.check && state.check.results) || []) {
      for (const part of res.unknownParts || []) {
        const key = part.key || norm(part.name);
        if (!seen.has(key)) seen.set(key, { key, name: part.name, suppliers: new Set() });
        seen.get(key).suppliers.add(res.label);
      }
    }
    return [...seen.values()];
  }

  function savedMapping(name) {
    const map = (state.settings && state.settings.partMappings) || {};
    return map[norm(name)] || null;
  }

  function isPartMapped(part) {
    const mapping = savedMapping(part.name);
    return Boolean(mapping && mapping.typeId);
  }

  function renderSupplier(res) {
    const box = el("div", "sup");
    const head = el("div", "sup-head");
    head.appendChild(el("span", "sup-name", res.label));
    const issues = issuesOf(res);

    if (!res.ok) {
      head.appendChild(el("span", "count err", "ошибка"));
      box.appendChild(head);
      box.appendChild(el("div", "miss", res.error || "не удалось проверить"));
      return box;
    }
    if (res.empty) {
      head.appendChild(el("span", "count muted", "нет заказов"));
      box.appendChild(head);
      return box;
    }
    head.appendChild(el("span", `count ${issues ? "warn" : ""}`.trim(), issues ? String(issues) : "✓"));
    box.appendChild(head);

    // Итог по заказам поставщика: сколько уже проведено, сколько проблемных.
    const summary = res.summary || null;
    if (summary) {
      const parts = [
        summary.done ? `готово: ${summary.done}` : null,
        summary.partial ? `частично: ${summary.partial}` : null,
        summary.missing ? `не найдено: ${summary.missing}` : null,
        summary.blocked ? `защищено: ${summary.blocked}` : null
      ].filter(Boolean);
      if (parts.length) box.appendChild(el("div", "sup-meta", parts.join(" · ")));
    }

    const skipped = res.skipped || [];
    if (skipped.length) {
      box.appendChild(
        el("div", "miss muted", `Пропущено отменённых/возвращённых: ${skipped.length} (${skipped.map((s) => `№${s.num}`).join(", ")})`)
      );
    }

    const unknown = res.unknownParts || [];
    if (unknown.length) {
      box.appendChild(
        el("div", "unknown-note", `Незнакомых позиций: ${unknown.length} — задайте группу и тип в отдельном окне.`)
      );
    }

    const problems = (res.rows || []).filter((r) => r.status !== "done");
    for (const row of problems) {
      const key = `${res.key}:${row.num}`;
      const line = el("div", "row");
      line.appendChild(el("span", "num", `№${row.num}`));
      line.appendChild(el("span", "date", orderDate(row.date)));
      line.appendChild(el("span", "sum", `${money(row.totalSum)} ₽`));
      const tag = el("span", `tag ${row.blocked || row.status === "partial" ? "part" : ""}`.trim());
      tag.textContent = row.blocked
        ? "защищена"
        : row.status === "partial"
          ? `${row.coveredUnits}/${row.totalUnits}`
          : "не проведён";
      line.appendChild(tag);
      line.addEventListener("click", () => {
        if (state.expanded.has(key)) state.expanded.delete(key);
        else state.expanded.add(key);
        renderCheck();
      });
      box.appendChild(line);

      if (state.expanded.has(key)) {
        const miss = el("div", "miss");
        for (const m of row.missing || []) miss.appendChild(el("div", null, `${m.qty} × ${m.name}`));
        box.appendChild(miss);
      }
    }
    return box;
  }

  // ---------- второе окно: незнакомые номенклатуры ----------

  /** Уникальные позиции из сверки и из корзин оформленных заказов. */
  function parts() {
    const seen = new Map();
    for (const res of (state.check && state.check.results) || []) {
      for (const part of (res && res.unknownParts) || []) {
        const key = part.key || norm(part.name);
        if (!seen.has(key)) seen.set(key, { key, name: part.name, suppliers: new Set() });
        seen.get(key).suppliers.add(res.label);
      }
    }
    // Позиции, найденные при оформлении заказа — их источник внутри корзины,
    // а не отложенной сверки.
    for (const part of state.pending || []) {
      const key = part.key || norm(part.name);
      if (!seen.has(key)) seen.set(key, { key, name: part.name, suppliers: new Set() });
      if (part.supplier) seen.get(key).suppliers.add(part.supplier);
    }
    return [...seen.values()];
  }

  function savedMappingKey(key) {
    const map = (state.settings && state.settings.partMappings) || {};
    return map[key] || null;
  }

  // Справочники из PART_OPTIONS необязательны: старые ответы остаются валидными.
  function modelOptions() {
    const items = Array.isArray(state.models) ? state.models : [];
    return items
      .filter((item) => item && (item.id !== undefined || item.name !== undefined))
      .map((item) => ({ id: String(item.id || ""), name: String(item.name || "") }))
      .filter((item) => item.name || item.id);
  }

  function workOptions() {
    const items = Array.isArray(state.works) ? state.works : [];
    return items
      .filter((item) => item && (item.id !== undefined || item.name !== undefined))
      .map((item) => ({ id: String(item.id || ""), name: String(item.name || "") }))
      .filter((item) => item.name || item.id);
  }

  function workKey(work) {
    return work.id ? `id:${work.id}` : `name:${norm(work.name)}`;
  }

  function sameWork(a, b) {
    if (!a || !b) return false;
    if (a.id && b.id) return a.id === b.id;
    return norm(a.name) === norm(b.name);
  }

  // Нормализуем сохранённый массив: возможны записи свободного ввода без id
  // и старые правила без поля works.
  function normalizeWorks(value) {
    if (!Array.isArray(value)) return [];
    const seen = new Set();
    const result = [];
    for (const item of value) {
      if (!item) continue;
      const work = {
        id: typeof item.id === "string" ? item.id : "",
        name: String(item.name || "")
      };
      if (!work.name) continue;
      const key = workKey(work);
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(work);
    }
    return result;
  }

  function draftFor(part) {
    if (!state.drafts[part.key]) {
      const saved = savedMappingKey(part.key);
      // Пустая строка — валидная группа «Склад», поэтому не путаем её с «не выбрано».
      state.drafts[part.key] = saved
        ? {
            folderId: typeof saved.folderId === "string" ? saved.folderId : CHOOSE,
            folderName: saved.folderName || "",
            typeId: saved.typeId || CHOOSE,
            deviceModel: typeof saved.deviceModel === "string" ? saved.deviceModel : "",
            deviceModelId: typeof saved.deviceModelId === "string" ? saved.deviceModelId : "",
            works: normalizeWorks(saved.works)
          }
        : {
            folderId: CHOOSE,
            folderName: "",
            typeId: CHOOSE,
            deviceModel: "",
            deviceModelId: "",
            works: []
          };
    }
    return state.drafts[part.key];
  }

  function option(value, text) {
    const node = el("option", null, text);
    node.value = value;
    return node;
  }

  function selectFor(field, part, draft) {
    const select = el("select", "cf-select");
    select.dataset.field = field;
    select.dataset.key = part.key;
    select.title = field === "folderId" ? "Группа номенклатуры" : "Тип номенклатуры";

    const items = field === "folderId" ? state.folders : state.types;
    select.appendChild(option(CHOOSE, field === "folderId" ? "— группа —" : "— тип —"));
    for (const item of items) select.appendChild(option(item.id, item.name));

    if (field === "folderId") {
      if (draft.folderId !== CHOOSE && !items.some((i) => i.id === draft.folderId)) {
        select.appendChild(option(draft.folderId, draft.folderName || "группа недоступна"));
      }
      select.value = draft.folderId;
    } else {
      if (draft.typeId !== CHOOSE && !items.some((i) => i.id === draft.typeId)) {
        select.appendChild(option(draft.typeId, draft.typeId));
      }
      select.value = draft.typeId;
    }
    if (select.selectedIndex < 0) select.value = CHOOSE;
    return select;
  }

  // Текстовое поле со списком-подсказкой моделей: id запоминается только для
  // совпадения со справочником, свободный ввод остаётся допустимым.
  function modelField(part, draft, index) {
    const field = el("div", "model-field");
    const input = el("input", "cf-input");
    const list = el("datalist");
    const listId = `cf-model-list-${index}`;
    input.type = "text";
    input.dataset.field = "deviceModel";
    input.dataset.key = part.key;
    input.value = draft.deviceModel || "";
    input.title = "Модель устройства";
    input.placeholder = "Модель устройства";
    input.setAttribute("list", listId);
    list.id = listId;
    for (const item of modelOptions()) list.appendChild(option(item.name, item.name));
    field.appendChild(input);
    field.appendChild(list);
    return field;
  }

  function updateModelDraft(input) {
    const draft = draftFor({ key: input.dataset.key });
    const typed = input.value;
    const match = modelOptions().find(
      (item) => norm(item.name) === norm(typed) || (typed && item.id === typed)
    );
    draft.deviceModel = typed;
    draft.deviceModelId = match ? match.id : "";
  }

  function workCheckbox(work, checked, key) {
    const label = el("label", "work-item");
    const box = el("input", "cf-checkbox");
    box.type = "checkbox";
    box.dataset.workId = work.id;
    box.dataset.workName = work.name;
    box.dataset.key = key;
    box.checked = checked;
    label.appendChild(box);
    label.appendChild(el("span", "work-name", work.name));
    return label;
  }

  function renderSelectedWorks(node, works) {
    node.innerHTML = "";
    if (!works.length) {
      node.appendChild(el("span", "works-empty", "не выбрано"));
      return;
    }
    for (const work of works) node.appendChild(el("span", "cf-chip", work.name));
  }

  function worksField(part, draft) {
    const field = el("div", "works-field");
    field.dataset.key = part.key;
    const selected = el("div", "works-selected");
    selected.dataset.role = "works-selected";
    const listBox = el("div", "works-list");
    const savedWorks = normalizeWorks(draft.works);
    const all = [];
    for (const work of [...workOptions(), ...savedWorks]) {
      if (!all.some((item) => sameWork(item, work))) all.push(work);
    }
    if (!all.length) {
      listBox.appendChild(el("div", "works-empty", "Справочник пуст — введите работы вручную."));
    } else {
      for (const work of all) {
        listBox.appendChild(workCheckbox(work, savedWorks.some((item) => sameWork(item, work)), part.key));
      }
    }
    const filter = el("input", "cf-input works-filter");
    filter.type = "search";
    filter.placeholder = "Поиск услуги по части слова";
    filter.title = "Фильтр списка услуг";
    filter.addEventListener("input", () => {
      const q = norm(filter.value);
      for (const item of listBox.querySelectorAll(".work-item")) {
        item.style.display = !q || norm(item.textContent).includes(q) ? "" : "none";
      }
    });
    const input = el("input", "cf-input works-input");
    input.type = "text";
    input.dataset.field = "workName";
    input.dataset.key = part.key;
    input.placeholder = "Добавить работу";
    input.title = "Добавить работу вручную";
    field.appendChild(selected);
    field.appendChild(filter);
    field.appendChild(listBox);
    field.appendChild(input);
    renderSelectedWorks(selected, savedWorks);
    return field;
  }

  function updateWorksDraft(box) {
    const wrap = box.closest(".works-field");
    if (!wrap) return;
    const draft = draftFor({ key: wrap.dataset.key });
    const selected = [];
    for (const item of wrap.querySelectorAll('input[type="checkbox"]')) {
      if (item.checked) selected.push({ id: item.dataset.workId || "", name: item.dataset.workName || "" });
    }
    draft.works = selected;
    const holder = wrap.querySelector('[data-role="works-selected"]');
    if (holder) renderSelectedWorks(holder, draft.works);
  }

  function addCustomWork(input) {
    const name = input.value.trim();
    if (!name) return;
    const wrap = input.closest(".works-field");
    if (!wrap) return;
    const draft = draftFor({ key: wrap.dataset.key });
    // Если по части слова находится ровно одна услуга справочника, берём её:
    // так не создаётся дубль «Замена дисплея» вместо «Замена дисплея в сборе».
    const q = norm(name);
    const matches = workOptions().filter((item) => q && norm(item.name).includes(q));
    const work = matches.length === 1 ? matches[0] : { id: "", name };
    if (!draft.works.some((item) => sameWork(item, work))) draft.works.push(work);
    input.value = "";
    renderUnknown();
  }

  function showUnknownStatus(text, kind = "") {
    els.uStatus.textContent = text || "";
    els.uStatus.className = `status-line${kind ? ` ${kind}` : ""}${text ? "" : " hidden"}`;
  }

  function updateSave() {
    const list = parts();
    const ready = list.every((part) => {
      const d = draftFor(part);
      return d.folderId !== CHOOSE && d.typeId !== CHOOSE;
    });
    els.uSave.disabled = !list.length || !ready;
    els.uHint.textContent = list.length
      ? `${list.length} позиц${list.length === 1 ? "ия" : "ий"} · задайте группу и тип для каждой`
      : "";
  }

  function renderUnknown() {
    const rows = els.uRows;
    rows.innerHTML = "";
    const list = parts();

    if (!list.length) {
      rows.appendChild(el("div", "done", "Незнакомых позиций нет — все номенклатуры распознаны."));
      updateSave();
      return;
    }

    const head = el("div", "u-row head");
    head.appendChild(el("div", null, "Номенклатура"));
    head.appendChild(el("div", null, "Поставщик"));
    head.appendChild(el("div", null, "Группа"));
    head.appendChild(el("div", null, "Тип"));
    head.appendChild(el("div", null, "Модель устройства"));
    head.appendChild(el("div", null, "Работы/услуги"));
    rows.appendChild(head);

    for (const [index, part] of list.entries()) {
      const draft = draftFor(part);
      const complete = draft.folderId !== CHOOSE && draft.typeId !== CHOOSE;
      const row = el("div", `u-row${complete ? " saved" : ""}`);
      const name = el("div", "name", part.name);
      name.title = [...part.suppliers].join(", ");
      row.appendChild(name);
      row.appendChild(el("div", "suppliers", [...part.suppliers].join(", ")));
      row.appendChild(selectFor("folderId", part, draft));
      row.appendChild(selectFor("typeId", part, draft));
      row.appendChild(modelField(part, draft, index));
      row.appendChild(worksField(part, draft));
      rows.appendChild(row);
    }
    updateSave();
  }

  async function loadUnknown() {
    if (!state.settings || !state.check) {
      const st = await send({ type: "GET_STATE" });
      if (st && st.ok) {
        state.settings = st.settings || state.settings || {};
        state.check = st.lastCheck || state.check;
        state.pending = st[PENDING_KEY] || st.pendingUnknownParts || [];
      }
    }
    if (!state.settings) state.settings = {};

    const opts = await send({ type: "PART_OPTIONS" });
    if (opts && opts.ok) {
      state.folders = opts.folders || [];
      state.types = opts.types || [];
      state.models = opts.models || [];
      state.works = opts.works || [];
      if (opts.mappings) state.settings.partMappings = opts.mappings;
      showUnknownStatus("");
    } else {
      showUnknownStatus((opts && opts.error) || "Не удалось загрузить группы и типы из CrmFix.", "err");
    }
    renderUnknown();
  }

  async function saveMappings() {
    const list = parts();
    const existing = (state.settings && state.settings.partMappings) || {};
    const merged = { ...existing };
    const missing = [];
    for (const part of list) {
      const draft = draftFor(part);
      if (draft.folderId === CHOOSE || draft.typeId === CHOOSE) {
        missing.push(part.name);
        continue;
      }
      merged[part.key] = {
        name: part.name,
        folderId: draft.folderId,
        folderName: draft.folderName,
        typeId: draft.typeId,
        deviceModel: draft.deviceModel || "",
        deviceModelId: draft.deviceModelId || "",
        works: normalizeWorks(draft.works),
        updatedAt: new Date().toISOString()
      };
    }
    if (missing.length) {
      showUnknownStatus(`Выберите группу и тип: ${missing.map((n) => `«${n}»`).join(", ")}`, "err");
      return;
    }

    els.uSave.disabled = true;
    showUnknownStatus("Сохраняю…");
    const res = await send({ type: "SAVE_SETTINGS", settings: { partMappings: merged } });
    els.uSave.disabled = false;

    if (!res || !res.ok) {
      showUnknownStatus((res && res.error) || "Не удалось сохранить настройки.", "err");
      return;
    }

    state.settings = res.settings || state.settings || {};
    if (!state.settings.partMappings) state.settings.partMappings = merged;
    state.drafts = {};

    // Помечаем позиции последней проверки распознанными, чтобы кнопка
    // «Провести» в главном окне разблокировалась без новой сверки.
    for (const r of (state.check && state.check.results) || []) {
      for (const p of r.unknownParts || []) {
        const key = p.key || norm(p.name);
        if (state.settings.partMappings[key]) {
          p.mapped = true;
          p.mapping = state.settings.partMappings[key];
        }
      }
    }

    showUnknownStatus("Сохранено. При следующем приходе эти позиции будут созданы автоматически.", "ok");
    renderUnknown();
    renderCheck();
  }

  // ---------- события ----------

  els.checkBtn.addEventListener("click", async () => {
    if (state.busy) return;
    state.busy = true;
    disarm();
    state.log = [];
    renderCheck();
    const res = await send({ type: "CHECK" });
    state.busy = false;
    if (res && res.ok) state.check = res;
    else state.log = [(res && res.error) || "Не удалось проверить."];
    renderCheck();
  });

  els.apply.addEventListener("click", async () => {
    if (state.busy || totalIssues() === 0) return;
    if (unknownList().some((p) => !isPartMapped(p))) return;
    if (!state.armed) {
      state.armed = true;
      state.armTimer = setTimeout(() => {
        disarm();
        renderCheck();
      }, ARM_TIMEOUT);
      renderCheck();
      return;
    }
    disarm();
    state.busy = true;
    state.log = [];
    renderCheck();
    const res = await send({ type: "APPLY" });
    state.busy = false;
    // runApply возвращает ok:false при частичных ошибках, но log/state всё равно
    // несут результат — показываем его, а не общее «не удалось».
    if (res && (res.log || res.state)) {
      if (res.state) state.check = res.state;
      state.log = res.log && res.log.length ? res.log : ["Изменений не потребовалось."];
      if (res.errors && res.errors.length) state.log.push(...res.errors.map((e) => `Ошибка — ${e}`));
    } else {
      state.log = [(res && res.error) || "Не удалось провести."];
    }
    renderCheck();

    // Остались незнакомые позиции без правил — сразу открываем второе окно.
    const unmapped = unknownList().filter((p) => !isPartMapped(p)).length;
    if (unmapped > 0) openUnknown();
  });

  els.openUnknown.addEventListener("click", () => openUnknown());
  els.close.addEventListener("click", () => closeMain());
  els.uClose.addEventListener("click", () => closeUnknown());
  els.uRows.addEventListener("input", (e) => {
    const target = e.target;
    if (target.matches && target.matches('input[data-field="deviceModel"]')) {
      updateModelDraft(target);
      showUnknownStatus("");
    }
  });

  els.uRows.addEventListener("change", (e) => {
    const target = e.target;
    const select = target.closest && target.closest("select");
    if (select) {
      const draft = draftFor({ key: select.dataset.key });
      if (select.dataset.field === "folderId") {
        draft.folderId = select.value === CHOOSE ? CHOOSE : select.value;
        draft.folderName = select.value === CHOOSE ? "" : select.selectedOptions[0].textContent;
      } else if (select.dataset.field === "typeId") {
        draft.typeId = select.value === CHOOSE ? CHOOSE : select.value;
      }
      showUnknownStatus("");
      renderUnknown();
      return;
    }
    if (target.matches && target.matches('input[data-field="deviceModel"]')) {
      updateModelDraft(target);
      showUnknownStatus("");
      return;
    }
    if (target.matches && target.matches('input[type="checkbox"][data-work-id]')) {
      updateWorksDraft(target);
      showUnknownStatus("");
      return;
    }
    if (target.matches && target.matches('input[data-field="workName"]')) {
      addCustomWork(target);
      showUnknownStatus("");
    }
  });

  els.uRows.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || !e.target.matches) return;
    if (!e.target.matches('input[data-field="workName"]')) return;
    e.preventDefault();
    addCustomWork(e.target);
    showUnknownStatus("");
  });

  els.uSave.addEventListener("click", () => saveMappings());

  // Клик по фону и Escape закрывают верхнее окно.
  for (const overlay of [els.main, els.unknown]) {
    overlay.addEventListener("pointerdown", (event) => {
      if (event.target !== overlay) return;
      if (overlay === els.unknown) closeUnknown();
      else closeMain();
    });
  }
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (!els.unknown.classList.contains("hidden")) closeUnknown();
    else if (!els.main.classList.contains("hidden")) closeMain();
  }, true);

  // ---------- входящие сообщения и ручное открытие ----------

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "CFMOD_RECONCILE_READY" || msg.type === "CFMOD_OPEN_RECONCILE") {
      openMain();
      sendResponse({ ok: true });
      return true;
    }
    if (msg.type === "CFMOD_OPEN_UNKNOWN") {
      openUnknown();
      sendResponse({ ok: true });
      return true;
    }
    return undefined;
  });

  // Функция открытия вручную — её может вызвать таб настроек.
  window.__cfReconcileUi = {
    open: openMain,
    openUnknown,
    close: closeMain,
    closeUnknown,
    isOpen: () =>
      !els.main.classList.contains("hidden") || !els.unknown.classList.contains("hidden")
  };
})();
