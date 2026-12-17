import path from "node:path";
import {
  ENDPOINTS,
  CONFIG_FILE,
  CACHE_DIR,
  CRX_FILE,
  PRODUCT_NAME
} from "./constants.js";
import { createIo, createRunner, createTransport, isFile } from "./io.js";
import { readConfig, writeConfig, assertSafePublicUrl } from "./config.js";
import { createStepRunner, prepareTool } from "./steps.js";
import { detectPlatform, checkRuntimeNode, buildWebClient, ensureClo } from "./tools.js";
import { resolveNodeLts } from "./network.js";
import { unpackCrx } from "./archive.js";
import { assertExtensionManifest, writeExtensionUrls } from "./extension.js";
import { createPrompter, requestExtensionDir, resolveAclEmail } from "./prompt.js";
import { cloudpubConfigPath, createCloudPub, publicUrlFromStep } from "./cloudpub.js";
import { probeLocal, describeProbe, safeLogUrl, healthUrl, webHealthUrl } from "./health.js";
import { installAutostart } from "./autostart.js";
import {
  startLocalServices,
  startServerDirect,
  stopLocalServices,
  waitForLocalServices
} from "./services.js";
import { createUi } from "./ui.js";
import { buildPlan, portOf } from "./args.js";

function now() {
  return new Date().toISOString();
}

function safePublicUrl(value) {
  try {
    return assertSafePublicUrl(value);
  } catch {
    return "";
  }
}

function tryUrl(...values) {
  for (const value of values) {
    const safe = safePublicUrl(value);
    if (safe) return safe;
  }
  return "";
}

/** Понятная ошибка, если сервер не поднялся после перезапуска. */
export function servicesDownError(probe) {
  return [
    "Локальные сервисы не отвечают после перезапуска.",
    ...describeProbe(probe).map((line) => `  ${line}`),
    "Проверьте cfmod.log / окно трея и повторите установку.",
    "Для диагностики без проверки сервисов используйте --skip-health."
  ].join("\n");
}

async function probeWith(transport) {
  return probeLocal({ fetchImpl: (url, options) => transport.get(url, options) });
}

async function ensureNode({ io, transport, root, state, target, runStep, save, log }) {
  const runtime = checkRuntimeNode();
  if (runtime.usable) {
    const previous = state.steps?.node?.value;
    const nodePath = process.execPath;
    const force = !previous || previous.path !== nodePath || previous.source !== "system";
    const step = await runStep("node", async () => ({
      path: nodePath,
      version: runtime.version,
      source: "system"
    }), { force });
    const value = step.value ?? {};
    log(`Node.js: ${value.version ?? runtime.version} (системный)`);
    return { path: value.path ?? nodePath, version: value.version ?? runtime.version, source: "system" };
  }

  log(`Node.js: текущая версия ${runtime.version} ниже требуемой; скачивается LTS`);
  const release = await resolveNodeLts({ target, transport });
  const previous = state.steps?.node?.value;
  const force = !previous || previous.source !== "portable" || previous.version !== release.version;
  const prepared = await prepareTool({
    name: "node",
    release,
    target,
    cacheDir: path.join(root, CACHE_DIR, "downloads"),
    toolsDir: path.join(root, CACHE_DIR, "tools"),
    io,
    transport,
    state,
    runStep,
    onSave: save,
    onLog: log,
    force
  });
  log(`Node.js: ${prepared.version} (portable): ${prepared.path}`);
  return { path: prepared.path, version: prepared.version, source: "portable" };
}

/**
 * Авторизация CloudPub без интерактивного запроса.
 * Ключ берётся только из переменной окружения; иначе установка останавливается
 * и показывает файл конфига, куда его вписать.
 * @returns {Promise<boolean>} true, если ключ принят сервером
 */
export async function authorizeCloudPub({
  authorized = false,
  clo,
  ui,
  env = {},
  tokenEnv = "CFMOD_CLOUDPUB_TOKEN",
  secrets = [],
  runStep,
  configPath = cloudpubConfigPath({ env })
} = {}) {
  if (authorized) return true;

  const envToken = String(env[tokenEnv] ?? "").trim();
  if (envToken) {
    secrets.push(envToken);
    await runStep("cloudpub-auth", () => clo.setToken(envToken), { force: true });
    const verified = await clo.verifyToken();
    if (!verified.ok) throw new Error(verified.error);
    ui.ok("CloudPub: ключ API из окружения принят.");
    return true;
  }

  throw new Error([
    "CloudPub не авторизован.",
    `Впишите ключ API в ${configPath}:`,
    '  token = "<ключ из кабинета CloudPub>"',
    `Либо задайте переменную ${tokenEnv} и запустите установку снова.`
  ].join("\n"));
}

/**
 * CloudPub: рабочие туннели переиспользуются, отсутствующие регистрируются.
 */
async function configureTunnels({
  options,
  state,
  cloPath,
  secrets,
  runner,
  prompter,
  env,
  ui,
  runStep,
  save
}) {
  const apiPort = portOf(ENDPOINTS.localApi);
  const webPort = portOf(ENDPOINTS.localWeb);
  let apiPublicUrl = tryUrl(
    state.cloudpub?.apiPublicUrl,
    publicUrlFromStep(state.steps?.["cloudpub-register"]?.value),
    publicUrlFromStep(state.steps?.["cloudpub-publish-api"]?.value)
  );
  let webClientPublicUrl = tryUrl(
    state.cloudpub?.webClientPublicUrl,
    publicUrlFromStep(state.steps?.["cloudpub-register-web"]?.value),
    publicUrlFromStep(state.steps?.["cloudpub-publish-web"]?.value)
  );

  if (options.skipCloudpub) {
    ui.warn("CloudPub пропущен: используются только локальные адреса и сохранённые значения.");
    return { apiPublicUrl, webClientPublicUrl, skipped: true };
  }
  if (!cloPath) throw new Error("CloudPub CLI не подготовлен: нельзя настроить туннели");

  const clo = createCloudPub({ runner, executable: cloPath });
  await authorizeCloudPub({
    authorized: await clo.isAuthorized(),
    clo,
    ui,
    env,
    tokenEnv: options.tokenEnv,
    secrets,
    runStep
  });

  const setUrlStep = (name, url, source) => {
    if (!url) return;
    if (!state.steps) state.steps = {};
    state.steps[name] = { status: "done", at: now(), value: { url, source } };
  };

  // Сначала сверяемся с реальными туннелями: clo ls имеет приоритет над конфигом.
  // Сохранённый адрес без живого сервиса ничего не стоит: порт регистрируется заново.
  let listOk = false;
  let apiServiceExists = false;
  let webServiceExists = false;
  try {
    const listed = await clo.list();
    listOk = true;
    const services = Array.isArray(listed?.services) ? listed.services : [];
    const apiEntry = services.find((item) => Number(item.port) === Number(apiPort));
    const webEntry = services.find((item) => Number(item.port) === Number(webPort));
    apiServiceExists = Boolean(apiEntry);
    webServiceExists = Boolean(webEntry);
    if (apiEntry?.url) {
      apiPublicUrl = tryUrl(apiEntry.url) || apiPublicUrl;
      setUrlStep("cloudpub-register", apiPublicUrl, "clo ls");
    }
    if (webEntry?.url) {
      webClientPublicUrl = tryUrl(webEntry.url) || webClientPublicUrl;
      setUrlStep("cloudpub-register-web", webClientPublicUrl, "clo ls");
    }
    ui.info(`CloudPub: найдено туннелей ${services.length}, сверены порты ${apiPort}/${webPort}`);
  } catch (error) {
    ui.warn(`CloudPub: clo ls недоступен: ${runner.redact(error?.message ?? String(error))}`);
  }

  const register = async (stepName, port, label) => {
    const step = await runStep(stepName, async () => {
      const result = await clo.registerPort(port);
      const url = tryUrl(result?.url);
      if (!url) throw new Error(`CloudPub не вернул публичный URL ${label}`);
      return { url, source: "register", ...(result?.alreadyRegistered ? { alreadyRegistered: true } : {}) };
    }, { force: true });
    return tryUrl(step.value?.url);
  };

  const apiStale = listOk && !apiServiceExists;
  const webStale = listOk && !webServiceExists;

  if (!apiPublicUrl || apiStale || options.force) {
    ui.info(`CloudPub: регистрация API-туннеля на порт ${apiPort}${apiStale ? " (сохранённый адрес устарел)" : ""}`);
    apiPublicUrl = (await register("cloudpub-register", apiPort, "API")) || apiPublicUrl;
  } else {
    ui.info(`CloudPub: API-туннель уже есть: ${apiPublicUrl}`);
  }

  if (!webClientPublicUrl || webStale || options.force) {
    ui.info(`CloudPub: регистрация веб-туннеля на порт ${webPort}${webStale ? " (сохранённый адрес устарел)" : ""}`);
    webClientPublicUrl = (await register("cloudpub-register-web", webPort, "веб-клиента")) || webClientPublicUrl;
  } else {
    ui.info(`CloudPub: веб-туннель уже есть: ${webClientPublicUrl}`);
  }

  // Контрольная сверка после регистрации: адреса должны существовать реально.
  try {
    const listed = await clo.list();
    const services = Array.isArray(listed?.services) ? listed.services : [];
    const apiEntry = services.find((item) => Number(item.port) === Number(apiPort) && item.url);
    const webEntry = services.find((item) => Number(item.port) === Number(webPort) && item.url);
    if (apiEntry?.url) {
      apiPublicUrl = tryUrl(apiEntry.url) || apiPublicUrl;
      setUrlStep("cloudpub-register", apiPublicUrl, "clo ls");
    }
    if (webEntry?.url) {
      webClientPublicUrl = tryUrl(webEntry.url) || webClientPublicUrl;
      setUrlStep("cloudpub-register-web", webClientPublicUrl, "clo ls");
    }
  } catch {
    // Сверка необязательна: адреса уже получены из register.
  }

  if (!apiPublicUrl || !webClientPublicUrl) {
    throw new Error("Не удалось получить оба публичных URL CloudPub");
  }
  if (!state.cloudpub) state.cloudpub = {};
  state.cloudpub.apiPublicUrl = apiPublicUrl;
  state.cloudpub.webClientPublicUrl = webClientPublicUrl;
  await save();
  return { apiPublicUrl, webClientPublicUrl, skipped: false };
}

/**
 * Полная установка. Внешние зависимости подменяются через deps:
 * тесты не делают реальных сетевых вызовов и не трогают систему.
 */
export async function runInstall(options, deps = {}) {
  const io = deps.io ?? createIo();
  const transport = deps.transport ?? createTransport();
  const env = deps.env ?? process.env;
  const target = detectPlatform(deps.platform);
  const ui = deps.ui ?? createUi();
  const prompter = deps.prompter ?? createPrompter({ assumeYes: Boolean(options.yes) });
  const secrets = [];
  const runner = deps.runner ?? createRunner({
    io,
    secrets,
    dryRun: Boolean(options.dryRun),
    onLog: (line) => ui.detail(line)
  });
  const log = (line) => ui.detail(line);
  const configPath = path.join(options.root, CONFIG_FILE);
  const cacheDir = path.join(options.root, CACHE_DIR);
  const crxPath = path.join(options.root, CRX_FILE);

  try {
    if (options.dryRun) {
      ui.banner();
      ui.step(1, 1, "План установки (dry-run)");
      for (const line of buildPlan(options, { target })) ui.info(line);
      ui.blank();
      ui.info("Режим --dry-run: сеть, запись и запросы отключены.");
      return { code: 0, dryRun: true, plan: buildPlan(options, { target }) };
    }

    ui.banner();

    // 1. Предварительные проверки: до любых изменений.
    ui.step(1, 8, "Проверка окружения");
    if (!target.supported) throw new Error(target.reason);
    if (!(await isFile(io, crxPath))) {
      throw new Error(`Положите ${CRX_FILE} в корень проекта: ${options.root}`);
    }

    if (!options.skipHealth) {
      const probe = await probeWith(transport);
      if (probe.apiOk && probe.webOk) {
        ui.ok(`API ${safeLogUrl(healthUrl(ENDPOINTS.localApi))}: отвечает`);
        ui.ok(`Веб-хост ${safeLogUrl(webHealthUrl(ENDPOINTS.localWeb))}: отвечает`);
      } else {
        ui.warn("Сервисы не запущены — установщик поднимет их после обновления.");
      }
    } else {
      ui.warn("Проверка локальных сервисов пропущена по флагу --skip-health.");
    }
    ui.ok(`Платформа: ${target.key}`);
    ui.ok(`Расширение: ${crxPath}`);

    // 2. План и подтверждение.
    ui.step(2, 8, "План установки");
    for (const line of buildPlan(options, { target }).slice(3)) ui.info(line);
    const proceed = await prompter.confirm("Продолжить установку?", { defaultValue: true });
    if (!proceed) {
      ui.warn("Установка отменена пользователем.");
      return { code: 1, cancelled: true };
    }

    const state = deps.state ?? await readConfig({ configPath, io });
    const save = async () => writeConfig({ configPath, config: state, io });
    const runStep = createStepRunner({ state, onSave: save, onLog: (line) => ui.detail(line) });

    if (options.update) {
      if (!state.extensionDir) {
        throw new Error("Режим --update: прошлая установка не найдена. Запустите обычную установку.");
      }
      if (!options.extensionDir) options.extensionDir = state.extensionDir;
      if (!options.aclEmail) options.aclEmail = state.aclEmail;
      ui.info(`Режим обновления: расширение ${options.extensionDir}; данные и ID сохраняются.`);
    }

    // 3. Node.js и CloudPub CLI.
    ui.step(3, 8, "Инструменты");
    const nodeInfo = await ensureNode({
      io, transport, root: options.root, state, target, runStep, save, log
    });
    ui.ok(`Node.js: ${nodeInfo.version} (${nodeInfo.source === "system" ? "системный" : "portable"})`);

    let cloPath = "";
    if (!options.skipCloudpub) {
      const prepared = await ensureClo({
        io, transport, env, root: options.root, target, config: state,
        force: Boolean(options.force), log
      });
      cloPath = prepared.path;
      if (!state.steps) state.steps = {};
      state.steps[`clo:${prepared.version}`] = {
        status: "done",
        at: now(),
        value: {
          path: prepared.path,
          version: prepared.version,
          source: prepared.source,
          ...(prepared.sha256 ? { sha256: prepared.sha256 } : {})
        }
      };
      await save();
      ui.ok(`CloudPub CLI: ${prepared.version}`);
    } else {
      ui.info("CloudPub CLI: пропущен по флагу --skip-cloudpub");
    }

    // 4. Расширение: путь, распаковка, manifest.
    ui.step(4, 8, "Расширение CFMod");
    const extensionDir = await requestExtensionDir({
      current: state.extensionDir,
      envValue: options.extensionDir || env.CFMOD_EXTENSION_DIR,
      prompter,
      fallback: path.join(options.root, "extension-unpacked")
    });
    ui.info(`Папка расширения: ${extensionDir}`);
    await unpackCrx({
      crxPath,
      targetDir: extensionDir,
      io,
      onLog: log,
      preserve: options.update ? ["shared/local-web-url.json"] : []
    });
    const manifest = await assertExtensionManifest(extensionDir, io);
    ui.ok(`Распаковано расширение версии ${manifest.version}`);
    const aclEmail = await resolveAclEmail({
      current: state.aclEmail,
      envValue: options.aclEmail,
      prompter
    });
    state.extensionDir = extensionDir;
    state.aclEmail = aclEmail;
    await save();

    // 5. Веб-клиент.
    ui.step(5, 8, "Сборка веб-клиента");
    if (options.skipBuild) {
      ui.warn("Сборка пропущена по флагу --skip-build.");
    } else {
      await buildWebClient({ io, runner, root: options.root, nodePath: nodeInfo.path, log });
      state.steps["web-build"] = { status: "done", at: now(), value: { code: 0 } };
      await save();
      ui.ok("Веб-клиент собран: web/dist");
    }

    // 6. Туннели CloudPub.
    ui.step(6, 8, "Туннели CloudPub");
    const tunnels = await configureTunnels({
      options,
      state,
      cloPath,
      secrets,
      runner,
      prompter,
      env,
      ui,
      runStep,
      save
    });
    if (!state.cloudpub) state.cloudpub = {};
    state.cloudpub.apiPublicUrl = tunnels.apiPublicUrl;
    state.cloudpub.webClientPublicUrl = tunnels.webClientPublicUrl;
    await save();
    const extensionUrls = await writeExtensionUrls({
      extensionDir,
      apiPublicUrl: tunnels.apiPublicUrl,
      webClientPublicUrl: tunnels.webClientPublicUrl,
      io,
      onLog: log
    });
    ui.ok(`Публичные адреса записаны в ${extensionUrls.file}`);
    ui.info(`Токен локального API: ${extensionUrls.payload.extensionApiToken ? "записан" : "пустой"}, значение не выводится`);

    // 7. Автозапуск и перезапуск сервисов.
    ui.step(7, 8, "Автозапуск и перезапуск");
    let autostart = { applied: false };
    if (options.autostart) {
      try {
        autostart = await installAutostart({
          target, root: options.root, cacheDir, io, runner, env,
          nodePath: nodeInfo.path, cloPath, log
        });
        ui.ok(autostart.applied ? `Автозапуск включён: ${autostart.file}` : "Автозапуск не применён");
        if (autostart.tunnelFile) ui.ok(`Туннели CloudPub в автозапуске: ${autostart.tunnelFile}`);
      } catch (error) {
        ui.warn(`Автозапуск не установлен: ${runner.redact(error?.message ?? String(error))}`);
      }
    } else {
      ui.info("Автозапуск отключён по флагу --no-autostart.");
    }

    let servicesTouched = false;
    if (!options.noStart) {
      ui.info("Перезапускаю локальный сервер и туннели…");
      await stopLocalServices({ target, runner, root: options.root, log });
      await startLocalServices({
        target, runner, root: options.root,
        nodePath: nodeInfo.path, cloPath, log
      });
      servicesTouched = true;
      ui.ok("Сервер и туннели перезапущены.");
    } else {
      ui.info("Перезапуск серверов отключён по флагу --no-start.");
    }

    // 8. Финальная проверка и итог.
    ui.step(8, 8, "Проверка результата");
    if (!options.skipHealth) {
      let probe = servicesTouched
        ? await waitForLocalServices({ transport })
        : await probeWith(transport);
      if (servicesTouched && (!probe.apiOk || !probe.webOk)) {
        // Трей мог не стартовать в среде без GUI: сервер всё равно нужен.
        ui.warn("Трей не поднял сервисы, запускаю сервер напрямую…");
        await startServerDirect({ target, runner, root: options.root, nodePath: nodeInfo.path, env, log });
        probe = await waitForLocalServices({ transport, timeoutMs: 20_000 });
      }
      if (!probe.apiOk || !probe.webOk) throw new Error(servicesDownError(probe));
      ui.ok(`API ${safeLogUrl(healthUrl(ENDPOINTS.localApi))}: отвечает`);
      ui.ok(`Веб-хост ${safeLogUrl(webHealthUrl(ENDPOINTS.localWeb))}: отвечает`);
    } else {
      ui.warn("Финальная проверка пропущена по флагу --skip-health.");
    }

    const publicApi = tunnels.apiPublicUrl || ENDPOINTS.localApi;
    const publicWeb = tunnels.webClientPublicUrl || ENDPOINTS.localWeb;
    ui.summary([
      `Локальный API:   ${safeLogUrl(ENDPOINTS.localApi)}`,
      `Локальный веб:   ${safeLogUrl(ENDPOINTS.localWeb)}`,
      tunnels.skipped ? `API-туннель:     ${publicApi} (CloudPub пропущен)` : `API-туннель:     ${publicApi}`,
      tunnels.skipped ? `Веб-клиент:      ${publicWeb} (CloudPub пропущен)` : `Веб-клиент:      ${publicWeb}`,
      `Расширение:      ${extensionDir}`,
      `Конфигурация:    ${configPath}`,
      servicesTouched
        ? "Сервер и туннели перезапущены; автозапуск включится при входе в систему."
        : "Серверы не перезапускались (--no-start)."
    ]);

    return {
      code: 0,
      apiPublicUrl: tunnels.apiPublicUrl,
      webClientPublicUrl: tunnels.webClientPublicUrl,
      extensionDir,
      extensionUrlsFile: extensionUrls.file,
      nodePath: nodeInfo.path,
      cloPath,
      autostartApplied: Boolean(autostart?.applied),
      servicesTouched,
      product: PRODUCT_NAME
    };
  } finally {
    if (!deps.prompter && typeof prompter.close === "function") prompter.close();
  }
}
