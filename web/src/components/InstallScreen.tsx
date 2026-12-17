import { useEffect, useMemo, useState } from "react";

type Platform = "ios" | "android" | "desktop";

interface Props {
  onContinue: () => void;
}

interface BeforeInstallPromptEvent extends Event {
  readonly platforms?: string[];
  readonly userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform?: string }>;
  prompt(): Promise<void>;
}

interface PromptWindow extends Window {
  __cfmodInstallPrompt?: BeforeInstallPromptEvent | null;
  __cfmodInstallPromptBound?: boolean;
}

const INSTALL_PROMPT_READY = "cfmod:beforeinstallprompt";

const INSTALL_STYLES = `
.cf-install-card {
  background: var(--cf-card);
  border: 1px solid var(--cf-border);
  border-radius: 8px;
}

.cf-install-step {
  background: var(--cf-soft-2);
  border: 1px solid var(--cf-border-soft);
  border-radius: 6px;
}

.cf-install-badge {
  background: var(--cf-soft);
  color: var(--cf-muted);
}

.cf-install-install-btn {
  background: var(--cf-card);
  border: 1px solid var(--cf-primary);
  color: var(--cf-primary);
}
`;

function bindInstallPromptCapture() {
  if (typeof window === "undefined") return;
  const w = window as PromptWindow;
  if (w.__cfmodInstallPromptBound) return;
  w.__cfmodInstallPromptBound = true;

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    w.__cfmodInstallPrompt = event as BeforeInstallPromptEvent;
    window.dispatchEvent(new Event(INSTALL_PROMPT_READY));
  });

  window.addEventListener("appinstalled", () => {
    w.__cfmodInstallPrompt = null;
    window.dispatchEvent(new Event(INSTALL_PROMPT_READY));
  });
}

bindInstallPromptCapture();

function detectPlatform(): Platform {
  if (typeof navigator === "undefined") return "desktop";

  const nav = navigator as Navigator & {
    userAgentData?: { platform?: string; mobile?: boolean };
  };
  const ua = nav.userAgent || "";
  const platformHint = nav.userAgentData?.platform || "";

  const isIOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (ua.includes("Macintosh") && nav.maxTouchPoints > 1) ||
    /iPad|iPhone|iPod|iOS/i.test(platformHint);
  if (isIOS) return "ios";

  const isAndroid = /Android/i.test(ua) || /Android/i.test(platformHint);
  if (isAndroid) return "android";

  return "desktop";
}

interface Step {
  title: string;
  text: string;
}

function stepsFor(platform: Platform): Step[] {
  if (platform === "ios") {
    return [
      {
        title: "Откройте страницу в Safari",
        text: "Если вы сейчас в другом браузере, скопируйте адрес и откройте его в Safari."
      },
      {
        title: "Нажмите «Поделиться»",
        text: "Кнопка с квадратом и стрелкой вверх находится в нижней части экрана."
      },
      {
        title: "Выберите «На главный экран»",
        text: "Подтвердите добавление — иконка CFMod появится на главном экране."
      }
    ];
  }

  if (platform === "android") {
    return [
      {
        title: "Откройте меню браузера",
        text: "В Chrome это три точки в правом верхнем углу экрана."
      },
      {
        title: "Выберите «Установить приложение»",
        text: "На некоторых устройствах пункт называется «Добавить на главный экран»."
      },
      {
        title: "Подтвердите установку",
        text: "Иконка CFMod появится на главном экране вместе с обычными приложениями."
      }
    ];
  }

  return [
    {
      title: "Найдите иконку установки",
      text: "Она находится в правой части адресной строки браузера рядом с адресом страницы."
    },
    {
      title: "Нажмите «Установить»",
      text: "Если иконки нет, откройте меню браузера и выберите «Установить страницу как приложение»."
    },
    {
      title: "Готово",
      text: "CFMod откроется в отдельном окне и будет доступен из меню приложений."
    }
  ];
}

function platformLabel(platform: Platform): string {
  if (platform === "ios") return "iPhone / iPad";
  if (platform === "android") return "Android";
  return "Компьютер";
}

function InstallIllustration() {
  return (
    <svg
      viewBox="0 0 320 240"
      className="mx-auto w-full max-w-[320px]"
      role="img"
      aria-label="Иллюстрация: CFMod устанавливается на телефон"
    >
      <rect
        x="104"
        y="14"
        width="112"
        height="212"
        rx="8"
        fill="var(--cf-card)"
        stroke="var(--cf-border)"
        strokeWidth="1"
      />
      <rect x="112" y="26" width="96" height="188" rx="6" fill="var(--cf-soft-2)" />
      <rect x="140" y="20" width="40" height="6" rx="3" fill="var(--cf-border)" />

      <rect x="136" y="88" width="48" height="48" rx="8" fill="var(--cf-primary)" />
      <path
        d="M151 112 L159 120 L173 105"
        fill="none"
        stroke="var(--cf-on-primary)"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      <circle
        cx="188"
        cy="134"
        r="16"
        fill="var(--cf-ok-bg)"
        stroke="var(--cf-ok-border)"
        strokeWidth="1"
      />
      <path
        d="M181 134 L186 139 L195 129"
        fill="none"
        stroke="var(--cf-ok)"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      <rect x="130" y="158" width="60" height="5" rx="2" fill="var(--cf-border)" />
      <rect x="142" y="172" width="36" height="5" rx="2" fill="var(--cf-border-soft)" />
      <rect x="144" y="218" width="32" height="4" rx="2" fill="var(--cf-border)" />
    </svg>
  );
}

export function InstallScreen({ onContinue }: Props) {
  const platform = useMemo(detectPlatform, []);
  const [promptEvent, setPromptEvent] = useState<BeforeInstallPromptEvent | null>(
    () => (window as PromptWindow).__cfmodInstallPrompt ?? null
  );
  const [installing, setInstalling] = useState(false);
  const [installed, setInstalled] = useState(false);
  const [promptError, setPromptError] = useState<string | null>(null);
  const steps = useMemo(() => stepsFor(platform), [platform]);

  useEffect(() => {
    bindInstallPromptCapture();
    const syncPrompt = () => {
      setPromptEvent((window as PromptWindow).__cfmodInstallPrompt ?? null);
    };
    const onPrompt = (event: Event) => {
      event.preventDefault();
      const installEvent = event as BeforeInstallPromptEvent;
      (window as PromptWindow).__cfmodInstallPrompt = installEvent;
      setPromptEvent(installEvent);
    };

    window.addEventListener(INSTALL_PROMPT_READY, syncPrompt);
    window.addEventListener("beforeinstallprompt", onPrompt);
    return () => {
      window.removeEventListener(INSTALL_PROMPT_READY, syncPrompt);
      window.removeEventListener("beforeinstallprompt", onPrompt);
    };
  }, []);

  const handleInstall = async () => {
    const event = promptEvent ?? (window as PromptWindow).__cfmodInstallPrompt ?? null;
    if (!event || installing) return;

    setInstalling(true);
    setPromptError(null);
    try {
      await event.prompt();
      const choice = await event.userChoice;
      if (choice.outcome === "accepted") setInstalled(true);
    } catch {
      setPromptError(
        "Браузер не смог запустить установку. Воспользуйтесь инструкцией ниже."
      );
    } finally {
      (window as PromptWindow).__cfmodInstallPrompt = null;
      setPromptEvent(null);
      setInstalling(false);
    }
  };

  const hint =
    platform === "ios"
      ? "На iOS установка доступна через меню «Поделиться»."
      : "Если браузер поддерживает установку, кнопка появится автоматически.";

  return (
    <>
      <style>{INSTALL_STYLES}</style>
      <main className="cf-install flex min-h-dvh items-start justify-center bg-cf-bg px-cf-4 py-cf-6 text-cf-text sm:items-center sm:px-cf-6 sm:py-cf-8">
        <div className="w-full max-w-xl space-y-cf-4">
          <section className="cf-install-card overflow-hidden p-cf-4 sm:p-cf-5">
            <div className="flex flex-col items-center gap-cf-2 text-center">
              <span className="cf-install-badge inline-flex items-center rounded-cf px-cf-2 py-0.5 text-[11px] font-medium">
                {platformLabel(platform)}
              </span>
              <h1 className="text-[16px] font-medium leading-tight text-cf-text">
                Установить CFMod на телефон
              </h1>
              <p className="max-w-md text-[12px] leading-relaxed text-cf-muted">
                Планер будет открываться как приложение: в отдельном окне, с иконкой
                на главном экране и без адресной строки.
              </p>
            </div>

            <div className="mt-cf-4 rounded-cf border border-cf-border-soft bg-cf-soft-2 p-cf-3">
              <InstallIllustration />
            </div>

            {installed && (
              <p
                role="status"
                className="mt-cf-4 flex items-center justify-center gap-cf-2 text-[13px] font-medium text-cf-ok"
              >
                <svg viewBox="0 0 20 20" className="h-5 w-5" aria-hidden="true">
                  <circle cx="10" cy="10" r="9" fill="var(--cf-ok-bg)" stroke="var(--cf-ok-border)" strokeWidth="1" />
                  <path
                    d="M6 10.2 L8.7 13 L14 7.5"
                    fill="none"
                    stroke="var(--cf-ok)"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                Установка запущена — CFMod появится на главном экране.
              </p>
            )}
          </section>

          <section className="cf-install-card p-cf-4 sm:p-cf-5">
            <h2 className="mb-cf-3 text-[13px] font-medium text-cf-text">
              Как установить
            </h2>
            <ol className="space-y-cf-2">
              {steps.map((step, index) => (
                <li key={step.title} className="cf-install-step flex gap-cf-3 p-cf-3">
                  <span
                    aria-hidden="true"
                    className="cf-install-badge flex h-6 w-6 shrink-0 items-center justify-center rounded-cf text-[11px] font-medium"
                  >
                    {index + 1}
                  </span>
                  <div className="min-w-0">
                    <p className="text-[13px] font-medium text-cf-text">{step.title}</p>
                    <p className="mt-0.5 text-[12px] leading-relaxed text-cf-muted">
                      {step.text}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </section>

          <section className="cf-install-card p-cf-4">
            <div className="flex flex-col gap-cf-2 sm:flex-row">
              {promptEvent && !installed && (
                <button
                  type="button"
                  onClick={handleInstall}
                  disabled={installing}
                  className="cf-install-install-btn min-h-[38px] flex-1 rounded-cf px-cf-3 py-cf-2 text-[13px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {installing ? "Устанавливаем…" : "Установить"}
                </button>
              )}
              <button
                type="button"
                onClick={onContinue}
                className="cf-btn cf-btn--primary flex-1 px-cf-3"
                data-autofocus
              >
                Открыть планер
              </button>
            </div>
            {!promptEvent && !installed && (
              <p className="mt-cf-3 text-center text-[11px] leading-relaxed text-cf-muted">
                {hint}
              </p>
            )}
            {promptError && (
              <p role="alert" className="mt-cf-3 text-center text-xs text-cf-err">
                {promptError}
              </p>
            )}
          </section>
        </div>
      </main>
    </>
  );
}
