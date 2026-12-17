import os from "node:os";
import path from "node:path";
import { gunzipSync, inflateRawSync } from "node:zlib";

/* -------------------------------------------------------------------------- */
/* ZIP/TAR                                                                    */
/* -------------------------------------------------------------------------- */

/** Пределы распаковки: защита от «archive bomb». */
export const DEFAULT_ARCHIVE_LIMITS = Object.freeze({
  maxEntries: 20_000,
  maxTotalBytes: 512 * 1024 * 1024,
  maxFileBytes: 256 * 1024 * 1024,
  maxRatio: 500
});

/** Только относительные пути без «..», дисков, сетевых путей и NUL. */
export function safeRelativePath(raw) {
  const value = String(raw ?? "").replace(/\\/g, "/").replace(/\0/g, "");
  if (!value) throw new Error("Пустой путь в архиве");
  if (/^[a-zA-Z]:/.test(value) || value.startsWith("/")) {
    throw new Error(`Абсолютный путь в архиве запрещён: ${value}`);
  }
  const segments = value.split("/").filter((part) => part !== "" && part !== ".");
  if (segments.length === 0) throw new Error(`Некорректный путь в архиве: ${value}`);
  if (segments.some((part) => part === "..")) {
    throw new Error(`Обход каталога в архиве запрещён: ${value}`);
  }
  return segments.join("/");
}

/** Финальная проверка: путь обязан остаться внутри каталога распаковки. */
export function resolveInside(base, relative) {
  const root = path.resolve(base);
  const full = path.resolve(root, ...String(relative).split("/"));
  const inside = path.relative(root, full);
  if (!inside || path.isAbsolute(inside) || inside === ".." || inside.startsWith(`..${path.sep}`)) {
    throw new Error("Путь архива выходит за пределы каталога распаковки");
  }
  return full;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function readAscii(buffer, start, length) {
  return buffer.subarray(start, start + length).toString("ascii");
}

function readOctal(buffer, start, length) {
  const text = readAscii(buffer, start, length).replace(/\0/g, "").trim();
  if (!text) return 0;
  const value = Number.parseInt(text, 8);
  if (!Number.isFinite(value) || value < 0) throw new Error("Некорректный размер в архиве");
  return value;
}

function checkLimits(state, { size }, limits, compressedSize = 0) {
  state.count += 1;
  state.total += size;
  if (state.count > limits.maxEntries) throw new Error("Слишком много файлов в архиве");
  if (state.total > limits.maxTotalBytes) throw new Error("Архив слишком велик после распаковки");
  if (size > limits.maxFileBytes) throw new Error("Файл в архиве слишком велик");
  if (compressedSize > 0 && size / compressedSize > limits.maxRatio) {
    throw new Error("Подозрительное сжатие файла в архиве");
  }
}

function parseZip(buffer, limits) {
  let eocd = -1;
  const min = Math.max(0, buffer.length - 65_557);
  for (let i = buffer.length - 22; i >= min; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Не найден конец ZIP-архива");

  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const state = { count: 0, total: 0 };
  const entries = [];

  for (let i = 0; i < count; i += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error("Повреждён центр каталога ZIP");
    }
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const crc = buffer.readUInt32LE(offset + 16);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const externalAttrs = buffer.readUInt32LE(offset + 38);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");

    if (flags & 0x0001) throw new Error("Шифрование ZIP не поддерживается");
    if (compressedSize === 0xffffffff || size === 0xffffffff) {
      throw new Error("ZIP64 не поддерживается");
    }
    const unixMode = externalAttrs >>> 16;
    const fileType = unixMode & 0o170000;
    if (fileType === 0o120000 || fileType === 0o060000) {
      throw new Error("Символьные ссылки и специальные файлы в архиве запрещены");
    }

    const relative = safeRelativePath(name);
    const isDir = name.endsWith("/") || (unixMode & 0o170000) === 0o040000;
    checkLimits(state, { size: isDir ? 0 : size }, limits, compressedSize);

    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error("Повреждён локальный заголовок ZIP");
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    if (compressed.length !== compressedSize) throw new Error("Обрезанный ZIP-архив");

    let data = compressed;
    if (!isDir && method === 8) data = inflateRawSync(compressed);
    else if (!isDir && method !== 0) throw new Error("Неподдерживаемый метод сжатия ZIP");
    if (!isDir && data.length !== size) throw new Error("Неверный размер файла в ZIP");
    if (!isDir && crc32(data) !== crc) throw new Error("CRC файла в ZIP не совпал");

    entries.push({ path: relative, data, isDir, mode: unixMode & 0o777 });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function parsePaxPath(data) {
  const text = data.toString("utf8");
  let result = null;
  let cursor = 0;
  while (cursor < text.length) {
    const space = text.indexOf(" ", cursor);
    if (space < 0) break;
    const length = Number.parseInt(text.slice(cursor, space), 10);
    if (!Number.isFinite(length) || length <= 0) break;
    const record = text.slice(space + 1, cursor + length);
    cursor += length;
    const eq = record.indexOf("=");
    if (eq < 0) continue;
    const key = record.slice(0, eq);
    if (key === "path") result = record.slice(eq + 1).replace(/\n$/, "");
    if (key === "linkpath") throw new Error("Символьные ссылки в архиве запрещены");
  }
  return result;
}

function parseTar(buffer, limits) {
  const state = { count: 0, total: 0 };
  const entries = [];
  let offset = 0;
  let longName = null;

  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const size = readOctal(header, 124, 12);
    const type = String.fromCharCode(header[156] || 0);
    const mode = readOctal(header, 100, 8);
    const prefix = readAscii(header, 345, 155).replace(/\0.*$/, "");
    const rawName = readAscii(header, 0, 100).replace(/\0.*$/, "");
    let name = prefix ? `${prefix}/${rawName}` : rawName;
    const data = buffer.subarray(offset + 512, offset + 512 + size);
    const padded = Math.ceil(size / 512) * 512;
    if (offset + 512 + padded > buffer.length) throw new Error("Обрезанный TAR-архив");

    if (type === "L") {
      longName = data.toString("utf8").replace(/\0.*$/, "").replace(/\n$/, "");
    } else if (type === "x" || type === "g") {
      const paxPath = parsePaxPath(data);
      if (paxPath) longName = paxPath;
    } else if (type === "2" || type === "1") {
      throw new Error("Символьные и жёсткие ссылки в архиве запрещены");
    } else if (type === "3" || type === "4" || type === "6") {
      throw new Error("Специальные файлы в архиве запрещены");
    } else if (type === "0" || type === "\0" || type === "7" || type === "5") {
      if (longName) {
        name = longName;
        longName = null;
      }
      const isDir = type === "5" || name.endsWith("/");
      const relative = safeRelativePath(name);
      checkLimits(state, { size: isDir ? 0 : size }, limits, 0);
      entries.push({ path: relative, data: isDir ? Buffer.alloc(0) : data, isDir, mode });
    } else {
      throw new Error(`Неподдерживаемый тип записи TAR: ${type}`);
    }
    offset += 512 + padded;
  }
  if (buffer.length > 0 && entries.length === 0 && !longName) {
    throw new Error("Не удалось прочитать TAR-архив");
  }
  return entries;
}

/** Безопасная распаковка zip/tar.gz с проверкой путей, размера и типов файлов. */
export async function extractArchive({
  archivePath,
  buffer,
  targetDir,
  format,
  io,
  limits = DEFAULT_ARCHIVE_LIMITS
}) {
  const raw = buffer ?? await io.readFile(archivePath);
  const compressedSize = raw.length;
  let entries;
  if (format === "zip") entries = parseZip(raw, limits);
  else if (format === "tar.gz" || format === "tgz") entries = parseTar(gunzipSync(raw), limits);
  else throw new Error(`Неподдерживаемый формат архива: ${format}`);

  const unpacked = entries.reduce((sum, entry) => sum + entry.data.length, 0);
  if (compressedSize > 0 && unpacked / compressedSize > limits.maxRatio) {
    throw new Error("Подозрительное сжатие архива");
  }

  await io.mkdir(targetDir, { recursive: true });
  for (const entry of entries) {
    const full = resolveInside(targetDir, entry.path);
    if (entry.isDir) {
      await io.mkdir(full, { recursive: true });
      continue;
    }
    await io.mkdir(path.dirname(full), { recursive: true });
    await io.writeFile(full, entry.data, { mode: entry.mode || 0o644 });
  }
  return {
    files: entries
      .filter((entry) => !entry.isDir)
      .map((entry) => ({ path: entry.path, size: entry.data.length }))
  };
}

/** Поиск реального исполняемого файла внутри распакованного инструмента. */
export async function findExecutable({ root, names, io }) {
  const wanted = new Set(names);
  const queue = [root];
  let visited = 0;
  while (queue.length > 0) {
    const dir = queue.shift();
    visited += 1;
    if (visited > 2000) throw new Error("Слишком глубокая структура архива инструмента");
    let entries = [];
    try {
      entries = await io.readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (error?.code === "ENOENT") continue;
      throw error;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const isDir = typeof entry.isDirectory === "function" ? entry.isDirectory() : entry.isDirectory;
      if (isDir) queue.push(full);
      else if (wanted.has(entry.name)) return full;
    }
  }
  throw new Error(`В архиве инструмента не найдены файлы: ${names.join(", ")}`);
}

/* -------------------------------------------------------------------------- */
/* CRX                                                                        */
/* -------------------------------------------------------------------------- */

const CRX_MAGIC = "Cr24";
const CRX_PREFIX_BYTES = 12;
const EOCD_SIGNATURE = 0x06054b50;
const LOCAL_FILE_SIGNATURE = 0x04034b50;
const EOCD_MIN_BYTES = 22;
const MAX_ZIP_COMMENT_BYTES = 0xffff;

function asBuffer(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  throw new Error("CRX должен быть Buffer или Uint8Array");
}

/** Находит начало ZIP внутри CRX2/CRX3. */
export function zipStartFromCrx(buffer) {
  const raw = asBuffer(buffer);
  if (raw.length < CRX_PREFIX_BYTES + 4) throw new Error("CRX слишком короткий: нет полного заголовка");

  if (raw.subarray(0, 4).toString("ascii") !== CRX_MAGIC) {
    throw new Error("Неверная сигнатура CRX: ожидается Cr24");
  }

  const version = raw.readUInt32LE(4);
  if (version !== 2 && version !== 3) {
    throw new Error(`Неподдерживаемая версия CRX: ${version} (ожидается 2 или 3)`);
  }

  const headerLength = raw.readUInt32LE(8);
  if (!Number.isSafeInteger(headerLength) || CRX_PREFIX_BYTES + headerLength > raw.length) {
    throw new Error("Некорректная длина заголовка CRX");
  }

  let eocd = -1;
  const min = Math.max(CRX_PREFIX_BYTES, raw.length - EOCD_MIN_BYTES - MAX_ZIP_COMMENT_BYTES);
  for (let i = raw.length - EOCD_MIN_BYTES; i >= min; i -= 1) {
    if (raw.readUInt32LE(i) === EOCD_SIGNATURE) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Не найден конец ZIP-архива (EOCD) в CRX");

  const commentLength = raw.readUInt16LE(eocd + 20);
  if (eocd + EOCD_MIN_BYTES + commentLength > raw.length) {
    throw new Error("Некорректная длина комментария ZIP в CRX");
  }

  const cdSize = raw.readUInt32LE(eocd + 12);
  const cdOffset = raw.readUInt32LE(eocd + 16);
  const zipStart = eocd - cdSize - cdOffset;
  if (zipStart < CRX_PREFIX_BYTES) throw new Error("Некорректное начало ZIP-архива в CRX");
  if (raw.readUInt32LE(zipStart) !== LOCAL_FILE_SIGNATURE) {
    throw new Error("Начало ZIP-архива в CRX не имеет сигнатуры PK\\x03\\x04 (локальный заголовок файла)");
  }
  return zipStart;
}

/** Возвращает только ZIP-часть CRX без копирования данных. */
export function readCrxZip(buffer) {
  const raw = asBuffer(buffer);
  return raw.subarray(zipStartFromCrx(raw));
}

/**
 * Полная очистка папки распаковки перед новой установкой.
 * Запрещаем очищать корень диска, домашнюю папку и системный temp.
 */
export async function assertSafeUnpackTarget(targetDir, io, crxPath) {
  const target = path.resolve(String(targetDir ?? ""));
  let canonical = target;
  if (typeof io?.realpath === "function") {
    try {
      canonical = path.resolve(await io.realpath(target));
    } catch {
      // Папка ещё не создана — проверяем обычный путь.
    }
  }
  const dangerous = new Set([
    path.parse(canonical).root,
    path.resolve(os.homedir()),
    path.resolve(os.tmpdir())
  ]);
  if (dangerous.has(canonical) || dangerous.has(target)) {
    throw new Error("Нельзя очищать корень диска, домашнюю папку или системный temp: укажите отдельную папку распаковки");
  }

  // Папка распаковки не может совпадать с каталогом CRX или быть его родителем.
  const crx = path.resolve(String(crxPath ?? ""));
  const relative = path.relative(target, crx);
  if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) {
    throw new Error("Папка распаковки не может содержать сам CRX или совпадать с корнем проекта");
  }
  return target;
}

/** Удаляет всё содержимое папки, оставляя саму папку на месте. */
async function clearTargetDir(target, io) {
  if (typeof io?.rm !== "function") throw new Error("Файловая система установщика не поддерживает удаление");
  let entries;
  try {
    entries = await io.readdir(target);
  } catch (error) {
    if (error && (error.code === "ENOENT" || error.code === "ENOTDIR")) return 0;
    throw error;
  }
  for (const name of entries) {
    await io.rm(path.join(target, name), { recursive: true, force: true });
  }
  return entries.length;
}

/** Распаковывает расширение из CRX в заранее очищенную папку. */
export async function unpackCrx({ crxPath, targetDir, io, onLog = () => {}, preserve = [] }) {
  const target = await assertSafeUnpackTarget(targetDir, io, crxPath);
  // Сначала читаем и разбираем CRX: после очистки папки архив может исчезнуть.
  const crx = await io.readFile(crxPath);
  const zip = readCrxZip(crx);
  const kept = [];
  for (const rel of preserve) {
    try {
      kept.push({ rel, data: await io.readFile(path.join(target, rel)) });
    } catch (error) {
      if (!error || (error.code !== "ENOENT" && error.code !== "ENOTDIR")) throw error;
    }
  }
  const removed = await clearTargetDir(target, io);
  if (removed > 0) await onLog(`Папка распаковки очищена, удалено объектов: ${removed}`);
  const result = await extractArchive({ buffer: zip, targetDir: target, format: "zip", io });
  for (const item of kept) {
    const file = path.join(target, item.rel);
    await io.mkdir(path.dirname(file), { recursive: true });
    await io.writeFile(file, item.data);
  }
  if (kept.length) await onLog(`Сохранено при обновлении: ${kept.map((item) => item.rel).join(", ")}`);
  const count = Array.isArray(result?.files) ? result.files.length : 0;
  await onLog(`Распаковано файлов из CRX: ${count}`);
  return result;
}
