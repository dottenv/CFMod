import type { Status, Task } from "../types";
import { formatDue, getBadges, isOverdue, PRIORITY_LABEL, STATUS_LABEL } from "../utils";
import { CalendarIcon, CheckIcon } from "./Icons";

const PRIORITY_DOT: Record<Task["priority"], string> = {
  low: "bg-cf-muted",
  normal: "bg-cf-primary",
  high: "bg-cf-err"
};

const QUICK: Array<{ status: Status; label: string; tone: string }> = [
  { status: "in_progress", label: "В работу", tone: "text-cf-text" },
  { status: "done", label: "Готово", tone: "text-cf-ok" },
  { status: "cancelled", label: "Отменить", tone: "text-cf-muted" }
];

const BADGE_CLASS = {
  info: "cf-badge--info",
  warn: "cf-badge--warn",
  err: "cf-badge--err"
} as const;

interface Props {
  task: Task;
  onOpen: () => void;
  onStatus: (status: Status) => void;
}

export function TaskCard({ task, onOpen, onStatus }: Props) {
  const doneCount = task.checklist.filter((item) => item.done).length;
  const overdue = isOverdue(task.dueAt) && task.status !== "done" && task.status !== "cancelled";
  const badges = getBadges(task);
  const quick = QUICK.filter((item) => item.status !== task.status);

  return (
    <article className="cf-card-app group relative overflow-hidden">
      <button
        type="button"
        onClick={onOpen}
        aria-label={`Открыть задачу: ${task.title}`}
        className="w-full p-cf-3 text-left"
      >
        <div className="flex items-start gap-cf-2">
          <span
            aria-hidden="true"
            title={`Приоритет: ${PRIORITY_LABEL[task.priority]}`}
            className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${PRIORITY_DOT[task.priority]}`}
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-cf-2">
              <h3 className="text-[14px] font-medium leading-snug text-cf-text">{task.title}</h3>
              <span className="cf-badge cf-badge--neutral shrink-0">{STATUS_LABEL[task.status]}</span>
            </div>

            {badges.length > 0 && (
              <div className="mt-cf-2 flex flex-wrap gap-cf-1" aria-label="Признаки задачи">
                {badges.map((badge) => (
                  <span key={badge.label} className={`cf-badge ${BADGE_CLASS[badge.tone]}`}>
                    {badge.label}
                  </span>
                ))}
              </div>
            )}

            {task.notes && (
              <p className="mt-cf-2 line-clamp-2 text-[12px] leading-snug text-cf-muted">{task.notes}</p>
            )}

            <div className="mt-cf-2 flex flex-wrap items-center gap-x-cf-3 gap-y-cf-1 text-[11px] text-cf-muted">
              {task.dueAt && (
                <span
                  className={`inline-flex items-center gap-cf-1 ${overdue ? "text-cf-err" : ""}`}
                >
                  <CalendarIcon className="h-3.5 w-3.5" />
                  {formatDue(task.dueAt)}
                </span>
              )}
              {task.checklist.length > 0 && (
                <span className="inline-flex items-center gap-cf-1">
                  <CheckIcon className="h-3.5 w-3.5" />
                  {doneCount}/{task.checklist.length}
                </span>
              )}
              {task.assignee && <span className="truncate">Исп.: {task.assignee}</span>}
            </div>
          </div>
        </div>
      </button>

      {task.status !== "done" && task.status !== "cancelled" && quick.length > 0 && (
        <div className="flex flex-wrap gap-cf-1 border-t border-cf-border-soft px-cf-3 py-cf-2">
          {quick.map((item) => (
            <button
              key={item.status}
              type="button"
              onClick={() => onStatus(item.status)}
              aria-label={`${item.label}: ${task.title}`}
              className={`inline-flex items-center rounded-cf border border-cf-border bg-cf-card px-cf-2 text-[12px] transition-colors hover:bg-cf-soft ${item.tone}`}
              style={{ minHeight: 32 }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </article>
  );
}
