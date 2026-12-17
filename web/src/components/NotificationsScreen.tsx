import { useEffect, useState } from "react";
import { api, errorText } from "../api";
import type { AccountUser } from "../types";
import { BellIcon, CheckIcon } from "./Icons";

const CLIENT_KEY = "cfmod.client.push.clientId.v1";

interface Props {
  user?: AccountUser;
}

type Tone = "neutral" | "ok" | "warn" | "err";

function localClientId(): string {
  try {
    const stored = localStorage.getItem(CLIENT_KEY);
    if (stored) return stored;
    const value =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `browser-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    localStorage.setItem(CLIENT_KEY, value);
    return value;
  } catch {
    return `browser-${Date.now()}`;
  }
}

/** VAPID-ключ сервера приходит base64url, PushManager ждёт Uint8Array. */
function applicationKey(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** Экран уведомлений: системные web push и события по задачам. */
export function NotificationsScreen({ user }: Props) {
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">("unsupported");
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [tone, setTone] = useState<Tone>("neutral");

  useEffect(() => {
    let active = true;
    if (!("Notification" in window) || !("serviceWorker" in navigator) || !("PushManager" in window)) {
      return;
    }
    setPermission(Notification.permission);
    void (async () => {
      try {
        const registration = await navigator.serviceWorker.getRegistration();
        const subscription = await registration?.pushManager.getSubscription();
        if (active) setEnabled(Boolean(subscription));
      } catch {
        // Подписка проверяется повторно при нажатии кнопки.
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const report = (text: string, next: Tone): void => {
    setMessage(text);
    setTone(next);
  };

  const enable = async (): Promise<void> => {
    if (
      !("Notification" in window) ||
      !("serviceWorker" in navigator) ||
      !("PushManager" in window)
    ) {
      report("Этот браузер не поддерживает web push.", "err");
      return;
    }
    setBusy(true);
    try {
      const requested =
        Notification.permission === "default"
          ? await Notification.requestPermission()
          : Notification.permission;
      setPermission(requested);
      if (requested !== "granted") {
        report("Разрешите уведомления в настройках браузера.", "warn");
        return;
      }

      const { publicKey } = await api.webPush.vapid();
      const registration =
        (await navigator.serviceWorker.getRegistration()) ??
        (await navigator.serviceWorker.register("/sw.js"));
      await registration.update();
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: applicationKey(publicKey)
      });
      const json = subscription.toJSON();
      if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
        throw new Error("Браузер вернул неполную подписку");
      }
      await api.webPush.subscribe(
        {
          endpoint: json.endpoint,
          keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
          expirationTime: json.expirationTime ?? null
        },
        localClientId()
      );
      setEnabled(true);
      report("Push включён. Проверьте его кнопкой «Отправить тест».", "ok");
    } catch (reason) {
      report(errorText(reason), "err");
    } finally {
      setBusy(false);
    }
  };

  const disable = async (): Promise<void> => {
    setBusy(true);
    try {
      const registration = await navigator.serviceWorker.getRegistration();
      const subscription = await registration?.pushManager.getSubscription();
      if (subscription) {
        await api.webPush.unsubscribe(subscription.endpoint).catch(() => undefined);
        await subscription.unsubscribe();
      }
      setEnabled(false);
      report("Push выключен на этом устройстве.", "neutral");
    } catch (reason) {
      report(errorText(reason), "err");
    } finally {
      setBusy(false);
    }
  };

  const sendTest = async (): Promise<void> => {
    setBusy(true);
    try {
      const result = await api.webPush.test();
      report(
        result.sent > 0
          ? `Тестовое уведомление отправлено (${result.sent}).`
          : "Подписка не найдена. Включите push заново.",
        result.sent > 0 ? "ok" : "warn"
      );
    } catch (reason) {
      report(errorText(reason), "err");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-3xl space-y-cf-4 p-cf-4 pb-cf-6">
      <section className="cf-card-app p-cf-4">
        <div className="flex items-start gap-cf-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-cf border border-cf-border bg-cf-soft text-cf-muted">
            <BellIcon className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-[15px] font-medium text-cf-text">Push-уведомления</h2>
            <p className="mt-cf-1 text-[12px] leading-relaxed text-cf-muted">
              Уведомление придёт, когда задачу назначат на ваше имя
              {user?.name ? ` (${user.name})` : ""}. Работает в открытом браузере и в фоне.
            </p>
          </div>
          <span
            className={`cf-badge shrink-0 ${
              enabled ? "cf-badge--info" : permission === "denied" ? "cf-badge--warn" : "cf-badge--neutral"
            }`}
          >
            {enabled ? "Включено" : permission === "denied" ? "Заблокировано" : "Выключено"}
          </span>
        </div>

        <div className="mt-cf-4 flex flex-wrap items-center gap-cf-2">
          {enabled ? (
            <button type="button" className="cf-btn cf-btn--ghost" disabled={busy} onClick={() => void disable()}>
              Выключить
            </button>
          ) : (
            <button type="button" className="cf-btn cf-btn--primary" disabled={busy} onClick={() => void enable()}>
              Включить push
            </button>
          )}
          <button type="button" className="cf-btn cf-btn--ghost" disabled={busy || !enabled} onClick={() => void sendTest()}>
            Отправить тест
          </button>
        </div>

        {message && (
          <p
            role="status"
            className={`mt-cf-3 flex items-start gap-cf-2 rounded-cf-lg px-cf-3 py-cf-2 text-[12px] leading-relaxed ${
              tone === "err"
                ? "bg-cf-err-bg text-cf-err"
                : tone === "warn"
                  ? "bg-cf-warn-bg text-cf-warn"
                  : tone === "ok"
                    ? "bg-cf-soft text-cf-ok"
                    : "bg-cf-soft text-cf-muted"
            }`}
          >
            {tone === "ok" && <CheckIcon className="mt-cf-0.5 h-4 w-4 shrink-0" />}
            <span className="min-w-0 flex-1">{message}</span>
          </p>
        )}

        <p className="mt-cf-3 border-t border-cf-border-soft pt-cf-3 text-[11px] leading-relaxed text-cf-muted">
          Разрешение браузера хранится для этого сайта. Если уведомления не приходят, проверьте, что сайт
          открыт по HTTPS (или localhost) и что уведомления не отключены в настройках браузера.
        </p>
      </section>

      <div className="cf-card-app p-cf-6 text-center">
        <h3 className="text-[13px] font-medium text-cf-text">История событий</h3>
        <p className="mt-cf-1 text-[12px] leading-relaxed text-cf-muted">
          События приходят системными уведомлениями и остаются в центре уведомлений браузера.
        </p>
      </div>
    </div>
  );
}
