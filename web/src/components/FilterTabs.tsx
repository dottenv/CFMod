import type { Filter } from "../types";

const ITEMS: Array<{ id: Filter; label: string }> = [
  { id: "all", label: "Все" },
  { id: "orders", label: "По заказам" },
  { id: "system", label: "Системные" }
];

interface Props {
  value: Filter;
  counts?: Record<Filter, number>;
  onChange: (filter: Filter) => void;
}

export function FilterTabs({ value, counts, onChange }: Props) {
  return (
    <div
      role="tablist"
      aria-label="Фильтр задач"
      className="mt-cf-3 flex gap-cf-1 overflow-x-auto rounded-cf border border-cf-border bg-cf-soft-2 p-0.5"
    >
      {ITEMS.map((item) => {
        const active = value === item.id;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(item.id)}
            className={`flex flex-1 items-center justify-center gap-cf-1 whitespace-nowrap rounded-cf-sm border px-cf-2 text-[12px] transition-colors ${
              active
                ? "border-cf-border bg-cf-card text-cf-text"
                : "border-transparent text-cf-muted hover:text-cf-text"
            }`}
            style={{ minHeight: 30 }}
          >
            {item.label}
            {counts && (
              <span className="rounded-cf-sm bg-cf-soft px-1 text-[10px] text-cf-muted">
                {counts[item.id]}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
