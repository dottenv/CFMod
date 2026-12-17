// «График работы» — полноэкранный табель смен рядом с «Маркетом» и «Планером».
//
// Данные живут на CFMod-сервере и правятся администратором в веб-клиенте
// (PUT /api/schedule). Здесь только чтение: кнопка в общей группе лаунчеров,
// месяц, сервисный центр и таблица «сотрудники × дни».
(() => {
  if (!window.__cfLauncher) return;
  if (window.__crmfixScheduleMounted) return;
  window.__crmfixScheduleMounted = true;

  const HOST_ID = "crmfix-schedule-widget";
  const OPEN_ATTR = "data-schedule-open";
  const WEEKDAYS = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];

  const state = {
    open: false,
    month: monthKey(new Date()),
    centerId: "",
    loading: false,
    error: "",
    data: null,
    bodyOverflow: ""
  };

  function monthKey(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
  }

  function monthLabel(month) {
    const [year, m] = month.split("-").map(Number);
    return new Date(year, m - 1, 1).toLocaleDateString("ru-RU", { month: "long", year: "numeric" });
  }

  function daysInMonth(month) {
    const [year, m] = month.split("-").map(Number);
    return new Date(year, m, 0).getDate();
  }

  function isWeekend(month, day) {
    const [year, m] = month.split("-").map(Number);
    const weekday = new Date(year, m - 1, day).getDay();
    return weekday === 0 || weekday === 6;
  }

  function weekdayName(month, day) {
    const [year, m] = month.split("-").map(Number);
    return WEEKDAYS[new Date(year, m - 1, day).getDay()];
  }

  function esc(value) {
    return String(value === null || value === undefined ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /**
   * Устойчивый оттенок сотрудника: один и тот же цвет на всех устройствах,
   * чтобы табель не был серой стеной и люди находились глазами.
   */
  function employeeHue(id) {
    let hash = 0x811c9dc5;
    const src = String(id || "");
    for (let i = 0; i < src.length; i += 1) {
      hash ^= src.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash % 360;
  }

  function initials(name) {
    return String(name || "")
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part.charAt(0).toLocaleUpperCase("ru-RU"))
      .join("");
  }

  function hourLabel(time) {
    return String(time || "").replace(/:00$/, "").replace(/^0/, "");
  }

  function shiftLabel(shift) {
    if (!shift) return "";
    if (shift.start && shift.end) return `${hourLabel(shift.start)}–${hourLabel(shift.end)}`;
    return String(shift.code || "");
  }

  function shiftTone(shift) {
    if (!shift) return "muted";
    if (shift.code === "В") return "off";
    if (shift.code === "О") return "vacation";
    return "work";
  }

  const host = document.createElement("span");
  host.id = HOST_ID;
  document.documentElement.appendChild(host);
  const root = host.attachShadow({ mode: "open" });

  root.innerHTML = `
    <style>
      :host {
        all: initial;
        display: none;
        font: var(--cf-font-size, 14px) / var(--cf-line-height, 1.4) var(--cf-font, system-ui, sans-serif);
        color: var(--cf-text, #202124);
      }
      :host(.launcher) { display: inline-flex; align-items: center; }
      /* Открытое окно вынесено в body: внутри header CRM панель перекрывал бы
         сайдбар (собственный stacking context). */
      :host([${OPEN_ATTR}]) {
        display: block !important; position: fixed; inset: 0;
        width: 100vw; height: 100vh; z-index: 2147483647;
      }
      :host([hidden]) { display: none !important; }
      * { box-sizing: border-box; }

      .trigger {
        position: relative;
        display: inline-flex; align-items: center; justify-content: center; gap: var(--cf-btn-gap, 6px);
        height: var(--cf-btn-height, 32px); padding: 0 var(--cf-btn-padding-x, 10px); white-space: nowrap;
        border: 1px solid var(--cf-launcher-border, transparent); border-radius: var(--cf-btn-radius, 6px); cursor: pointer;
        background: var(--cf-launcher-bg, #fff); color: var(--cf-launcher-text, #202124);
        font: var(--cf-btn-font-weight, 400) var(--cf-btn-font-size, 13px) / 1.4 var(--cf-font, system-ui, sans-serif);
        box-shadow: var(--cf-launcher-shadow, none);
        transition: background var(--cf-motion-fast, .15s), color var(--cf-motion-fast, .15s);
      }
      .trigger:active { background: var(--cf-launcher-active-bg, #eef2f7); }
      .trigger:focus-visible {
        outline: var(--cf-btn-focus-width, 2px) solid var(--cf-launcher-focus-border, #4f7fc4);
        outline-offset: var(--cf-btn-focus-offset, 2px);
      }
      .trigger svg { width: var(--cf-btn-icon-size, 16px); height: var(--cf-btn-icon-size, 16px); display: block; flex: 0 0 auto; }
      .lbl { font-weight: var(--cf-btn-font-weight, 400); }

      .pop {
        position: fixed; inset: 0; width: 100vw; height: 100vh;
        display: flex; flex-direction: column; overflow: hidden;
        background: var(--cf-surface, #fff); color: var(--cf-text, #202124);
        font: 14px / 1.45 var(--cf-font, system-ui, sans-serif);
      }
      .pop.hidden { display: none !important; }
      .head {
        flex: 0 0 auto; display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
        padding: 10px 14px; border-bottom: 1px solid var(--cf-border-panel, #e5e7eb);
        background: var(--cf-card, #fff);
      }
      .head-title { font-size: 15px; font-weight: 700; }
      .head-sub { font-size: 11px; color: var(--cf-muted, #6b7280); }
      .head-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-left: auto; }
      .nav-btn, .close-btn, .refresh-btn {
        min-height: 32px; padding: 0 10px; border: 1px solid var(--cf-input-border, #d1d5db);
        border-radius: var(--cf-radius-sm, 6px); background: var(--cf-white, #fff);
        color: var(--cf-text-2, #374151); font: inherit; font-size: 12px; cursor: pointer;
      }
      .nav-btn:hover, .close-btn:hover, .refresh-btn:hover { border-color: var(--cf-primary, #2f5fa8); color: var(--cf-primary, #2f5fa8); }
      .month { min-width: 132px; text-align: center; font-size: 13px; font-weight: 600; text-transform: capitalize; }
      .center-label {
        max-width: 340px; padding: 0 8px; font-size: 12px; font-weight: 600;
        color: var(--cf-text-2, #374151); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      .updated { font-size: 11px; color: var(--cf-muted-2, #9ca3af); }
      .body { flex: 1 1 auto; min-height: 0; overflow: auto; }
      .note { padding: 18px; font-size: 13px; color: var(--cf-muted, #6b7280); }
      .note.err { color: var(--cf-err, #b42318); }

      table { width: 100%; border-collapse: collapse; font-size: 11px; }
      thead th {
        position: sticky; top: 0; z-index: 10; padding: 4px 0;
        background: var(--cf-card, #fff); border-bottom: 1px solid var(--cf-border-panel, #e5e7eb);
        font-weight: 600; color: var(--cf-muted, #6b7280); text-align: center;
      }
      thead th.emp-head { left: 0; z-index: 20; text-align: left; padding: 8px 14px; min-width: 168px; }
      thead th.weekend { background: var(--cf-soft-2, #f3f4f6); }
      thead .day { display: block; font-size: 11px; color: var(--cf-text, #202124); }
      thead .wd { display: block; font-size: 9px; text-transform: uppercase; color: var(--cf-muted-2, #9ca3af); }
      tbody tr { --emp-hue: 212; }
      tbody th.emp {
        position: sticky; left: 0; z-index: 5; min-width: 196px; padding: 5px 12px 5px 9px;
        background: var(--cf-card, #fff); border-bottom: 1px solid var(--cf-border-soft, #eef0f3);
        border-right: 1px solid var(--cf-border-soft, #eef0f3);
        border-left: 3px solid hsl(var(--emp-hue) 62% 72%);
        text-align: left; font-weight: 400;
      }
      tbody tr:hover th.emp { background: hsl(var(--emp-hue) 70% 97%); }
      tbody th.emp .who { display: flex; align-items: center; gap: 7px; }
      tbody th.emp .who-text { min-width: 0; }
      /* Цветная метка сотрудника: инициалы на мягком фоне своего оттенка. */
      tbody th.emp .avatar {
        flex: 0 0 auto; width: 22px; height: 22px; border-radius: 50%;
        display: inline-flex; align-items: center; justify-content: center;
        background: hsl(var(--emp-hue) 78% 93%); color: hsl(var(--emp-hue) 52% 30%);
        border: 1px solid hsl(var(--emp-hue) 62% 82%);
        font-size: 9px; font-weight: 700; letter-spacing: .02em;
      }
      tbody th.emp .name { display: block; font-size: 12px; font-weight: 600; }
      tbody th.emp .sub { display: block; font-size: 10px; color: var(--cf-muted-2, #9ca3af); }
      tbody .group-row th {
        position: sticky; left: 0; padding: 5px 14px; text-align: left;
        background: var(--cf-soft-2, #f3f4f6); border-bottom: 1px solid var(--cf-border-soft, #eef0f3);
        font-size: 10px; text-transform: uppercase; letter-spacing: .05em; color: var(--cf-muted, #6b7280);
      }
      td.cell {
        min-width: 46px; height: 38px; padding: 0; text-align: center;
        border-bottom: 1px solid var(--cf-border-soft, #eef0f3);
        border-left: 1px solid var(--cf-border-soft, #eef0f3);
        color: var(--cf-muted-2, #9ca3af); font-size: 10px;
      }
      td.cell.weekend { background: rgba(17, 24, 34, .035); }
      td.cell.work {
        background: hsl(var(--emp-hue) 78% 96%);
        color: hsl(var(--emp-hue) 48% 27%); font-weight: 600;
      }
      td.cell.work.weekend { background: hsl(var(--emp-hue) 70% 93%); }
      td.cell.off { color: var(--cf-muted, #6b7280); }
      td.cell.vacation { color: var(--cf-warn, #b54708); }
    </style>

    <button class="trigger" type="button" data-act="open" title="График работы"
            aria-haspopup="dialog" aria-expanded="false" aria-controls="cf-schedule-panel">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
           stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="3.5" y="5" width="17" height="15" rx="2"></rect>
        <path d="M8 3v4M16 3v4M3.5 10h17M12 13v3l2 1"></path>
      </svg>
      <span class="lbl">График</span>
    </button>

    <div class="pop hidden" id="cf-schedule-panel" role="dialog" aria-modal="true" aria-label="График работы">
      <div class="head">
        <div>
          <div class="head-title">График работы</div>
          <div class="head-sub">Табель смен. Редактирует администратор в веб-клиенте CFMod.</div>
        </div>
        <div class="head-actions">
          <button class="nav-btn" type="button" data-act="prev" title="Предыдущий месяц" aria-label="Предыдущий месяц">‹</button>
          <span class="month" data-role="month"></span>
          <button class="nav-btn" type="button" data-act="next" title="Следующий месяц" aria-label="Следующий месяц">›</button>
          <span class="center-label" data-role="center"></span>
          <span class="updated" data-role="updated"></span>
          <button class="refresh-btn" type="button" data-act="refresh" title="Обновить">↻</button>
          <button class="close-btn" type="button" data-act="close" title="Закрыть" aria-label="Закрыть график">✕</button>
        </div>
      </div>
      <div class="body" data-role="body"></div>
    </div>
  `;

  const trigger = root.querySelector(".trigger");
  const pop = root.querySelector(".pop");
  const monthEl = root.querySelector('[data-role="month"]');
  const centerEl = root.querySelector('[data-role="center"]');
  const updatedEl = root.querySelector('[data-role="updated"]');
  const bodyEl = root.querySelector('[data-role="body"]');

  const { send } = window.__cfBridge.createBridge({
    timeoutMs: 15000,
    retry: false,
    timeoutText: "Сервер CFMod не ответил. Проверьте, что он запущен.",
    brokenText: "CFMod сейчас недоступен. Обновите страницу."
  });

  /** Подпись: показываем все сервисы; текущий СЦ из CRM — только как контекст. */
  function renderCenterLabel() {
    const centers = state.data && Array.isArray(state.data.serviceCenters) ? state.data.serviceCenters : [];
    const current = centers.find((item) => item.id === state.data?.currentServiceCenterId);
    if (state.centerId) {
      const selected = centers.find((item) => item.id === state.centerId);
      centerEl.textContent = selected
        ? (selected.code ? `${selected.code} · ${selected.name}` : selected.name)
        : "Выбранный сервисный центр";
      return;
    }
    if (current) {
      centerEl.textContent = `Все сервисы (вы в CRM: ${current.code || current.name})`;
      return;
    }
    centerEl.textContent = "Все сервисы";
  }

  function renderTable() {
    const data = state.data;
    const month = state.month;
    const days = daysInMonth(month);
    const centers = Array.isArray(data.serviceCenters) ? data.serviceCenters : [];
    const people = Array.isArray(data.employees) ? data.employees : [];
    const shifts = new Map();
    for (const shift of Array.isArray(data.shifts) ? data.shifts : []) {
      shifts.set(`${shift.serviceCenterId}|${shift.employeeId}|${shift.day}`, shift);
    }

    const groups = centers
      .filter((center) => !state.centerId || center.id === state.centerId)
      .map((center) => ({
        id: center.id,
        title: center.code ? `${center.code} · ${center.name}` : center.name,
        employees: people.filter((person) => person.serviceCenterId === center.id)
      }))
      .filter((group) => group.employees.length);

    // Сотрудники без привязки к СЦ тоже должны быть видны, иначе "пропадают" люди.
    if (!state.centerId) {
      const known = new Set(centers.map((center) => center.id));
      const orphans = people.filter((person) => !known.has(person.serviceCenterId));
      if (orphans.length) groups.push({ id: "", title: "Без сервиса", employees: orphans });
    }

    if (!groups.length) {
      bodyEl.innerHTML = state.centerId
        ? '<div class="note">По этому сервисному центру нет сотрудников в справочнике. Обновите справочник в настройках CFMod.</div>'
        : '<div class="note">Справочник сотрудников пуст. Откройте CrmFix с установленным CFMod и нажмите «Обновить» в настройках расширения — филиалы и сотрудники сохранятся на сервере.</div>';
      return;
    }

    const head = [`<tr><th class="emp-head">Сотрудник</th>`]
      .concat(
        Array.from({ length: days }, (_, index) => {
          const day = index + 1;
          const weekend = isWeekend(month, day);
          return `<th class="${weekend ? "weekend" : ""}"><span class="day">${day}</span><span class="wd">${weekdayName(
            month,
            day
          )}</span></th>`;
        })
      )
      .join("") + "</tr>";

    const body = groups
      .map((group) => {
        const rows = group.employees
          .map((person) => {
            const total = Array.from({ length: days }, (_, index) => index + 1).reduce((sum, day) => {
              const shift = shifts.get(`${person.serviceCenterId}|${person.id}|${day}`);
              return sum + (shift && shift.start ? 1 : 0);
            }, 0);
            const cells = Array.from({ length: days }, (_, index) => {
              const day = index + 1;
              const shift = shifts.get(`${person.serviceCenterId}|${person.id}|${day}`);
              const weekend = isWeekend(month, day);
              return `<td class="cell ${weekend ? "weekend" : ""} ${shiftTone(shift)}">${
                shiftLabel(shift) || "—"
              }</td>`;
            }).join("");
            const hue = employeeHue(person.id);
            return `<tr style="--emp-hue: ${hue}"><th class="emp"><span class="who"><span class="avatar" aria-hidden="true">${esc(
              initials(person.name)
            )}</span><span class="who-text"><span class="name">${esc(person.name)}</span><span class="sub">${esc(
              person.position ? `${person.position} · ` : ""
            )}${total} смен</span></span></span></th>${cells}</tr>`;
          })
          .join("");
        return `<tbody><tr class="group-row"><th colspan="${days + 1}">${esc(group.title)}</th></tr>${rows}</tbody>`;
      })
      .join("");

    bodyEl.innerHTML = `<table><thead>${head}</thead>${body}</table>`;
  }

  function render() {
    monthEl.textContent = monthLabel(state.month);
    updatedEl.textContent =
      state.data && state.data.updatedAt
        ? `обновлено ${new Date(state.data.updatedAt).toLocaleString("ru-RU", {
            day: "numeric",
            month: "short",
            hour: "2-digit",
            minute: "2-digit"
          })}`
        : "";
    if (state.loading) {
      bodyEl.innerHTML = '<div class="note">Загружаю табель…</div>';
      return;
    }
    if (state.error) {
      bodyEl.innerHTML = `<div class="note err">${esc(state.error)}</div>`;
      return;
    }
    if (!state.data) {
      bodyEl.innerHTML = '<div class="note">Данных нет.</div>';
      return;
    }
    renderCenterLabel();
    renderTable();
  }

  async function load() {
    state.loading = true;
    state.error = "";
    render();
    const response = await send({
      type: "SCHEDULE_GET",
      month: state.month,
      serviceCenterId: state.centerId
    });
    state.loading = false;
    if (!response || response.ok !== true) {
      state.error = (response && response.error) || "Не удалось загрузить график.";
      render();
      return;
    }
    state.data = response;
    state.centerId = String(response.serviceCenterId || state.centerId || "");
    render();
  }

  function parkHost(open) {
    if (open) {
      if (host.parentElement !== document.body) document.body.appendChild(host);
      host.setAttribute(OPEN_ATTR, "");
      host.classList.remove("launcher");
      state.bodyOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      return;
    }
    host.removeAttribute(OPEN_ATTR);
    document.body.style.overflow = state.bodyOverflow || "";
    if (window.__cfLauncher && typeof window.__cfLauncher.mount === "function") {
      window.__cfLauncher.mount(host);
    }
  }

  function setOpen(open) {
    if (state.open === open) return;
    state.open = open;
    parkHost(open);
    pop.classList.toggle("hidden", !open);
    trigger.setAttribute("aria-expanded", String(open));
    if (open) {
      void load();
      const closeBtn = root.querySelector('[data-act="close"]');
      if (closeBtn && typeof closeBtn.focus === "function") closeBtn.focus();
    }
  }

  function stepMonth(delta) {
    const [year, m] = state.month.split("-").map(Number);
    state.month = monthKey(new Date(year, m - 1 + delta, 1));
    void load();
  }

  root.addEventListener("click", (event) => {
    const target = event.target && event.target.closest ? event.target.closest("[data-act]") : null;
    if (!target) return;
    const act = target.getAttribute("data-act");
    if (act === "open") setOpen(true);
    else if (act === "close") setOpen(false);
    else if (act === "prev") stepMonth(-1);
    else if (act === "next") stepMonth(1);
    else if (act === "refresh") void load();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && state.open) {
      event.preventDefault();
      setOpen(false);
    }
  });

  function ensureMounted() {
    if (state.open) return;
    window.__cfLauncher.mount(host);
  }

  ensureMounted();
  setInterval(ensureMounted, 1500);
})();
