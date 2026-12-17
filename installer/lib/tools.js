import path from "node:path";
import { CACHE_DIR, MIN_NODE_MAJOR } from "./constants.js";
import { isDirectory, isFile } from "./io.js";
import { downloadFile, resolveCloRelease } from "./network.js";
import { extractArchive, findExecutable } from "./archive.js";

const ARCH_ALIASES = Object.freeze({
  x64: "x64",
  amd64: "x64",
  x86_64: "x64",
  arm64: "arm64",
  aarch64: "arm64"
});

const SUPPORTED_TARGETS = Object.freeze([
  "win32-x64", "win32-arm64", "darwin-x64", "darwin-arm64", "linux-x64", "linux-arm64"
]);

/** win32/darwin/linux × x64/arm64. */
export function detectPlatform(input = {}) {
  const os = String(input.platform ?? input.os ?? process.platform).toLowerCase();
  const rawArch = String(input.arch ?? process.arch).toLowerCase();
  const arch = ARCH_ALIASES[rawArch] ?? rawArch;
  const key = `${os}-${arch}`;
  const supported = SUPPORTED_TARGETS.includes(key);
  return Object.freeze({
    os,
    arch,
    key,
    supported,
    reason: supported
      ? ""
      : `Неподдерживаемая связка ОС/arch: ${key}. Поддерживаются: ${SUPPORTED_TARGETS.join(", ")}`
  });
}

/** Проверка версии Node.js, под которой запущен установщик. */
export function checkRuntimeNode(version = process.versions.node) {
  const major = Number.parseInt(String(version).replace(/^v/, "").split(".")[0], 10);
  return {
    version: String(version).startsWith("v") ? String(version) : `v${version}`,
    major,
    usable: Number.isFinite(major) && major >= MIN_NODE_MAJOR
  };
}

/** npm запускается через node + npm-cli.js: без shell на всех ОС. */
export async function npmInvocation({ io, nodePath = process.execPath } = {}) {
  const baseDir = path.dirname(nodePath);
  const npmCli = path.join(baseDir, "node_modules", "npm", "bin", "npm-cli.js");
  if (await isFile(io, npmCli)) {
    return { command: nodePath, args: [npmCli] };
  }
  return {
    command: process.platform === "win32" ? "npm.cmd" : "npm",
    args: []
  };
}

/** Установка зависимостей и сборка веб-клиента. */
export async function buildWebClient({ io, runner, root, nodePath = process.execPath, log = () => {} }) {
  const npm = await npmInvocation({ io, nodePath });
  await runner.run({
    command: npm.command,
    args: [...npm.args, "install", "--no-audit", "--no-fund"],
    cwd: root,
    label: "установка зависимостей проекта"
  });

  const webDir = path.join(root, "web");
  if (!(await isDirectory(io, path.join(webDir, "node_modules")))) {
    await runner.run({
      command: npm.command,
      args: [...npm.args, "install", "--no-audit", "--no-fund"],
      cwd: webDir,
      label: "установка зависимостей веб-клиента"
    });
  }

  await runner.run({
    command: npm.command,
    args: [...npm.args, "run", "build"],
    cwd: webDir,
    label: "сборка веб-клиента"
  });
  log("Веб-клиент собран: web/dist");
}

/**
 * Имя каталога кэша clo: `clo-<version>-<targetKey>`. Каталоги других
 * платформ и посторонние файлы игнорируются, чтобы не запустить чужой бинарник.
 */
export function parseCloCacheDir(name, targetKey) {
  const prefix = "clo-";
  const suffix = `-${targetKey}`;
  const text = String(name ?? "");
  if (!text.startsWith(prefix) || !text.endsWith(suffix)) return "";
  const version = text.slice(prefix.length, -suffix.length);
  return /^\d+\.\d+(\.\d+)?$/.test(version) ? version : "";
}

/**
 * Подготовка CloudPub CLI: переиспользует уже распакованный бинарник,
 * иначе скачивает официальный архив и безопасно распаковывает его.
 * `force` пропускает кэш и заново сверяет актуальный релиз.
 */
export async function ensureClo({
  io,
  transport,
  env = {},
  root,
  target,
  config,
  force = false,
  log = () => {}
}) {
  // 1. Сохранённый путь из прошлой установки.
  if (!force) {
    for (const [name, state] of Object.entries(config?.steps ?? {})) {
      if (!name.startsWith("clo:") || state?.status !== "done") continue;
      const candidate = state?.value?.path;
      if (typeof candidate === "string" && await isFile(io, candidate)) {
        log(`CloudPub CLI: используется ${candidate}`);
        return { path: candidate, version: state.value.version ?? "", source: "config" };
      }
    }
  }

  // 2. Распакованный clo для текущей платформы в кэше инструментов.
  if (!force) {
    const toolsDir = path.join(root, CACHE_DIR, "tools");
    try {
      const entries = await io.readdir(toolsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory?.()) continue;
        const version = parseCloCacheDir(entry.name, target.key);
        if (!version) continue;
        const dir = path.join(toolsDir, entry.name);
        const names = target.os === "win32" ? ["clo.exe", "clo"] : ["clo"];
        try {
          const binary = await findExecutable({ root: dir, names, io });
          log(`CloudPub CLI: используется ${binary}`);
          return { path: binary, version, source: "cache" };
        } catch {
          // продолжаем поиск
        }
      }
    } catch {
      // кэша ещё нет
    }
  }

  // 3. Скачивание официального релиза.
  const release = await resolveCloRelease({ target, transport, env });
  if (!release.sha256Published) {
    log("[внимание] CloudPub CLI: SHA256 не публикуется источником; загрузка только по HTTPS");
  }

  const downloadsDir = path.join(root, CACHE_DIR, "downloads");
  const cacheToolsDir = path.join(root, CACHE_DIR, "tools");
  const extension = release.format === "zip" ? "zip" : "tar.gz";
  const archivePath = path.join(downloadsDir, `clo-${release.version}-${target.key}.${extension}`);
  const unpackDir = path.join(cacheToolsDir, `clo-${release.version}-${target.key}`);
  const names = target.os === "win32" ? ["clo.exe", "clo"] : ["clo"];

  let binary = "";
  try {
    binary = await findExecutable({ root: unpackDir, names, io });
  } catch {
    if (!(await isFile(io, archivePath))) {
      await downloadFile({
        url: release.url,
        destination: archivePath,
        sha256: release.sha256,
        transport,
        io,
        allowMissingChecksum: !release.sha256Published,
        onLog: log
      });
    }
    await extractArchive({ archivePath, targetDir: unpackDir, format: release.format, io });
    binary = await findExecutable({ root: unpackDir, names, io });
    if (target.os !== "win32" && typeof io.chmod === "function") {
      await io.chmod(binary, 0o755);
    }
  }

  log(`CloudPub CLI: ${release.version}: ${binary}`);
  return { path: binary, version: release.version, sha256: release.sha256, source: "portable" };
}
