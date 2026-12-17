import type { Status, Task } from "../types";
import { STATUS_LABEL, STATUS_ORDER } from "../utils";
import { CheckIcon } from "./Icons";
import { Skeleton } from "./Skeleton";
import { TaskCard } from "./TaskCard";

interface Props {
  tasks: Task[];
  loading: boolean;
  emptyText: string;
  onOpen: (id: string) => void;
  onStatus: (id: string, status: Status) => void;
  view: "lanes" | "feed";
}

export function TaskBoard({ tasks, loading, emptyText, onOpen, onStatus, view }: Props) {
  if (loading && tasks.length === 0) {
    return (
      <div className="p-cf-4">
        <Skeleton count={3} />
      </div>
    );
  }

  if (tasks.length === 0) {
    return (
      <div className="cf-empty py-16" role="status">
        <span className="flex h-10 w-10 items-center justify-center rounded-cf-lg border border-cf-border bg-cf-card text-cf-muted">
          <CheckIcon className="h-5 w-5" />
        </span>
        <p className="max-w-xs text-[13px] leading-relaxed">{emptyText}</p>
      </div>
    );
  }

  if (view === "feed") {
    return (
      <div className="space-y-cf-3 p-cf-4">
        {tasks.map((task) => (
          <TaskCard
            key={task.id}
            task={task}
            onOpen={() => onOpen(task.id)}
            onStatus={(next) => onStatus(task.id, next)}
          />
        ))}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 items-start gap-cf-4 p-cf-4 sm:grid-cols-2 xl:grid-cols-4">
      {STATUS_ORDER.map((status) => {
        const group = tasks.filter((task) => task.status === status);
        return (
          <section
            key={status}
            aria-label={STATUS_LABEL[status]}
            className={`min-w-0 ${group.length === 0 ? "hidden md:block" : ""}`}
          >
            <div className="mb-cf-2 flex items-center justify-between gap-cf-2 px-cf-1">
              <h2 className="text-[11px] font-medium uppercase tracking-[0.06em] text-cf-muted">
                {STATUS_LABEL[status]}
              </h2>
              <span className="cf-badge cf-badge--neutral">{group.length}</span>
            </div>
            <div className="space-y-cf-2">
              {group.length === 0 ? (
                <p className="rounded-cf-lg border border-cf-border bg-cf-soft-2 px-cf-3 py-cf-5 text-center text-xs text-cf-muted">
                  Пусто
                </p>
              ) : (
                group.map((task) => (
                  <TaskCard
                    key={task.id}
                    task={task}
                    onOpen={() => onOpen(task.id)}
                    onStatus={(next) => onStatus(task.id, next)}
                  />
                ))
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}
