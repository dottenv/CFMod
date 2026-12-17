/**
 * CFMod — общая группа лаунчеров («Запчасти» + «Планер») в header CRM.
 *
 * Чистый DOM-хелпер: нет chrome.*, fetch, таймеров, внешних CDN и шрифтов.
 * Создаёт/находит ОДИН контейнер #crmfix-launcher-group и возвращает его.
 * Оба content-скрипта вызывают __cfLauncher.mount(), поэтому кто бы ни
 * отработал первым (и кто бы ни повторил монтирование по интервалу), кнопки
 * оказываются в одной и той же группе, а не переappend'ятся друг другом.
 *
 * Content-скрипты подключены классическими <script> (manifest не меняется),
 * поэтому import этого файла невозможен: cart.js и todo.js содержат такое же
 * guard-зеркало; канонический источник логики — этот файл.
 *
 * Планер показывает счётчик открытых задач (__cfTodoStats.open и событие
 * cf-todo-stats). Группа #crmfix-launcher-group при этом не меняется: badge
 * живёт внутри shadow root самого хоста «Планер», как и у «Запчастей».
 */
(() => {
  "use strict";

  const global = typeof window !== "undefined" ? window : globalThis;
  if (global.__cfLauncher) return;

  const GROUP_ID = "crmfix-launcher-group";
  const AUTH_EVENT = "cf-crmfix-auth";
  // Жёсткий порядок кнопок: «Маркет» всегда перед «Планером». Set/время
  // монтирования не должны влиять на то, что увидит пользователь после SPA.
  const HOST_ORDER = ["crmfix-cart-widget", "crmfix-schedule-widget", "crmfix-todo-widget"];
  const TODO_BADGE_STYLE_ID = "cf-launcher-todo-badge";
  const TODO_STATS_EVENT = "cf-todo-stats";
  // Только родные header CrmFix. Широкий [class*='header'] и toolbar-фолбэк
  // ловили «шапки» форм логина и модалок — отсюда кнопки на странице входа.
  const HEADER_SELECTORS = [".ant-layout-header", ".ant-page-header", "header", "[class*='header']"];
  const NON_MAIN_SELECTORS = [
    "form", "[role='form']", ".ant-form",
    "dialog", "[role='dialog']", ".ant-modal", ".modal", ".crmfix-modal", ".price-modal",
    "[class*='modal']", "[class*='login']",
    "[class*='auth-form'], [class*='auth-page'], [class*='auth-screen'], [class*='auth-modal']",
    "[id*='login']", "[id*='auth']"
  ].join(", ");
  const LOGIN_PATH_RE = /(?:^|\/)(?:login|log-in|signin|sign-in|auth|authorization|enter|вход)(?:\/|$)/i;
  const LOGIN_MARKER_RE = /(?:^|[-_\s])(?:login|sign-?in|authorization|вход|auth[-_](?:form|page|screen|modal))(?:[-_\s]|$)/i;
  const LOGIN_TEXT_RE = /войти|sign in|log in|авториз/i;
  const CREDENTIAL_RE = /(?:login|log|user|email|phone|tel|password|парол|почт)/i;
  const trackedHosts = new Set();
  let todoOpenCount = 0;

  // Только cf-*-токены; геометрия и пилюля повторяют badge «Запчастей».
  const TODO_BADGE_CSS = `
    .trigger { position: relative; }
    .trigger .badge.cf-badge {
      position: absolute; top: var(--cf-launcher-badge-offset-y); right: var(--cf-launcher-badge-offset-x);
      min-width: var(--cf-launcher-badge-size); height: var(--cf-launcher-badge-size);
      padding: 0 var(--cf-launcher-badge-padding-x);
      border-radius: var(--cf-launcher-badge-radius);
      background: var(--cf-launcher-badge-bg); color: var(--cf-launcher-badge-text);
      font-size: var(--cf-launcher-badge-font-size);
      line-height: var(--cf-launcher-badge-size);
      box-shadow: 0 0 0 var(--cf-launcher-badge-ring-width) var(--cf-launcher-badge-ring);
    }
    .trigger[data-count="0"] .badge.cf-badge { display: none; }
  `;

  function isVisible(el) {
    if (!el || !el.isConnected || el.hasAttribute("hidden")) return false;
    const rects = typeof el.getClientRects === "function" ? el.getClientRects() : null;
    return Boolean(rects && rects.length);
  }

  function currentLocation() {
    try {
      return typeof location !== "undefined" ? location : (global && global.location) || null;
    } catch (_) {
      return null;
    }
  }

  function visibleNodes(selector) {
    if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return [];
    let nodes;
    try {
      nodes = document.querySelectorAll(selector);
    } catch (_) {
      return [];
    }
    return Array.prototype.filter.call(nodes, isVisible);
  }

  function hasVisiblePassword(root) {
    if (!root || typeof root.querySelectorAll !== "function") return false;
    let inputs;
    try {
      inputs = root.querySelectorAll("input[type='password']");
    } catch (_) {
      return false;
    }
    return Array.prototype.some.call(inputs, isVisible);
  }

  /**
   * Форма/страница входа — это URL, маркеры разметки ИЛИ форма/контейнер, где
   * есть поле пароля/учётных данных и явная подпись «Войти/Sign in». Одиночный
   * input[type=password] в настройках main page не должен прятать лаунчеры.
   */
  function isLoginScreen() {
    if (typeof document === "undefined" || !document.documentElement) return false;
    const loc = currentLocation();
    if (loc && LOGIN_PATH_RE.test(String(loc.pathname || ""))) return true;
    try {
      const root = document.documentElement;
      const body = document.body || null;
      const markers = [
        root && (root.id || ""),
        root && String(root.className || ""),
        body && (body.id || ""),
        body && String(body.className || ""),
        root && root.dataset && [root.dataset.page, root.dataset.view, root.dataset.cfPage].join(" "),
        body && body.dataset && [body.dataset.page, body.dataset.view, body.dataset.cfPage].join(" ")
      ].filter(Boolean).join(" ");
      if (LOGIN_MARKER_RE.test(markers)) return true;

      const forms = visibleNodes("form, [role='form'], .ant-form, .login-form, .auth-form");
      for (const form of forms) {
        const attrs = [
          form.id || "",
          String(form.className || ""),
          String((form.getAttribute && form.getAttribute("action")) || "")
        ].join(" ");
        if (LOGIN_MARKER_RE.test(attrs)) return true;
        const text = String(form.textContent || "");
        if (!LOGIN_TEXT_RE.test(text) || !hasVisiblePassword(form)) continue;
        const fields = typeof form.querySelectorAll === "function"
          ? form.querySelectorAll("input") : [];
        const hasCredential = Array.prototype.some.call(fields, (input) => {
          const name = String((input.getAttribute && input.getAttribute("name")) || input.name || "");
          const type = String((input.getAttribute && input.getAttribute("type")) || input.type || "").toLowerCase();
          const placeholder = String((input.getAttribute && input.getAttribute("placeholder")) || "");
          const autocomplete = String((input.getAttribute && input.getAttribute("autocomplete")) || "");
          return CREDENTIAL_RE.test(`${name} ${type} ${placeholder} ${autocomplete}`);
        });
        if (hasCredential) return true;
      }

      // Модальное окно входа: пароль + подпись входа внутри login/auth/модалки.
      const containers = visibleNodes(
        "[class*='login'], [class*='auth'], [id*='login'], [id*='auth'], .ant-modal, [role='dialog']"
      );
      for (const container of containers) {
        if (LOGIN_TEXT_RE.test(String(container.textContent || "")) && hasVisiblePassword(container)) return true;
      }
    } catch (_) {
      // Минимальный DOM может не иметь части API — решение остаётся за флагом.
    }
    return false;
  }

  function isNativeHeader(el) {
    if (!el) return false;
    if (typeof el.matches === "function") {
      try {
        if (el.matches("header, .ant-layout-header, .ant-page-header")) return true;
      } catch (_) {
        // Fallback на tagName/className ниже.
      }
    }
    const classes = String(el.className || "");
    return el.tagName === "HEADER"
      || /(?:^|\s)ant-layout-header(?:\s|$)/.test(classes)
      || /(?:^|\s)ant-page-header(?:\s|$)/.test(classes);
  }

  /** Только header основной страницы: не форма, не модалка, не «похожий» блок. */
  function isMainPageHeader(el) {
    if (!el || !isVisible(el) || el === document.body || el === document.documentElement) return false;
    if (el.closest) {
      try {
        if (el.closest(NON_MAIN_SELECTORS)) return false;
      } catch (_) {
        // Старый DOM-стенд может не понимать список селекторов.
      }
    }
    if (isNativeHeader(el)) return true;
    // Общий [class*='header'] допускаем только с родной кнопкой «Прайс лист».
    return Boolean(launcherAnchorBefore(el));
  }

  /** Только родной header основной страницы: без toolbar-фолбэка. */
  function findContainer() {
    if (typeof document === "undefined" || !document.querySelectorAll) return null;
    for (const selector of HEADER_SELECTORS) {
      let candidates;
      try {
        candidates = document.querySelectorAll(selector);
      } catch (_) {
        continue;
      }
      for (const el of candidates) {
        if (isMainPageHeader(el)) return el;
      }
    }
    return null;
  }

  /**
   * content/crmfix.js публикует достоверный loggedIn; читаем его каждый раз,
   * ничего не кешируя. Дополнительно запрещаем страницу/форму входа. Токен из
   * localStorage НЕ проверяем: после успешного входа флага достаточно, а его
   * отсутствие не должно прятать кнопки в авторизованном header.
   */
  function isAuthed() {
    if (isLoginScreen()) return false;
    const flag = global.__cfCrmfixAuth;
    if (flag && typeof flag.loggedIn === "boolean") return flag.loggedIn;
    const root = typeof document !== "undefined" ? document.documentElement : null;
    const state = root && root.dataset ? root.dataset.cfCrmfixAuth : null;
    if (state === "in") return true;
    if (state === "out") return false;
    // Нет явного флага и нет dataset — состояние неизвестно, кнопок не показываем.
    return false;
  }

  function removeGroup() {
    if (typeof document === "undefined" || !document.getElementById) return;
    const group = document.getElementById(GROUP_ID);
    if (group && group.parentNode) group.parentNode.removeChild(group);
  }

  /**
   * Переставляем хосты только когда порядок реально нарушен: insertBefore
   * даже на ту же позицию создаёт childList-мутацию и кормит observer.
   * Хост с data-cart-open живёт в body, но при возврате в группу он тоже
   * должен встать на своё место.
   */
  function enforceLauncherOrder(group) {
    if (!group || !group.children) return;
    const current = Array.from(group.children);
    const rank = (el) => {
      const index = HOST_ORDER.indexOf(el && el.id);
      return index < 0 ? HOST_ORDER.length : index;
    };
    const sorted = current
      .map((el, index) => ({ el, index }))
      .sort((a, b) => rank(a.el) - rank(b.el) || a.index - b.index)
      .map((entry) => entry.el);
    if (sorted.every((el, index) => el === current[index])) return;
    for (const el of sorted) group.appendChild(el);
  }

  // Токены живут в tokens.css. В light DOM их нет, поэтому переносим только
  // блок :root из уже сгенерированного window.__cfUi.UI_CSS (без хардкода hex).
  let tokensInjected = false;
  function ensureTokens() {
    if (tokensInjected || !document.head) return;
    const css = global.__cfUi && global.__cfUi.UI_CSS;
    if (!css) return;
    const match = String(css).match(/:root\s*,\s*:host\s*\{([\s\S]*?)\}/);
    if (!match) return;
    const style = document.createElement("style");
    style.id = "crmfix-launcher-tokens";
    style.textContent = ":root{" + match[1] + "}";
    document.head.appendChild(style);
    tokensInjected = true;
  }

  /**
   * Нативная кнопка «Прайс лист» в шапке CrmFix — точка вставки лаунчеров.
   * Возвращает её ближайшего прямого ребёнка контейнера. Если кнопки нет,
   * возвращает null: группа уйдёт в конец шапки, а не в её начало.
   */
  function launcherAnchorBefore(container) {
    try {
      const nodes = container.querySelectorAll("button,a,[role='button'],[class*='btn'],[title],[aria-label]");
      for (const el of nodes) {
        if (el.id === GROUP_ID || el.closest("#" + GROUP_ID)) continue;
        const text = String(el.textContent || "").replace(/\s+/g, " ").trim();
        const title = String(
          (el.getAttribute("title") || "") + " " + (el.getAttribute("aria-label") || "")
        ).replace(/\s+/g, " ").trim();
        if (!/прайс[\s-]*лист/i.test(text) && !/прайс[\s-]*лист/i.test(title)) continue;
        let node = el;
        while (node && node !== container && node.parentElement !== container) {
          node = node.parentElement;
        }
        if (node && node !== container && node.parentElement === container) return node;
      }
    } catch (_) {
      // querySelectorAll может отсутствовать в минимальных DOM-стендах.
    }
    return null;
  }

  function ensureGroup(container) {
    ensureTokens();
    let group = document.getElementById(GROUP_ID);
    if (!group) {
      group = document.createElement("div");
      group.id = GROUP_ID;
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", "CFMod");
      group.style.cssText = "display:inline-flex;align-items:center;vertical-align:middle;"
        + "gap:var(--cf-header-group-gap,8px);";
    }
    // Ставим группу перед нативной кнопкой «Прайс лист». Важно НЕ вызывать
    // insertBefore, если группа уже на месте: даже при том же ordine узел
    // удаляется и вставляется заново — от этого кнопки мигают при каждом
    // MutationObserver/интервальном mount.
    const anchor = launcherAnchorBefore(container);
    if (anchor) {
      if (anchor.previousElementSibling === group) return group;
      container.insertBefore(group, anchor);
    } else {
      if (container.lastElementChild === group) return group;
      container.appendChild(group);
    }
    return group;
  }

  // SPA-навигация CrmFix заменяет DOM шапки: группа остаётся в старом узле,
  // поэтому кнопки пропадают до очередного интервального mount. Наблюдатель
  // возвращает их в актуальный header сразу после замены разметки.
  function groupNeedsReattach() {
    const group = document.getElementById(GROUP_ID);
    if (!group || !group.isConnected || !isMainPageHeader(group.parentElement)) return true;
    const container = findContainer();
    return Boolean(container && group.parentElement !== container);
  }

  function hostsNeedReattach() {
    for (const host of trackedHosts) {
      // Открытые полноэкранные панели намеренно стоят в body — их не трогаем.
      if (host.hasAttribute("data-cart-open") || host.hasAttribute("data-schedule-open")) continue;
      if (!host.isConnected || host.hidden || !host.closest("#" + GROUP_ID)) return true;
    }
    return false;
  }

  function remountAll() {
    // После авторизации хост мог ещё не попасть в trackedHosts (первый mount
    // был на форме входа), поэтому берём оба хоста и из документа тоже.
    const hosts = new Set(trackedHosts);
    for (const id of HOST_ORDER) {
      const host = typeof document !== "undefined" && document.getElementById
        ? document.getElementById(id) : null;
      if (host) hosts.add(host);
    }
    for (const host of hosts) mount(host);
  }

  function watchHeader() {
    if (typeof MutationObserver === "undefined" || !document.documentElement) return;
    let scheduled = false;
    const observer = new MutationObserver(() => {
      if (scheduled) return;
      scheduled = true;
      const run = () => {
        scheduled = false;
        // SPA может показать форму входа, не тронув саму группу: поэтому
        // перепроверяем и guard, и контейнер на каждой мутации DOM.
        if (!isAuthed() || groupNeedsReattach() || hostsNeedReattach()) remountAll();
      };
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
      else if (typeof queueMicrotask === "function") queueMicrotask(run);
      else run();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  /**
   * Страховка от «пустой страницы после SPA-перехода»: раз в 1.5 с
   * доводим состав и порядок кнопок до канона. MutationObserver может не
   * сработать, если CRM перерисовала shadow-часть или вкладка была скрыта.
   */
  let watchdogTimer = null;
  function startWatchdog() {
    if (watchdogTimer !== null || typeof setInterval !== "function") return;
    watchdogTimer = setInterval(() => {
      if (!isAuthed()) return;
      if (groupNeedsReattach() || hostsNeedReattach()) remountAll();
      const group = typeof document !== "undefined" && document.getElementById
        ? document.getElementById(GROUP_ID) : null;
      if (group) enforceLauncherOrder(group);
    }, 1500);
  }

  /** Ограничение «99+» и защита от некорректных значений счётчика. */
  function normalizeTodoCount(value) {
    const num = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(num) || num <= 0) return 0;
    return Math.min(99, Math.floor(num));
  }

  function ensureTodoBadgeStyle(root) {
    if (!root || typeof root.querySelector !== "function" || root.querySelector("#" + TODO_BADGE_STYLE_ID)) return;
    const owner = root.ownerDocument || (typeof document !== "undefined" ? document : null);
    if (!owner || typeof owner.createElement !== "function") return;
    const style = owner.createElement("style");
    style.id = TODO_BADGE_STYLE_ID;
    style.textContent = TODO_BADGE_CSS;
    (root.head || root).appendChild(style);
  }

  /** Хост «Планер» узнаём по подписи кнопки — без правки content/todo.js. */
  function findTodoTrigger(host) {
    const root = host && (host.shadowRoot || host);
    if (!root || typeof root.querySelector !== "function") return null;
    const trigger = root.querySelector(".trigger");
    if (!trigger) return null;
    const label = root.querySelector(".lbl");
    const byAttr = host.dataset && host.dataset.cfLauncher === "todo";
    const byLabel = /планер/i.test(String(trigger.getAttribute("aria-label") || ""));
    const byText = /планер/i.test(String((label && label.textContent) || ""));
    return byAttr || byLabel || byText ? { root, trigger } : null;
  }

  function applyTodoCount(host) {
    const found = findTodoTrigger(host);
    if (!found) return;
    ensureTodoBadgeStyle(found.root);
    const { trigger } = found;
    let badge = trigger.querySelector(".badge.cf-badge");
    if (!badge) {
      badge = found.root.ownerDocument.createElement("span");
      badge.className = "badge cf-badge";
      badge.setAttribute("aria-hidden", "true");
      trigger.appendChild(badge);
    }
    trigger.dataset.count = String(todoOpenCount);
    badge.textContent = todoOpenCount > 99 ? "99+" : String(todoOpenCount);
  }

  function applyTodoCountToAll() {
    for (const host of trackedHosts) applyTodoCount(host);
  }

  function setTodoCount(value) {
    todoOpenCount = normalizeTodoCount(value);
    applyTodoCountToAll();
    return todoOpenCount;
  }

  /** Первичное значение из window.__cfTodoStats (если событие пришло раньше). */
  function syncTodoCount() {
    const stats = global.__cfTodoStats;
    if (stats && typeof stats === "object") setTodoCount(stats.open);
  }

  /**
   * @param {Element} host хост «Запчастей» или «Планера»
   * @returns {Element|null} группа или null, если header ещё не появился
   */
  function mount(host) {
    if (!host) return null;
    // На странице входа кнопки не нужны: убираем уже смонтированную группу
    // (например, после выхода без перезагрузки страницы).
    if (!isAuthed()) {
      removeGroup();
      return null;
    }
    // Открытое полноэкранное окно «Маркета» намеренно вынесено в document.body:
    // внутри header CRM его накрывает сайдбар (свой stacking context).
    // Периодический mount НЕ должен вернуть хост обратно в группу.
    if (host.hasAttribute("data-cart-open") || host.hasAttribute("data-schedule-open")) return null;
    trackedHosts.add(host);
    applyTodoCount(host);
    const container = findContainer();
    // Header может отсутствовать только в момент смены страницы. Не прячем
    // кнопку и не создаём плавающую копию: watchHeader() вернёт её в header.
    // Но группу, застрявшую в форме/модалке или старом header, убираем сразу.
    if (!container) {
      const group = typeof document !== "undefined" && document.getElementById
        ? document.getElementById(GROUP_ID) : null;
      if (group && (!group.isConnected || !isMainPageHeader(group.parentElement))) removeGroup();
      return null;
    }

    ensureTokens();
    host.hidden = false;
    host.removeAttribute("floating");
    host.classList.remove("toolbar");
    host.classList.add("launcher");
    const group = ensureGroup(container);
    if (host.parentElement !== group) group.appendChild(host);
    enforceLauncherOrder(group);
    return group;
  }

  if (typeof global.addEventListener === "function") {
    global.addEventListener(TODO_STATS_EVENT, (event) => {
      const detail = event && event.detail;
      setTodoCount(detail && detail.open);
    });
  }
  // content/crmfix.js шлёт событие при смене loggedIn (в том числе SPA-вход
  // без перезагрузки). Guard читает флаг заново — «не авторизован» не кешируется.
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener(AUTH_EVENT, () => remountAll());
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && isAuthed()) remountAll();
    });
  }
  syncTodoCount();
  watchHeader();
  startWatchdog();

  global.__cfLauncher = {
    GROUP_ID,
    AUTH_EVENT,
    TODO_STATS_EVENT,
    findContainer,
    enforceLauncherOrder,
    isAuthed,
    isLoginScreen,
    mount,
    normalizeTodoCount,
    setTodoCount,
    syncTodoCount
  };
})();
