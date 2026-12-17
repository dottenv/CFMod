/**
 * Минимальный безопасный ZIP-читатель без тяжёлых зависимостей.
 * Поддерживаются store/deflate, whitelist путей, запрет traversal, лимиты и CRC32.
 */
import { inflateRawSync } from "node:zlib";

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let value = n;
    for (let k = 0; k < 8; k += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[n] = value >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let value = 0xffffffff;
  for (const byte of buffer) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function checkRange(buffer, offset, length) {
  if (offset < 0 || length < 0 || offset + length > buffer.length) {
    throw new Error("invalid-zip");
  }
}

function findEocd(buffer) {
  const start = Math.max(0, buffer.length - 66_000);
  for (let offset = buffer.length - 22; offset >= start; offset -= 1) {
    if (buffer.readUInt32LE(offset) === SIG_EOCD) return offset;
  }
  throw new Error("invalid-zip");
}

function safeName(rawName) {
  if (typeof rawName !== "string" || !rawName) return null;
  if (rawName.includes("\\") || rawName.startsWith("/") || /^[A-Za-z]:/.test(rawName)) return null;
  const parts = rawName.split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || part.includes("\u0000"))) {
    return null;
  }
  return parts.join("/");
}

/**
 * @returns {Map<string, Buffer>} путь → содержимое файла
 */
export function extractZip(buffer, allowedFiles, options = {}) {
  const source = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const maxFileBytes = options.maxFileBytes ?? 25 * 1024 * 1024;
  const maxTotalBytes = options.maxTotalBytes ?? 200 * 1024 * 1024;
  const maxEntries = options.maxEntries ?? 500;
  const allowed = new Set(
    (Array.isArray(allowedFiles) ? allowedFiles : [])
      .map(safeName)
      .filter((name) => typeof name === "string")
  );

  const eocd = findEocd(source);
  checkRange(source, eocd, 22);
  const entries = source.readUInt16LE(eocd + 10);
  const centralOffset = source.readUInt32LE(eocd + 16);
  if (entries > maxEntries) throw new Error("zip-too-many-entries");

  const result = new Map();
  let total = 0;
  let cursor = centralOffset;

  for (let index = 0; index < entries; index += 1) {
    checkRange(source, cursor, 46);
    if (source.readUInt32LE(cursor) !== SIG_CENTRAL) throw new Error("invalid-zip");
    const method = source.readUInt16LE(cursor + 10);
    const crc = source.readUInt32LE(cursor + 16);
    const compressedSize = source.readUInt32LE(cursor + 20);
    const uncompressedSize = source.readUInt32LE(cursor + 24);
    const nameLength = source.readUInt16LE(cursor + 28);
    const extraLength = source.readUInt16LE(cursor + 30);
    const commentLength = source.readUInt16LE(cursor + 32);
    const localOffset = source.readUInt32LE(cursor + 42);
    checkRange(source, cursor + 46, nameLength);
    const rawName = source.toString("utf8", cursor + 46, cursor + 46 + nameLength);
    const name = safeName(rawName);
    cursor += 46 + nameLength + extraLength + commentLength;

    if (!name) throw new Error("zip-unsafe-path");
    const isDirectory = rawName.endsWith("/");
    if (isDirectory) continue;
    if (!allowed.has(name)) throw new Error("zip-file-not-allowed");
    if (result.has(name)) throw new Error("zip-duplicate-file");
    if (uncompressedSize > maxFileBytes) throw new Error("zip-file-too-large");
    total += uncompressedSize;
    if (total > maxTotalBytes) throw new Error("zip-too-large");

    checkRange(source, localOffset, 30);
    if (source.readUInt32LE(localOffset) !== SIG_LOCAL) throw new Error("invalid-zip");
    const localNameLength = source.readUInt16LE(localOffset + 26);
    const localExtraLength = source.readUInt16LE(localOffset + 28);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    checkRange(source, dataOffset, compressedSize);
    const compressed = source.subarray(dataOffset, dataOffset + compressedSize);

    let content;
    if (method === 0) {
      content = compressed;
    } else if (method === 8) {
      content = inflateRawSync(compressed, { maxOutputLength: maxFileBytes });
    } else {
      throw new Error("zip-unsupported-method");
    }
    if (content.length !== uncompressedSize || crc32(content) !== crc) {
      throw new Error("zip-crc-mismatch");
    }
    result.set(name, Buffer.from(content));
  }
  return result;
}

/** Тестовый помощник: минимальный ZIP без сжатия для моков обновления. */
export function createTestZip(files) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBuffer = Buffer.from(name, "utf8");
    const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content));
    const local = Buffer.alloc(30);
    local.writeUInt32LE(SIG_LOCAL, 0);
    local.writeUInt16LE(0, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    chunks.push(local, nameBuffer, data);

    const header = Buffer.alloc(46);
    header.writeUInt32LE(SIG_CENTRAL, 0);
    header.writeUInt16LE(0, 4);
    header.writeUInt16LE(0, 6);
    header.writeUInt16LE(0, 8);
    header.writeUInt16LE(0, 10);
    header.writeUInt32LE(crc32(data), 16);
    header.writeUInt32LE(data.length, 20);
    header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(nameBuffer.length, 28);
    header.writeUInt32LE(offset, 42);
    central.push(header, nameBuffer);
    offset += local.length + nameBuffer.length + data.length;
  }
  const centralBuffer = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(SIG_EOCD, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(centralBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuffer, eocd]);
}
