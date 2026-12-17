import { useEffect, useState } from "react";
import { api } from "../api";
import { DIRECTORY_CACHE_KEY, loadCache, saveCache } from "../offline";
import { useDoubleTap } from "../hooks/useDoubleTap";
import { useModalFocus } from "../hooks/useModalFocus";
import type {
  CourierDirectory,
  LocalTask,
  OrderOption,
  OrderRef,
  Priority,
  Status,
  Task,
  TaskDraft
} from "../types";
import {
  draftToPatch,
  formatTimestamp,
  inputToIso,
  isoToInput,
  orderCaption,
  PRIORITY_LABEL,
  STATUS_LABEL,
  uid
} from "../utils";
import { CheckIcon, CloseIcon } from "./Icons";

const DELETE_TAP_MS = 4000;
const cfLabel = "mb-cf-1 block text-xs font-semibold text-cf-muted";

interface Form {
  title: string;
  notes: string;
  status: Status;
  priority: Priority;
  due: string;
  assignee: string;
  orderNum: string;
  orderRef: OrderRef | null;
  checklist: TaskDraft["checklist"];
}

const STATUSES = Object.keys(STATUS_LABEL) as Status[];
const PRIORITIES = Object.keys(PRIORITY_LABEL) as Priority[];
const QUICK: Status[] = ["in_progress", "done", "cancelled"];

function emptyForm(assignee: string): Form {
  return {
    title: "",
    notes: "",
    status: "todo",
    priority: "normal",
    due: "",
    assignee,
    orderNum: "",
    orderRef: null,
    checklist: []
  };
}

function formFromTask(task: LocalTask): Form {
  return {
    title: task.title,
    notes: task.notes,
    status: task.status,
    priority: task.priority,
    due: isoToInput(task.dueAt),
    assignee: task.assignee ?? "",
    orderNum: task.orderRef?.num ?? "",
    orderRef: task.orderRef ?? null,
    checklist: task.checklist.map((item) => ({ ...item }))
  };
}

/** Сотрудники из справочника: value — имя, оно же уходит исполнителем задачи. */
function directoryAssignees(directory: CourierDirectory | null): Array<{ name: string; detail: string }> {
  const centers = new Map((directory?.serviceCenters ?? []).map((center) => [center.id, center.name]));
  const byName = new Map<string, string>();
  for (const employee of directory?.employees ?? []) {
    const name = employee.name.trim();
    if (!name) continue;
    const detail = [employee.position, centers.get(employee.serviceCenterId)]
      .filter(Boolean)
      .join(" · ");
    const previous = byName.get(name);
    if (!previous || (!previous.includes(detail) && detail)) {
      byName.set(name, previous ? `${previous} · ${detail}` : detail);
    }
  }
  return Array.from(byName, ([name, detail]) => ({ name, detail })).sort((a, b) =>
    a.name.localeCompare(b.name, "ru")
  );
}

function toDraft(form: Form): TaskDraft {
  return {
    title: form.title,
    notes: form.notes,
    status: form.status,
    priority: form.priority,
    dueAt: inputToIso(form.due),
    assignee: form.assignee,
    orderNum: form.orderNum,
    orderRef: form.orderRef,
    checklist: form.checklist
  };
}

interface Props {
  task?: LocalTask;
  defaultAssignee: string;
  onClose: () => void;
  onCreate: (draft: TaskDraft) => void;
  onSave: (id: string, patch: Partial<Task>) => void;
  onDelete: (id: string) => void;
  onStatus: (id: string, status: Status) => void;
}

export function TaskSheet({
  task,
  defaultAssignee,
  onClose,
  onCreate,
  onSave,
  onDelete,
  onStatus
}: Props) {
  const [form, setForm] = useState<Form>(() => (task ? formFromTask(task) : emptyForm(defaultAssignee)));
  const [orderQuery, setOrderQuery] = useState(() => (task?.orderRef ? orderCaption(task.orderRef) : ""));
  const [orderOptions, setOrderOptions] = useState<OrderOption[]>([]);
  const [assignees, setAssignees] = useState<Array<{ name: string; detail: string }>>([]);
  const [orderLoading, setOrderLoading] = useState(false);
  const [orderFocused, setOrderFocused] = useState(false);
  const dialogRef = useModalFocus<HTMLDivElement>(onClose);
  const { armed, tap } = useDoubleTap(DELETE_TAP_MS, () => {
    if (task) onDelete(task.id);
    onClose();
  });

  /** Нечёткий поиск заказов: сервер отдаёт номер + модель, подсказка обновляется с дебаунсом. */
  useEffect(() => {
    if (!orderFocused || form.orderRef || orderQuery.trim().length < 2) {
      setOrderOptions([]);
      setOrderLoading(false);
      return;
    }
    let active = true;
    setOrderLoading(true);
    const timer = window.setTimeout(() => {
      api
        .orders(orderQuery.trim(), 20)
        .then((options) => {
          if (active) setOrderOptions(options);
        })
        .catch(() => {
          if (active) setOrderOptions([]);
        })
        .finally(() => {
          if (active) setOrderLoading(false);
        });
    }, 220);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [orderFocused, form.orderRef, orderQuery]);

  /** Список исполнителей: сначала кэш, затем свежий справочник сервера. */
  useEffect(() => {
    let active = true;
    setAssignees(directoryAssignees(loadCache<CourierDirectory>(DIRECTORY_CACHE_KEY)));
    api.courier
      .directory()
      .then((directory) => {
        saveCache(DIRECTORY_CACHE_KEY, directory);
        if (active) setAssignees(directoryAssignees(directory));
      })
      .catch(() => {
        // Без справочника остаёмся на кэше: ручной ввод больше не нужен.
      });
    return () => {
      active = false;
    };
  }, []);

  const assigneeOptions = (() => {
    const options = [...assignees];
    for (const name of [defaultAssignee, form.assignee]) {
      const value = name.trim();
      if (value && !options.some((option) => option.name === value)) {
        options.push({ name: value, detail: "" });
      }
    }
    return options;
  })();

  const set = <K extends keyof Form>(key: K, value: Form[K]): void => {
    setForm((previous) => ({ ...previous, [key]: value }));
  };

  const selectOrder = (option: OrderOption): void => {
    setForm((previous) => ({
      ...previous,
      orderNum: option.num,
      orderRef: {
        num: option.num,
        id: option.id,
        href: "",
        ...(option.model ? { model: option.model } : {})
      }
    }));
    setOrderQuery(orderCaption({ num: option.num, id: option.id, href: "", model: option.model }));
    setOrderOptions([]);
    setOrderFocused(false);
  };

  const clearOrder = (): void => {
    setForm((previous) => ({ ...previous, orderNum: "", orderRef: null }));
    setOrderQuery("");
    setOrderOptions([]);
    setOrderFocused(false);
  };

  const updateItem = (id: string, patch: Partial<TaskDraft["checklist"][number]>): void => {
    setForm((previous) => ({
      ...previous,
      checklist: previous.checklist.map((item) => (item.id === id ? { ...item, ...patch } : item))
    }));
  };

  const addItem = (): void => {
    setForm((previous) => ({
      ...previous,
      checklist: [...previous.checklist, { id: uid(), text: "", done: false }]
    }));
  };

  const removeItem = (id: string): void => {
    setForm((previous) => ({
      ...previous,
      checklist: previous.checklist.filter((item) => item.id !== id)
    }));
  };

  const save = (): void => {
    if (!form.title.trim()) return;
    const draft = toDraft(form);
    if (task) onSave(task.id, draftToPatch(draft));
    else onCreate(draft);
    onClose();
  };

  const quick = (status: Status): void => {
    if (!task) {
      set("status", status);
      return;
    }
    onStatus(task.id, status);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center lg:justify-end" role="presentation">
      <div
        aria-hidden="true"
        onClick={onClose}
        className="cf-animate-fade absolute inset-0"
        style={{ background: "var(--cf-overlay)" }}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="task-sheet-title"
        tabIndex={-1}
        className="relative flex max-h-[92dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-cf border border-cf-border lg:mb-3 lg:mr-3 lg:mt-3 lg:h-[calc(100%-1.5rem)] lg:max-h-none lg:max-w-[460px] lg:rounded-cf cf-animate-sheet lg:cf-animate-sheet-side"
        style={{ background: "var(--cf-surface)", boxShadow: "var(--cf-shadow-2)" }}
      >
        <div className="shrink-0 border-b border-cf-border-soft px-cf-4 pb-cf-3 pt-cf-2 lg:pt-cf-4">
          <div
            aria-hidden="true"
            className="mx-auto mb-cf-2 h-1 w-10 rounded-cf-pill lg:hidden"
            style={{ background: "var(--cf-border-strong)" }}
          />
          <div className="flex items-center justify-between gap-cf-2">
            <div className="min-w-0">
              <h2 id="task-sheet-title" className="text-base font-semibold text-cf-text">
                {task ? "Задача" : "Новая задача"}
              </h2>
              <p className="truncate text-xs text-cf-muted">
                {task ? `Обновлено ${formatTimestamp(task.updatedAt)}` : "Заполните детали задачи"}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Закрыть карточку задачи"
              className="cf-icon-btn"
            >
              <CloseIcon className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 space-y-cf-4 overflow-y-auto px-cf-4 py-cf-4">
          <div>
            <label className={cfLabel} htmlFor="task-title">
              Заголовок
            </label>
            <input
              id="task-title"
              data-autofocus
              className="cf-field"
              value={form.title}
              maxLength={300}
              placeholder="Что нужно сделать?"
              onChange={(event) => set("title", event.target.value)}
            />
          </div>

          <div>
            <span className={cfLabel}>Статус</span>
            <div className="grid grid-cols-2 gap-cf-2 sm:grid-cols-4">
              {STATUSES.map((status) => {
                const active = form.status === status;
                return (
                  <button
                    key={status}
                    type="button"
                    aria-pressed={active}
                    onClick={() => set("status", status)}
                    className={`rounded-cf-lg border border-cf-border px-cf-2 py-cf-2 text-xs font-semibold transition-colors ${
                      active ? "text-cf-primary" : "text-cf-muted hover:text-cf-text"
                    }`}
                    style={{
                      minHeight: 44,
                      background: active ? "var(--cf-primary-soft)" : "var(--cf-glass)"
                    }}
                  >
                    {STATUS_LABEL[status]}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <span className={cfLabel}>Приоритет</span>
            <div className="flex gap-cf-2">
              {PRIORITIES.map((priority) => {
                const active = form.priority === priority;
                return (
                  <button
                    key={priority}
                    type="button"
                    aria-pressed={active}
                    onClick={() => set("priority", priority)}
                    className={`flex-1 rounded-cf-lg border border-cf-border px-cf-2 py-cf-2 text-xs font-semibold transition-colors ${
                      active
                        ? priority === "high"
                          ? "text-cf-err"
                          : "text-cf-primary"
                        : "text-cf-muted hover:text-cf-text"
                    }`}
                    style={{
                      minHeight: 44,
                      background: active
                        ? priority === "high"
                          ? "var(--cf-err-bg)"
                          : "var(--cf-primary-soft)"
                        : "var(--cf-glass)"
                    }}
                  >
                    {PRIORITY_LABEL[priority]}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-cf-3 sm:grid-cols-2">
            <div>
              <label className={cfLabel} htmlFor="task-due">
                Срок
              </label>
              <input
                id="task-due"
                type="datetime-local"
                className="cf-field"
                value={form.due}
                onChange={(event) => set("due", event.target.value)}
              />
            </div>
            <div className="relative">
              <label className={cfLabel} htmlFor="task-order">
                Заказ
              </label>
              <input
                id="task-order"
                className="cf-field"
                value={form.orderRef ? orderCaption(form.orderRef) : orderQuery}
                placeholder="Номер или модель устройства"
                autoComplete="off"
                onFocus={() => setOrderFocused(true)}
                onBlur={() => window.setTimeout(() => setOrderFocused(false), 120)}
                onChange={(event) => {
                  const value = event.target.value;
                  setOrderQuery(value);
                  setForm((previous) => ({ ...previous, orderNum: value, orderRef: null }));
                }}
              />
              {form.orderRef && (
                <button
                  type="button"
                  className="mt-1 text-xs text-cf-muted underline"
                  onClick={clearOrder}
                >
                  Отвязать заказ
                </button>
              )}
              {orderFocused && !form.orderRef && orderQuery.trim().length >= 2 && (
                <div
                  className="absolute left-0 right-0 top-full z-10 mt-1 max-h-56 overflow-auto border border-cf-border bg-cf-surface py-1"
                  style={{ boxShadow: "var(--cf-shadow-2)" }}
                >
                  {orderLoading && <div className="px-3 py-2 text-xs text-cf-muted">Поиск…</div>}
                  {!orderLoading && orderOptions.length === 0 && (
                    <div className="px-3 py-2 text-xs text-cf-muted">Заказы не найдены</div>
                  )}
                  {orderOptions.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      className="block w-full px-3 py-2 text-left text-xs text-cf-text hover:bg-cf-soft"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => selectOrder(option)}
                    >
                      <span className="font-medium">{option.num}</span>
                      {option.model && <span className="ml-2 text-cf-muted">{option.model}</span>}
                      {option.status && (
                        <span className="ml-2 text-cf-muted">· {option.status}</span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div>
            <label className={cfLabel} htmlFor="task-assignee">
              Исполнитель
            </label>
            <select
              id="task-assignee"
              className="cf-field"
              value={form.assignee}
              onChange={(event) => set("assignee", event.target.value)}
            >
              <option value="">Без исполнителя</option>
              {assigneeOptions.map((option) => (
                <option key={option.name} value={option.name}>
                  {option.name}
                  {option.detail ? ` · ${option.detail}` : ""}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className={cfLabel} htmlFor="task-notes">
              Заметки
            </label>
            <textarea
              id="task-notes"
              className="cf-field min-h-[92px] resize-y"
              value={form.notes}
              maxLength={5000}
              placeholder="Детали и комментарии"
              onChange={(event) => set("notes", event.target.value)}
            />
          </div>

          <div>
            <span className={cfLabel}>Чек-лист</span>
            <div className="space-y-cf-2">
              {form.checklist.map((item) => (
                <div key={item.id} className="flex items-center gap-cf-2">
                  <label
                    className="flex shrink-0 cursor-pointer items-center justify-center rounded-cf-lg border border-cf-border"
                    style={{ width: 44, height: 44, background: "var(--cf-glass)" }}
                  >
                    <input
                      type="checkbox"
                      checked={item.done}
                      aria-label={`Отметить пункт: ${item.text || "без названия"}`}
                      onChange={(event) => updateItem(item.id, { done: event.target.checked })}
                      className="sr-only"
                    />
                    {item.done && <CheckIcon className="h-5 w-5 text-cf-primary" />}
                  </label>
                  <input
                    className="cf-field"
                    value={item.text}
                    maxLength={300}
                    placeholder="Пункт чек-листа"
                    aria-label="Текст пункта чек-листа"
                    onChange={(event) => updateItem(item.id, { text: event.target.value })}
                  />
                  <button
                    type="button"
                    onClick={() => removeItem(item.id)}
                    aria-label="Удалить пункт чек-листа"
                    className="cf-icon-btn shrink-0 hover:text-cf-err"
                  >
                    <CloseIcon className="h-4 w-4" />
                  </button>
                </div>
              ))}
              <button
                type="button"
                onClick={addItem}
                className="w-full rounded-cf-lg border border-dashed border-cf-border py-cf-3 text-xs font-semibold text-cf-muted transition-colors hover:border-cf-primary hover:text-cf-primary"
                style={{ minHeight: 44, background: "var(--cf-soft-2)" }}
              >
                + Добавить пункт
              </button>
            </div>
          </div>

          {task && (
            <div className="border-t border-cf-border-soft pt-cf-4">
              <span className={cfLabel}>Быстрые действия</span>
              <div className="grid grid-cols-3 gap-cf-2">
                {QUICK.map((status) => (
                  <button
                    key={status}
                    type="button"
                    onClick={() => quick(status)}
                    className="rounded-cf-lg border border-cf-border px-cf-2 py-cf-2 text-xs font-semibold transition-colors hover:bg-cf-soft"
                    style={{ minHeight: 44, background: "var(--cf-glass)" }}
                  >
                    {STATUS_LABEL[status]}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <div
          className="shrink-0 border-t border-cf-border-soft px-cf-4 pt-cf-3"
          style={{
            background: "var(--cf-glass-strong)",
            paddingBottom: "max(0.75rem, env(safe-area-inset-bottom, 0px))"
          }}
        >
          {!form.title.trim() && (
            <p role="alert" className="mb-cf-2 text-xs text-cf-err">
              Введите заголовок задачи
            </p>
          )}
          <div className="flex flex-wrap items-center gap-cf-2">
            {task && (
              <button
                type="button"
                onClick={tap}
                aria-label={armed ? "Подтвердить удаление задачи" : "Удалить задачу"}
                className={`cf-btn ${armed ? "cf-btn--danger" : "cf-btn--ghost"}`}
              >
                {armed ? "Нажмите ещё раз" : "Удалить"}
              </button>
            )}
            <span role="status" aria-live="polite" className="text-xs text-cf-warn">
              {armed ? "Повторное нажатие удалит задачу" : ""}
            </span>
            <button type="button" onClick={onClose} className="cf-btn cf-btn--ghost ml-auto">
              Отмена
            </button>
            <button
              type="button"
              onClick={save}
              disabled={!form.title.trim()}
              className="cf-btn cf-btn--primary"
            >
              {task ? "Сохранить" : "Создать"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
