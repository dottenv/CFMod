import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import { ENDPOINTS, MIN_NODE_MAJOR } from "./constants.js";

/* -------------------------------------------------------------------------- */
/* Скачивание                                                                 */
/* -------------------------------------------------------------------------- */

/** Загрузка допустима только по https и без учётных данных в URL. */
export function assertHttpsUrl(url) {
  let parsed;
  try {
    parsed = new URL(String(url ?? ""));
  } catch {
    throw new Error("Некорректный URL загрузки");
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    throw new Error("Разрешена загрузка только по https без учётных данных в URL");
  }
  return parsed;
}

/** Сверка SHA-256 скачанного файла с контрольной суммой из манифеста. */
export async function verifySha256({ file, expected, io }) {
  const buffer = await io.readFile(file);
  const actual = createHash("sha256").update(buffer).digest("hex");
  if (!expected) return actual;
  const wanted = String(expected).trim().toLowerCase().replace(/^\*/, "");
  if (!/^[0-9a-f]{64}$/.test(wanted)) {
    throw new Error("Контрольная сумма SHA-256 имеет некорректный формат");
  }
  if (actual !== wanted) {
    throw new Error("SHA-256 скачанного архива не совпадает с манифестом");
  }
  return actual;
}

/** Скачивание во временный файл с последующей атомарной заменой. */
export async function downloadFile({
  url,
  destination,
  sha256 = "",
  transport,
  io,
  allowMissingChecksum = false,
  onLog = () => {}
}) {
  assertHttpsUrl(url);
  if (!sha256 && !allowMissingChecksum) {
    throw new Error("Для загрузки требуется контрольная сумма SHA-256");
  }
  if (!sha256) {
    onLog("[внимание] официальный источник не публикует SHA256; загрузка идёт по HTTPS без проверки суммы");
  }

  await io.mkdir(path.dirname(destination), { recursive: true });
  const temp = `${destination}.part-${randomBytes(6).toString("hex")}`;
  try {
    onLog(`Скачивание: ${url}`);
    const buffer = await transport.getBuffer(url);
    if (!buffer || typeof buffer.length !== "number") {
      throw new Error("Источник вернул пустой архив");
    }
    await io.writeFile(temp, buffer, { mode: 0o600 });
    const actual = await verifySha256({ file: temp, expected: sha256, io });
    await io.rename(temp, destination);
    return { path: destination, bytes: buffer.length, sha256: actual };
  } catch (error) {
    await io.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

/* -------------------------------------------------------------------------- */
/* Манифесты                                                                  */
/* -------------------------------------------------------------------------- */

/** Склейка URL без дублирования слешей. */
export function joinUrl(base, suffix) {
  return `${String(base).replace(/\/+$/, "")}/${String(suffix).replace(/^\/+/, "")}`;
}

/** Имя официального архива Node.js для целевой платформы. */
export function nodeArchiveName(version, target) {
  const os = target.os === "win32" ? "win" : target.os;
  const ext = target.os === "win32" ? "zip" : "tar.gz";
  const normalized = String(version).startsWith("v") ? String(version) : `v${version}`;
  return `node-${normalized}-${os}-${target.arch}.${ext}`;
}

function majorOf(version) {
  return Number.parseInt(String(version).replace(/^v/, "").split(".")[0], 10);
}

/** Строка из SHASUMS256.txt вида "<hash>  node-vX-win-x64.zip". */
export function parseNodeSha256(text, filename) {
  const lines = String(text ?? "").split(/\r?\n/);
  for (const line of lines) {
    const parts = line.trim().split(/\s+/);
    if (parts.length >= 2 && parts[1].replace(/^\*/, "") === filename) {
      const match = parts[0].match(/^[0-9a-fA-F]{64}$/);
      return match ? parts[0].toLowerCase() : "";
    }
  }
  return "";
}

/** Выбор актуальной LTS из официального индекса Node.js. */
export async function resolveNodeLts({ target, transport }) {
  const raw = await transport.getText(ENDPOINTS.nodeIndex);
  let index;
  try {
    index = JSON.parse(raw);
  } catch {
    throw new Error("Не удалось разобрать манифест Node.js");
  }
  if (!Array.isArray(index)) throw new Error("Манифест Node.js имеет неожиданный формат");

  const candidates = index.filter((entry) => {
    if (typeof entry?.version !== "string" || !entry.version.startsWith("v")) return false;
    if (entry.lts === false || !entry.lts) return false;
    const major = majorOf(entry.version);
    return Number.isFinite(major) && major >= MIN_NODE_MAJOR;
  });
  if (candidates.length === 0) {
    throw new Error(`В манифесте Node.js не найдена LTS версии не ниже ${MIN_NODE_MAJOR}`);
  }

  const release = candidates[0];
  const version = release.version;
  const filename = nodeArchiveName(version, target);
  const files = Array.isArray(release.files) ? release.files : [];
  const key = target.os === "win32"
    ? `win-${target.arch}-zip`
    : target.os === "darwin" ? `osx-${target.arch}-tar` : `${target.os}-${target.arch}`;
  const hasArchive = files.some((item) => {
    if (typeof item === "string") return item === key || item === filename;
    return Boolean(item && typeof item === "object" && item.filename === filename);
  });
  if (!hasArchive) throw new Error(`В манифесте Node.js нет архива для ${target.key}`);

  const versionBase = joinUrl(ENDPOINTS.nodeDistBase, version);
  const shasumsUrl = joinUrl(versionBase, "SHASUMS256.txt");
  const sha256 = parseNodeSha256(await transport.getText(shasumsUrl), filename);
  if (!sha256) throw new Error(`В SHASUMS256.txt нет контрольной суммы для ${filename}`);

  return {
    name: "node",
    version,
    filename,
    url: joinUrl(versionBase, filename),
    sha256,
    format: filename.endsWith(".zip") ? "zip" : "tar.gz"
  };
}

/** Версия CloudPub CLI из официальной страницы документации. */
export function parseCloVersionFromDocs(text) {
  const found = String(text ?? "").match(/clo-(\d+\.\d+(?:\.\d+)?)-stable-[A-Za-z0-9_-]+\.(?:zip|tar\.gz)/i);
  return found ? found[1] : "";
}

/** Имя архива clo для поддерживаемой платформы. */
export function cloAssetName(version, target) {
  const templates = {
    "win32-x64": `clo-${version}-stable-windows-x86_64.zip`,
    "win32-arm64": `clo-${version}-stable-windows-aarch64.zip`,
    "darwin-x64": `clo-${version}-stable-macos-x86_64.tar.gz`,
    "darwin-arm64": `clo-${version}-stable-macos-aarch64.tar.gz`,
    "linux-x64": `clo-${version}-stable-linux-x86_64.tar.gz`,
    "linux-arm64": `clo-${version}-stable-linux-aarch64.tar.gz`
  };
  const name = templates[target.key];
  if (!name) throw new Error(`В манифесте CloudPub CLI нет архива для ${target.key}`);
  return name;
}

function parseCloSha256(text, assetName) {
  const escaped = assetName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = String(text ?? "").match(new RegExp(`([0-9a-fA-F]{64})\\s+\\*?${escaped}`, "i"));
  return match ? match[1].toLowerCase() : "";
}

/**
 * Релиз CloudPub CLI: версия из docs или из CFMOD_CLO_VERSION,
 * архив — только из официального каталога stable и только по https.
 */
export async function resolveCloRelease({ target, transport, env = {} }) {
  const docs = await transport.getText(ENDPOINTS.cloudpubDocs);
  let version = String(env.CFMOD_CLO_VERSION ?? "").trim().replace(/^v/, "");
  if (!version) version = parseCloVersionFromDocs(docs);
  if (!/^\d+\.\d+(\.\d+)?$/.test(version)) {
    throw new Error("Не удалось определить версию CloudPub CLI; укажите CFMOD_CLO_VERSION");
  }

  const assetName = cloAssetName(version, target);
  const url = joinUrl(ENDPOINTS.cloudpubDownload, assetName);
  assertHttpsUrl(url);

  const envSha = String(env.CFMOD_CLO_SHA256 ?? "").trim();
  const sha256 = /^[0-9a-fA-F]{64}$/.test(envSha) ? envSha.toLowerCase() : parseCloSha256(docs, assetName);

  return {
    name: "clo",
    version,
    filename: assetName,
    url,
    sha256,
    sha256Published: Boolean(sha256),
    format: assetName.endsWith(".zip") ? "zip" : "tar.gz"
  };
}
