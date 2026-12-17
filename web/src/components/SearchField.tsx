import { CloseIcon, SearchIcon } from "./Icons";

interface Props {
  value: string;
  onChange: (value: string) => void;
}

export function SearchField({ value, onChange }: Props) {
  return (
    <div className="relative mt-cf-3">
      <SearchIcon className="pointer-events-none absolute left-cf-3 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-cf-muted" />
      <input
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Поиск по задачам"
        aria-label="Поиск по задачам"
        className="cf-field pl-10 pr-11 text-sm"
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange("")}
          aria-label="Очистить поиск"
          className="absolute right-cf-1 top-1/2 flex -translate-y-1/2 items-center justify-center rounded-cf text-cf-muted hover:bg-cf-soft hover:text-cf-text"
          style={{ width: 32, height: 32 }}
        >
          <CloseIcon className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}
