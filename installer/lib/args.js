import path from "node:path";
import { fileURLToPath } from "node:url";
import { ENDPOINTS, MIN_NODE_MAJOR, TOKEN_ENV, CRX_FILE } from "./constants.js";
import { detectPlatform } from "./tools.js";
import { safeLogUrl, healthUrl, webHealthUrl } from "./health.js";

const FLAG_MAP = Object.freeze({
  "--help": "help",
  "-h": "help",
  "--dry-run": "dryRun",
  "--yes": "yes",
  "-y": "yes",
  "--update": "update",
  "--force": "force",
  "--skip-cloudpub": "skipCloudpub",
  "--skip-build": "skipBuild",
  "--skip-health": "skipHealth",
  "--no-autostart": "noAutostart"
});

const VALUE_MAP = Object.freeze({
  "--root": "root",
  "--extension-dir": "extensionDir",
  "--acl-email": "aclEmail",
  "--token-env": "tokenEnv"
});

/** Разбор аргументов без побочных эффектов. */
export function parseArgs(argv = [], { installerDir } = {}) {
  const libDir = installerDir ?? path.dirname(fileURLToPath(import.meta.url));
  const defaultRoot = path.resolve(libDir, "..", "..");
  const options = {
    help: false,
    dryRun: false,
    yes: false,
    update: false,
    force: false,
    root: defaultRoot,
    extensionDir: "",
    aclEmail: "",
    tokenEnv: TOKEN_ENV,
    skipCloudpub: false,
    skipBuild: false,
    skipHealth: false,
    autostart: true,
    noStart: false
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i]);
    if (arg === "--") continue;
    const eq = arg.indexOf("=");
    const flag = eq >= 0 ? arg.slice(0, eq) : arg;
    const inline = eq >= 0 ? arg.slice(eq + 1) : undefined;

    if (flag === "--no-start") {
      // Не перезапускать сервер и туннели после установки (диагностика).
      options.noStart = true;
    } else if (Object.prototype.hasOwnProperty.call(FLAG_MAP, flag)) {
      options[FLAG_MAP[flag]] = true;
    } else if (Object.prototype.hasOwnProperty.call(VALUE_MAP, flag)) {
      const value = inline ?? argv[++i];
      if (value === undefined || String(value) === "") throw new Error(`Флаг ${flag} требует значение`);
      options[VALUE_MAP[flag]] = String(value);
    } else if (arg.startsWith("-")) {
      throw new Error(`Неизвестный флаг: ${arg}`);
    } else {
      throw new Error(`Неожиданный аргумент: ${arg}`);
    }
  }

  options.root = path.resolve(options.root);
  if (options.extensionDir) options.extensionDir = path.resolve(options.extensionDir);
  if (options.aclEmail) options.aclEmail = String(options.aclEmail).trim();
  if (options.noAutostart) options.autostart = false;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(options.tokenEnv)) {
    throw new Error("Некорректное имя переменной окружения для токена");
  }
  return options;
}

export function portOf(endpoint) {
  const url = new URL(endpoint);
  return url.port || (url.protocol === "https:" ? "443" : "80");
}

/** План не использует сеть, ввод и запись. */
export function buildPlan(options = {}, { target = detectPlatform() } = {}) {
  const apiPort = portOf(ENDPOINTS.localApi);
  const webPort = portOf(ENDPOINTS.localWeb);
  const autostart = options.autostart !== false;
  return [
    `1. Платформа: ${target.key}${target.supported ? "" : " (НЕПОДДЕРЖИВАЕМАЯ)"}; Node.js не ниже ${MIN_NODE_MAJOR}`,
    `2. Проверка уже запущенных сервисов: API ${safeLogUrl(healthUrl(ENDPOINTS.localApi))} и веб ${safeLogUrl(webHealthUrl(ENDPOINTS.localWeb))}`,
    `3. Наличие ${CRX_FILE} в корне проекта`,
    options.update
      ? "4. Обновление: путь расширения из конфига, распаковка поверх с сохранением shared/local-web-url.json"
      : "4. Запрос папки распаковки расширения, полная очистка папки и распаковка CRX",
    options.skipCloudpub
      ? "5. CloudPub CLI: пропущено по флагу --skip-cloudpub"
      : "5. CloudPub CLI: версия из документации, скачивание только при необходимости",
    options.skipBuild
      ? "6. Сборка веб-клиента: пропущена по флагу --skip-build"
      : `6. Установка зависимостей и сборка веб-клиента (${path.join(options.root ?? ".", "web")})`,
    options.skipCloudpub
      ? `7. Туннели CloudPub: пропущено; локальные порты ${apiPort}/${webPort}`
      : `7. Туннели CloudPub: clo ls, затем clo register http ${apiPort} и ${webPort}; рабочие туннели переиспользуются`,
    "8. Сохранение installer.local.json и запись apiPublicUrl/webClientPublicUrl в shared/local-web-url.json",
    autostart
      ? "9. Автозапуск с системой: сервер и туннели CloudPub (Startup / systemd / launchd)"
      : "9. Автозапуск: отключён по флагу --no-autostart",
    options.noStart
      ? "10. Перезапуск сервера и туннелей: отключён по флагу --no-start"
      : "10. Перезапуск сервера и туннелей, затем проверка готовности",
    "11. Итоговый вывод локальных и публичных адресов без секретов",
    "",
    "Установщик останавливает только процессы CFMod на 8100/8080",
    "(и clo run этого проекта), чужие сервисы не затрагиваются."
  ];
}

export function printHelp(log = (line) => process.stdout.write(`${line}\n`)) {
  [
    "CFMod — интерактивный установщик локального сервера и расширения",
    "",
    "Использование:",
    "  install.ps1 [флаги]        Windows (PowerShell 5.1+)",
    "  ./install.sh [флаги]       Linux / macOS",
    "  node installer/index.js [флаги]",
    "",
    "Флаги:",
    "  --help, -h              Показать эту справку",
    "  --dry-run               Только план: без сети, записи и запросов",
    "  --yes, -y               Не задавать вопросов (значения по умолчанию)",
    "  --update                Обновление: сохранить путь расширения и адреса туннелей",
    "  --force                 Повторить шаги, уже отмеченные как выполненные",
    "  --root <путь>           Корень проекта (по умолчанию — каталог с installer/)",
    "  --extension-dir <путь>  Куда распаковать расширение",
    "  --acl-email <email>     Сохранить email в конфиге (CloudPub ACL отключён)",
    "  --token-env <имя>       Имя переменной с CloudPub token (по умолчанию CFMOD_CLOUDPUB_TOKEN)",
    "  --skip-cloudpub         Не настраивать туннели CloudPub",
    "  --skip-build            Не собирать веб-клиент",
    "  --skip-health           Не проверять локальные сервисы (для диагностики)",
    "  --no-autostart          Не создавать автозапуск",
    "  --no-start              Не перезапускать сервер и туннели после установки",
    "",
    `Локальный API: ${ENDPOINTS.localApi}`,
    `Веб-клиент:    ${ENDPOINTS.localWeb}`,
    "",
    "Установщик обновляет файлы, перезапускает сервер и туннели CFMod",
    "и настраивает автозапуск с системой. Чужие процессы не затрагиваются.",
    "",
    `CloudPub token задаётся переменной ${TOKEN_ENV} или вводится скрыто.`,
    "Если ключ пуст или отклонён сервером, установщик попросит новый.",
    "Секреты не сохраняются в installer.local.json."
  ].forEach(log);
}
