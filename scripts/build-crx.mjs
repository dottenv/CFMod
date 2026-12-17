/**
 * Сборка и подпись CRX3 для расширения CFMod.
 *
 * Использование:
 *   node scripts/build-crx.mjs [--source extension] [--out crmfix-extension.crx] [--key extension-signing-key.pem]
 *
 * Ключ создаётся при первом запуске и переиспользуется дальше: смена ключа меняет
 * идентификатор расширения. Готовый файл проверяется распаковкой через installer/lib/archive.js.
 */
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const options = {
    source: path.join(root, "extension"),
    out: path.join(root, "crmfix-extension.crx"),
    key: path.join(root, "extension-signing-key.pem"),
    keyOut: path.join(root, "extension-signing-key.pub")
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = argv[i + 1];
    if (arg === "--source" && value) { options.source = path.resolve(value); i += 1; }
    else if (arg === "--out" && value) { options.out = path.resolve(value); i += 1; }
    else if (arg === "--key" && value) { options.key = path.resolve(value); i += 1; }
  }
  return options;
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
  for (let i = 0; i < buffer.length; i += 1) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, day };
}

function u16(value) {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(value & 0xffff, 0);
  return b;
}

function u32(value) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(value >>> 0, 0);
  return b;
}

/**
 * Что не попадает в CRX: dev-инструменты и зависимости репозитория.
 * ESLint живёт в extension/node_modules — без этого фильтра архив
 * разрастался с 0,8 до 3,9 МБ (1436 файлов вместо 208).
 */
const EXCLUDED_DIRS = new Set(["node_modules", ".git"]);
const EXCLUDED_FILES = new Set(["package-lock.json", "eslint.config.mjs", "eslint.config.js"]);

async function walk(dir, base = dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (EXCLUDED_DIRS.has(entry.name) || EXCLUDED_FILES.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(full, base)));
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

function zipName(full, base) {
  return path.relative(base, full).split(path.sep).join("/");
}

function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const compressed = deflateRawSync(entry.data, { level: 9 });
    const checksum = crc32(entry.data);
    const { time, day } = dosDateTime(entry.mtime);

    const local = Buffer.concat([
      u32(0x04034b50),
      u16(20),
      u16(0x0800),
      u16(8),
      u16(time),
      u16(day),
      u32(checksum),
      u32(compressed.length),
      u32(entry.data.length),
      u16(name.length),
      u16(0),
      name,
      compressed
    ]);
    localParts.push(local);

    centralParts.push(Buffer.concat([
      u32(0x02014b50),
      u16(20),
      u16(20),
      u16(0x0800),
      u16(8),
      u16(time),
      u16(day),
      u32(checksum),
      u32(compressed.length),
      u32(entry.data.length),
      u16(name.length),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(0),
      u32(offset),
      name
    ]));

    offset += local.length;
  }

  const central = Buffer.concat(centralParts);
  const eocd = Buffer.concat([
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(entries.length),
    u16(entries.length),
    u32(central.length),
    u32(offset),
    u16(0)
  ]);

  return Buffer.concat([...localParts, central, eocd]);
}

function varint(value) {
  const bytes = [];
  let n = value;
  do {
    let byte = n & 0x7f;
    n >>>= 7;
    if (n) byte |= 0x80;
    bytes.push(byte);
  } while (n);
  return Buffer.from(bytes);
}

function field(tag, payload) {
  return Buffer.concat([varint((tag << 3) | 2), varint(payload.length), payload]);
}

async function loadOrCreateKey(keyPath) {
  try {
    return await fs.readFile(keyPath, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" }
  });
  await fs.writeFile(keyPath, privateKey, { mode: 0o600 });
  return privateKey;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const privateKeyPem = await loadOrCreateKey(options.key);
  const { createPrivateKey, createPublicKey } = await import("node:crypto");
  const privateKey = createPrivateKey(privateKeyPem);
  const publicKeyDer = createPublicKey(privateKey).export({ type: "spki", format: "der" });
  const publicKeyPem = createPublicKey(privateKey).export({ type: "spki", format: "pem" });

  await fs.writeFile(options.keyOut, publicKeyPem, "utf8");

  const files = await walk(options.source);
  const entries = [];
  for (const file of files) {
    const stat = await fs.stat(file);
    entries.push({ name: zipName(file, options.source), data: await fs.readFile(file), mtime: stat.mtime });
  }
  const zip = buildZip(entries);

  const crxId = createHash("sha256").update(publicKeyDer).digest().subarray(0, 16);
  const signedHeaderData = field(1, crxId);
  const signature = sign("sha256", Buffer.concat([
    Buffer.from("CRX3 SignedData\x00", "binary"),
    u32(signedHeaderData.length),
    signedHeaderData,
    zip
  ]), privateKey);

  const proof = Buffer.concat([field(1, publicKeyDer), field(2, signature)]);
  const header = Buffer.concat([field(2, proof), field(10000, signedHeaderData)]);

  const crx = Buffer.concat([
    Buffer.from("Cr24", "ascii"),
    u32(3),
    u32(header.length),
    header,
    zip
  ]);
  await fs.writeFile(options.out, crx);

  const id = [...crxId].map((b) => b.toString(16).padStart(2, "0")).join("");
  process.stdout.write([
    `Файлов: ${entries.length}`,
    `ZIP: ${zip.length} байт`,
    `CRX: ${crx.length} байт, заголовок ${header.length} байт`,
    `Ключ: ${path.relative(root, options.key)}`,
    `ID расширения: ${id}`,
    `Записано: ${path.relative(root, options.out)}`
  ].join("\n") + "\n");
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
