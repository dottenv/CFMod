// Домен «Планер»: сообщения TODO_* и отдельный remote-канал.
//
// Раньше это был кусок switch на 130 строк внутри background/messages.js.
// Теперь домен — объект «тип сообщения → обработчик», который подмешивается
// в диспетчер. Ни один обработчик не вызывает queueEvent с содержимым задач.

import {
  TODO_UPSERT_FIELDS,
  readTodoState,
  writeTodoState,
  todoResult,
  applyLocalTodoUpsert,
  applyLocalTodoDelete,
  applyLocalTodoStatus,
  applyLocalTodoLinkOrder
} from "../todo.js";
import {
  readRemoteSettings,
  writeRemoteSettings,
  closeRemoteStream,
  syncRemoteStream,
  ensureRemoteSync,
  clearRemotePushTimer,
  queueRemoteDelete,
  pullRemoteTasks,
  flushRemotePush
} from "../remote.js";
import { syncTaskRecordsFromLogs } from "../orders.js";
import { normalizeTodoState } from "../../shared/todo/index.js";

export const TODO_HANDLERS = {
  TODO_LIST: async () => {
    return todoResult(await readTodoState());
  },

  // Чтение скрытых маркеров задач из истории заказа. Офлайн-safe:
  // без токена/сети возвращаем пустой список, локальные задачи не трогаем.
  TODO_SYNC: async (msg) => {
    return await syncTaskRecordsFromLogs(msg.orderNums);
  },

  TODO_UPSERT: async (msg) => {
    // Whitelist полей сообщения: suppressMarker/suppressRemote — часть
    // контракта, всё остальное в локальный планер не попадает.
    for (const key of Object.keys(msg)) {
      if (!TODO_UPSERT_FIELDS.includes(key)) return { ok: false, error: `Недопустимое поле: ${key}` };
    }
    for (const flag of ["suppressMarker", "suppressRemote"]) {
      if (msg[flag] !== undefined && typeof msg[flag] !== "boolean") {
        return { ok: false, error: `Некорректный флаг ${flag}` };
      }
    }
    const hasTask = msg.task !== undefined && msg.task !== null;
    const hasView = msg.view !== undefined && msg.view !== null;
    if (!hasTask && !hasView) return { ok: false, error: "Нет данных для сохранения" };
    const res = await applyLocalTodoUpsert({
      task: hasTask ? msg.task : null,
      view: hasView ? msg.view : null,
      suppressMarker: msg.suppressMarker,
      suppressRemote: msg.suppressRemote
    });
    if (!res.ok) return res;
    return todoResult(res.state, res.task ? { task: res.task } : {});
  },

  TODO_DELETE: async (msg) => {
    const res = await applyLocalTodoDelete({ id: msg.id });
    if (!res.ok) return res;
    return todoResult(res.state, { id: res.id });
  },

  TODO_SET_STATUS: async (msg) => {
    if (msg.suppressRemote !== undefined && typeof msg.suppressRemote !== "boolean") {
      return { ok: false, error: "Некорректный флаг suppressRemote" };
    }
    const res = await applyLocalTodoStatus({
      id: msg.id,
      status: msg.status,
      suppressRemote: msg.suppressRemote
    });
    if (!res.ok) return res;
    return todoResult(res.state, { task: res.task });
  },

  TODO_LINK_ORDER: async (msg) => {
    if (msg.suppressRemote !== undefined && typeof msg.suppressRemote !== "boolean") {
      return { ok: false, error: "Некорректный флаг suppressRemote" };
    }
    const res = await applyLocalTodoLinkOrder({
      id: msg.id,
      orderRef: msg.orderRef,
      orderNum: msg.orderNum,
      orderId: msg.orderId,
      href: msg.href,
      suppressRemote: msg.suppressRemote
    });
    if (!res.ok) return res;
    return todoResult(res.state, { task: res.task });
  },

  // ---------- отдельный remote-канал §3 SPEC ----------
  // Не имеет отношения к stats-бэкенду :8000 и не вызывает queueEvent.
  // Адрес приходит из конфига инсталлятора; в UI только вкл/выкл авто-режима.
  TODO_REMOTE_ENABLE: async () => {
    await writeRemoteSettings({ auto: true });
    let result;
    try {
      result = await ensureRemoteSync();
    } catch (_) {
      result = { ok: false, error: "Сервер синхронизации недоступен" };
    }
    await syncRemoteStream();
    const sync = {
      ok: result.ok !== false,
      error: result.error || null,
      applied: result.applied || 0,
      deleted: result.deleted || 0,
      reason: result.reason || null
    };
    return { ok: true, settings: await readRemoteSettings(), sync };
  },

  TODO_REMOTE_DISABLE: async () => {
    closeRemoteStream();
    clearRemotePushTimer();
    const next = await writeRemoteSettings({
      enabled: false,
      auto: false,
      lastError: null
    });
    return { ok: true, settings: next };
  },

  TODO_REMOTE_STATUS: async () => {
    const settings = await readRemoteSettings();
    const state = await readTodoState();
    return { ok: true, settings, localRevision: state.revision };
  },

  TODO_REMOTE_SYNC: async () => {
    return await pullRemoteTasks();
  },

  TODO_RESET: async (msg) => {
    if (!msg.confirm) {
      return { ok: false, error: "Для сброса планера нужно подтверждение." };
    }
    const prev = await readTodoState();
    const state = normalizeTodoState(null, Date.now());
    state.revision = prev.revision + 1;
    await writeTodoState(state);
    // Сброс синхронизируется как набор tombstones: сервер удалит все
    // записи, которые были локально до подтверждённой очистки планера.
    const deletedAt = Date.now();
    // Дожидаемся записи ВСЕХ tombstones в outbox (queueRemoteMutation
    // сериализован), чтобы последующий flush отправил их целиком и не
    // терялись задачи при параллельном read-modify-write.
    const pending = [];
    for (const task of prev.tasks) pending.push(queueRemoteDelete(task, { now: deletedAt }));
    await Promise.all(pending);
    // Сразу проталкиваем tombstones на сервер, чтобы веб увидел очистку.
    try { await flushRemotePush(); } catch (_) { /* outbox сохранён, отправится позже */ }
    return todoResult(state);
  }
};
