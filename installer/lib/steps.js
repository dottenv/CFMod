import path from "node:path";
import { downloadFile } from "./network.js";
import { extractArchive, findExecutable } from "./archive.js";

/**
 * Ключ шага инструмента. Для clo версия входит в ключ: официальный каталог
 * может не публиковать SHA256, поэтому одна только сумма не идентифицирует релиз.
 */
export function toolStepKey(name, version) {
  return name === "clo" ? `clo:${version}` : String(name);
}

/** Идемпотентный исполнитель шагов: значение и статус сохраняются в local config. */
export function createStepRunner({
  state,
  onSave = async () => {},
  onLog = () => {},
  dryRun = false,
  now = () => new Date().toISOString()
}) {
  return async function runStep(name, action, { force = false } = {}) {
    const previous = state.steps?.[name];
    if (!force && previous?.status === "done") {
      onLog(`[пропуск] ${name}: уже выполнено`);
      return { name, skipped: true, value: previous.value, at: previous.at };
    }

    onLog(`${dryRun ? "[dry-run] " : ""}${name}: старт`);
    if (dryRun) {
      onLog(`${dryRun ? "[dry-run] " : ""}${name}: готово`);
      return { name, skipped: false, dryRun: true, value: undefined };
    }

    try {
      const value = await action();
      if (!state.steps) state.steps = {};
      state.steps[name] = {
        status: "done",
        at: now(),
        ...(value === undefined ? {} : { value })
      };
      await onSave();
      onLog(`${name}: готово`);
      return { name, skipped: false, value };
    } catch (error) {
      if (!state.steps) state.steps = {};
      state.steps[name] = { status: "failed", at: now() };
      await onSave().catch(() => {});
      throw error;
    }
  };
}

/** Проверка, что путь существует. */
export async function pathExists(io, file) {
  if (!file) return false;
  try {
    if (typeof io?.access === "function") await io.access(file);
    else if (typeof io?.stat === "function") await io.stat(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Подготовка portable-инструмента: скачать, проверить SHA-256, безопасно
 * распаковать и вернуть РЕАЛЬНЫЙ путь к бинарнику (не каталог).
 */
export async function prepareTool({
  name,
  release,
  target,
  cacheDir,
  toolsDir,
  io,
  transport,
  state,
  runStep,
  onSave = async () => {},
  onLog = () => {},
  dryRun = false,
  force = false,
  requireChecksum = true,
  hooks = {}
}) {
  const stepKey = toolStepKey(name, release.version);
  const step = runStep ?? createStepRunner({ state, onSave, onLog, dryRun });
  const binaryNames = target.os === "win32"
    ? (name === "node" ? ["node.exe", "node"] : ["clo.exe", "clo"])
    : (name === "node" ? ["node"] : ["clo"]);
  const extension = release.format === "zip" ? "zip" : "tar.gz";
  const archivePath = path.join(cacheDir, `${name}-${release.version}-${target.key}.${extension}`);
  const unpackDir = path.join(toolsDir, `${name}-${release.version}-${target.key}`);
  const plannedPath = path.join(unpackDir, binaryNames[0]);

  const result = await step(stepKey, async () => {
    if (dryRun) return { path: plannedPath, version: release.version, source: "portable", planned: true };
    if (!release.sha256 && requireChecksum) {
      throw new Error(`Манифест ${name} не содержит контрольной суммы SHA-256`);
    }

    const download = hooks.download ?? downloadFile;
    const extract = hooks.extract ?? extractArchive;
    const find = hooks.find ?? findExecutable;

    await download({
      url: release.url,
      destination: archivePath,
      sha256: release.sha256,
      transport,
      io,
      allowMissingChecksum: !requireChecksum,
      onLog
    });
    await extract({ archivePath, targetDir: unpackDir, format: release.format, io });
    const binary = await find({ root: unpackDir, names: binaryNames, io });
    if (target.os !== "win32" && typeof io.chmod === "function") await io.chmod(binary, 0o755);
    if (!(await pathExists(io, binary))) {
      throw new Error(`Распакованный инструмент ${name} не найден по пути ${binary}`);
    }
    return { path: binary, version: release.version, sha256: release.sha256, source: "portable" };
  }, { force });

  const stored = result.value && typeof result.value === "object" ? result.value : {};
  const savedPath = typeof stored.path === "string" ? stored.path : "";
  const savedVersion = typeof stored.version === "string" ? stored.version : release.version;

  if (result.skipped && savedPath && !(await pathExists(io, savedPath))) {
    onLog(`[внимание] ${name}: сохранённый бинарник отсутствует, подготовка повторяется`);
    return prepareTool({
      name, release, target, cacheDir, toolsDir, io, transport, state, runStep,
      onSave, onLog, dryRun, force: true, requireChecksum, hooks
    });
  }

  return {
    path: savedPath || plannedPath,
    version: savedVersion,
    sha256: typeof stored.sha256 === "string" ? stored.sha256 : release.sha256,
    skipped: Boolean(result.skipped)
  };
}
