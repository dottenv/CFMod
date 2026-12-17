interface SkeletonProps {
  /** Сколько блоков-скелетонов показывать. */
  count?: number;
  /** Дополнительные классы для контейнера. */
  className?: string;
  /** Размер одного блока; по умолчанию карточка задачи. */
  itemClassName?: string;
  /** Подпись для скринридера. */
  label?: string;
}

/**
 * Универсальный скелетон для состояний загрузки данных.
 * Блоки используют токен `cf-skeleton` (плавная pulse-анимация из index.css).
 */
export function Skeleton({
  count = 1,
  className = "",
  itemClassName = "h-20 w-full",
  label = "Загрузка данных"
}: SkeletonProps) {
  return (
    <div role="status" aria-live="polite" aria-label={label} className={`space-y-cf-2 ${className}`}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} aria-hidden="true" className={`cf-skeleton ${itemClassName}`} />
      ))}
    </div>
  );
}
