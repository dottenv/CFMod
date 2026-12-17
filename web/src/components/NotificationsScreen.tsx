import { BellIcon } from "./Icons";

/** Экран уведомлений: пока пустое состояние, события появятся позже. */
export function NotificationsScreen() {
  return (
    <div className="mx-auto w-full max-w-3xl p-cf-4 pb-cf-6">
      <div className="cf-card-app p-cf-6 text-center">
        <span className="mx-auto flex h-10 w-10 items-center justify-center rounded-cf border border-cf-border bg-cf-soft text-cf-muted">
          <BellIcon className="h-5 w-5" />
        </span>
        <h2 className="mt-cf-3 text-[15px] font-medium text-cf-text">Пока нет уведомлений</h2>
        <p className="mt-cf-1 text-[12px] leading-relaxed text-cf-muted">
          Здесь появятся события по задачам, синхронизации и срокам.
        </p>
      </div>
    </div>
  );
}
