/**
 * Курьер: задания на доставку запчастей, справочник СЦ/сотрудников и команды
 * оприходования. Веб-клиент и курьер работают через этот сервис, а расширение
 * (у него токен CRM) забирает команды и создаёт закупку в CRM.
 */
import { newId } from "./util.js";

const COMMAND_TAKEN_TTL_MS = 5 * 60 * 1000;

function nowIso(now) {
  return new Date(now()).toISOString();
}

function text(value, limit = 200) {
  return String(value === null || value === undefined ? "" : value).trim().slice(0, limit);
}

/**
 * «Брак»-центры (приём/сдача брака) — не сервисные центры для табеля и
 * курьера. И сам СЦ, и его сотрудники не отдаются и не хранятся: иначе они
 * всплывают в выпадающих списках веб-клиента и на панели расширения.
 */
const HIDDEN_SERVICE_CENTER_RE = /брак/i;

function isHiddenServiceCenter(center) {
  return HIDDEN_SERVICE_CENTER_RE.test(String(center?.name || center?.Name || ""));
}

/** Справочник без скрытых СЦ: их сотрудники тоже не нужны. */
function visibleDirectory(directory) {
  const source = directory && typeof directory === "object" ? directory : {};
  const allCenters = Array.isArray(source.serviceCenters) ? source.serviceCenters : [];
  const hidden = new Set(allCenters.filter(isHiddenServiceCenter).map((center) => center.id));
  const serviceCenters = allCenters.filter((center) => !hidden.has(center.id));
  const employees = (Array.isArray(source.employees) ? source.employees : []).filter(
    (person) => !hidden.has(person.serviceCenterId)
  );
  return { ...source, serviceCenters, employees };
}

function jobList(state) {
  return Object.values(state?.courier?.jobs || {});
}

/** Позиция задания: стабильный id по названию, чтобы коррекция знала что удалять. */
function normalizeItem(item, index) {
  const name = text(item?.name, 500);
  if (!name) return null;
  const qty = Math.max(1, Math.floor(Number(item?.qty) || 1));
  const price = Math.max(0, Number(item?.price) || 0);
  const partId = text(item?.partId, 100);
  return {
    id: text(item?.id, 100) || `item-${index}-${name.toLowerCase().replace(/[^a-zа-яё0-9]+/gi, "-").slice(0, 40)}`,
    name,
    qty,
    price,
    partId: partId || null
  };
}

function normalizeItems(items) {
  const seen = new Set();
  const out = [];
  for (const [index, raw] of (Array.isArray(items) ? items : []).entries()) {
    const item = normalizeItem(raw, index);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

export function createCourier({ store, now = Date.now } = {}) {
  async function readDirectory() {
    const state = await store.read();
    // Фильтруем и на чтении: старые сохранённые справочники уже содержат
    // «Брак», а без синка он бы оставался в списках.
    return { ok: true, ...visibleDirectory(state.courier?.directory || {}) };
  }

  async function saveDirectory(input = {}) {
    const at = nowIso(now);
    await store.update((draft) => {
      draft.courier = draft.courier || {};
      draft.courier.directory = visibleDirectory({
        updatedAt: at,
        serviceCenters: (Array.isArray(input.serviceCenters) ? input.serviceCenters : []).map((sc) => ({
          id: text(sc.id, 100),
          name: text(sc.name, 200),
          code: text(sc.code, 40)
        })).filter((sc) => sc.id),
        employees: (Array.isArray(input.employees) ? input.employees : []).map((person) => ({
          id: text(person.id, 100),
          name: text(person.name, 200),
          serviceCenterId: text(person.serviceCenterId, 100),
          position: text(person.position, 100)
        })).filter((person) => person.id)
      });
    });
    return await readDirectory();
  }

  /**
   * Задания от расширения. Статус и ход курьера не перезаписываются:
   * пока задание в работе, обновляется только служебное время источника.
   */
  async function upsertJobs(jobs = []) {
    const at = nowIso(now);
    let saved = 0;
    await store.update((draft) => {
      draft.courier = draft.courier || { jobs: {} };
      draft.courier.jobs = draft.courier.jobs || {};
      for (const raw of Array.isArray(jobs) ? jobs : []) {
        const id = text(raw?.id, 100);
        const items = normalizeItems(raw?.items);
        if (!id || !items.length) continue;
        const previous = draft.courier.jobs[id];
        const incoming = {
          id,
          orderNum: text(raw.orderNum, 64),
          orderDate: text(raw.orderDate, 40),
          supplierKey: text(raw.supplierKey, 80),
          supplierLabel: text(raw.supplierLabel, 200),
          supplierName: text(raw.supplierName, 200),
          serviceCenterId: text(raw.serviceCenterId, 100),
          serviceCenterName: text(raw.serviceCenterName, 200),
          items,
          sourceUpdatedAt: text(raw.sourceUpdatedAt, 40) || at
        };
        if (!previous) {
          draft.courier.jobs[id] = {
            ...incoming,
            status: "new",
            courierId: "",
            courierName: "",
            note: "",
            result: null,
            createdAt: at,
            updatedAt: at
          };
          saved += 1;
          continue;
        }
        // В работе состав не меняем: курьер уже мог забрать эти позиции.
        if (previous.status !== "new" && previous.status !== "failed") {
          draft.courier.jobs[id] = {
            ...previous,
            ...incoming,
            items: previous.items,
            updatedAt: at
          };
          continue;
        }
        draft.courier.jobs[id] = { ...previous, ...incoming, items, updatedAt: at };
        saved += 1;
      }
    });
    return { ok: true, saved };
  }

  async function listJobs({ serviceCenterId = "", status = "" } = {}) {
    const state = await store.read();
    const jobs = jobList(state)
      .filter((job) => !serviceCenterId || job.serviceCenterId === serviceCenterId)
      .filter((job) => !status || job.status === status)
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return { ok: true, jobs };
  }

  function cancelPendingCommands(draft, jobId) {
    for (const command of Object.values(draft.courier.commands || {})) {
      if (command.jobId !== jobId || command.doneAt) continue;
      command.doneAt = nowIso(now);
      command.result = { ok: false, error: "Отменено курьером", invoiceId: "" };
    }
  }

  async function setJobStatus(id, input = {}) {
    const jobId = text(id, 100);
    const status = text(input.status, 40);
    const at = nowIso(now);
    return await store.update((draft) => {
      draft.courier.commands = draft.courier.commands || {};
      const job = draft.courier.jobs?.[jobId];
      if (!job) return { ok: false, error: "Задание не найдено" };

      if (input.courierId) job.courierId = text(input.courierId, 100);
      if (input.courierName) job.courierName = text(input.courierName, 200);
      if (input.note !== undefined) job.note = text(input.note, 500);

      if (status === "picked_up") {
        if (!["new", "failed", "picked_up"].includes(job.status)) {
          return { ok: false, error: "Задание уже в другом статусе" };
        }
        job.status = "picked_up";
        job.result = null;
      } else if (status === "cancelled") {
        if (job.status === "delivered" || job.status === "cancelled") {
          return { ok: false, error: "Задание уже закрыто" };
        }
        cancelPendingCommands(draft, jobId);
        job.status = "cancelled";
      } else if (status === "correction") {
        const remove = new Set((Array.isArray(input.removedItemIds) ? input.removedItemIds : []).map(String));
        job.items = job.items.filter((item) => !remove.has(String(item.id)));
        if (!job.items.length) {
          cancelPendingCommands(draft, jobId);
          job.status = "cancelled";
        } else if (job.status === "delivering") {
          // Команда ещё не выполнена: отзываем и возвращаем в работу.
          cancelPendingCommands(draft, jobId);
          job.status = "picked_up";
        }
      } else if (status === "delivered") {
        if (job.status === "delivered" || job.status === "delivering") {
          return { ok: false, error: "Задание уже отправлено на приход" };
        }
        if (!["picked_up", "new", "failed"].includes(job.status)) {
          return { ok: false, error: "Сначала отметьте «Забрал»" };
        }
        const commandId = `cmd-${newId()}`;
        draft.courier.commands[commandId] = {
          id: commandId,
          jobId,
          type: "deliver",
          items: job.items.map((item) => ({ ...item })),
          supplierName: job.supplierName,
          serviceCenterId: job.serviceCenterId,
          orderNum: job.orderNum,
          createdAt: at,
          takenAt: null,
          doneAt: null,
          result: null
        };
        job.status = "delivering";
        job.result = null;
      } else if (status === "retry") {
        if (job.status !== "failed") return { ok: false, error: "Повтор доступен только после ошибки" };
        job.status = "picked_up";
        job.result = null;
      } else {
        return { ok: false, error: "Неизвестный статус" };
      }

      job.updatedAt = at;
      return { ok: true, job };
    });
  }

  /**
   * Команды для расширения. take=true помечает выданные, чтобы два воркера
   * не выполнили один приход дважды; зависшие команды выдаются снова через 5 минут.
   */
  async function listCommands({ take = false } = {}) {
    const current = now();
    let pending = [];
    await store.update((draft) => {
      draft.courier.commands = draft.courier.commands || {};
      for (const command of Object.values(draft.courier.commands)) {
        if (command.doneAt) continue;
        const takenAt = Date.parse(command.takenAt || "");
        if (Number.isFinite(takenAt) && current - takenAt < COMMAND_TAKEN_TTL_MS) continue;
        pending.push(structuredClone(command));
        if (take) command.takenAt = nowIso(now);
      }
    });
    pending.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    return { ok: true, commands: pending };
  }

  async function commandResult(id, result = {}) {
    const commandId = text(id, 100);
    const at = nowIso(now);
    return await store.update((draft) => {
      const command = draft.courier.commands?.[commandId];
      if (!command) return { ok: false, error: "Команда не найдена" };
      if (command.doneAt) return { ok: true, already: true };
      const ok = result.ok === true;
      command.doneAt = at;
      command.result = {
        ok,
        invoiceId: text(result.invoiceId, 100),
        error: text(result.error, 1000)
      };
      const job = draft.courier.jobs?.[command.jobId];
      if (job) {
        job.status = ok ? "delivered" : "failed";
        job.result = { ...command.result, at };
        job.updatedAt = at;
      }
      return { ok: true, command };
    });
  }

  return {
    readDirectory,
    saveDirectory,
    upsertJobs,
    listJobs,
    setJobStatus,
    listCommands,
    commandResult
  };
}
