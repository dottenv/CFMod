/**
 * Проверка собранного CRX3: подпись, идентификатор, содержимое ZIP.
 *
 * Использование:
 *   node scripts/verify-crx.mjs [--crx crmfix-extension.crx] [--source extension]
 */
import { createHash, createPublicKey, verify } from "node:crypto";
import { promises as nodeFs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readCrxZip, extractArchive } from "../installer/lib/archive.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const options = {
    crx: path.join(root, "crmfix-extension.crx"),
    source: path.join(root, "extension")
  };
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i + 1];
    if (argv[i] === "--crx" && value) { options.crx = path.resolve(value); i += 1; }
    else if (argv[i] === "--source" && value) { options.source = path.resolve(value); i += 1; }
  }
  return options;
}

function readVarint(buf, offset) {
  let result = 0;
  let shift = 0;
  for (let i = offset; i < buf.length; i += 1) {
    const byte = buf[i];
    result += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) return { value: result, next: i + 1 };
    shift += 7;
  }
  throw new Error("Некорректный varint в заголовке CRX");
}

function parseFields(buf) {
  const fields = [];
  let i = 0;
  while (i < buf.length) {
    const key = readVarint(buf, i);
    i = key.next;
    const field = Math.floor(key.value / 8);
    const wire = key.value & 7;
    if (wire === 2) {
      const len = readVarint(buf, i);
      i = len.next;
      fields.push({ field, wire, bytes: buf.subarray(i, i + len.value) });
      i += len.value;
    } else if (wire === 0) {
      const value = readVarint(buf, i);
      i = value.next;
      fields.push({ field, wire, value: value.value });
    } else {
      throw new Error(`Неподдерживаемый wire type ${wire}`);
    }
  }
  return fields;
}

function u32(value) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(value >>> 0, 0);
  return b;
}

// Тот же список исключений, что в build-crx: dev-зависимости и линтер
// не являются частью расширения и не должны требовать себя в архиве.
const EXCLUDED_DIRS = new Set(["node_modules", ".git"]);
const EXCLUDED_FILES = new Set(["package-lock.json", "eslint.config.mjs", "eslint.config.js"]);

async function walk(dir, base = dir) {
  const entries = await nodeFs.readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (EXCLUDED_DIRS.has(entry.name) || EXCLUDED_FILES.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(full, base)));
    else if (entry.isFile()) files.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return files;
}

async function hashFiles(base) {
  const map = new Map();
  for (const name of await walk(base)) {
    map.set(name, createHash("sha256").update(await nodeFs.readFile(path.join(base, name))).digest("hex"));
  }
  return map;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const crx = await nodeFs.readFile(options.crx);
  if (crx.subarray(0, 4).toString("ascii") !== "Cr24") throw new Error("Нет сигнатуры Cr24");
  const version = crx.readUInt32LE(4);
  if (version !== 3) throw new Error(`Ожидался CRX3, получен ${version}`);
  const headerLen = crx.readUInt32LE(8);
  const header = crx.subarray(12, 12 + headerLen);
  const zip = crx.subarray(12 + headerLen);

  const fields = parseFields(header);
  const proofField = fields.find((item) => item.field === 2);
  const signedField = fields.find((item) => item.field === 10000);
  if (!proofField || !signedField) throw new Error("В заголовке нет proof или signed_header_data");
  const proof = parseFields(proofField.bytes);
  const publicKeyDer = proof.find((item) => item.field === 1)?.bytes;
  const signature = proof.find((item) => item.field === 2)?.bytes;
  if (!publicKeyDer || !signature) throw new Error("В proof нет ключа или подписи");

  const signedData = parseFields(signedField.bytes);
  const crxId = signedData.find((item) => item.field === 1)?.bytes;
  if (!crxId || crxId.length !== 16) throw new Error("Некорректный crx_id");

  const expectedId = createHash("sha256").update(publicKeyDer).digest().subarray(0, 16);
  if (!expectedId.equals(crxId)) throw new Error("crx_id не совпадает с SHA-256 открытого ключа");

  const ok = verify("sha256", Buffer.concat([
    Buffer.from("CRX3 SignedData\x00", "binary"),
    u32(signedField.bytes.length),
    signedField.bytes,
    zip
  ]), createPublicKey({ key: publicKeyDer, format: "der", type: "spki" }), signature);
  if (!ok) throw new Error("Подпись CRX3 неверна");

  const extractedZip = readCrxZip(crx);
  if (extractedZip.length !== zip.length) throw new Error("readCrxZip вернул другой объём");

  const target = await nodeFs.mkdtemp(path.join(os.tmpdir(), "cfmod-crx-"));
  try {
    await extractArchive({ buffer: extractedZip, targetDir: target, format: "zip", io: nodeFs });
    const shipped = await hashFiles(target);
    const source = await hashFiles(options.source);

    const missing = [...source.keys()].filter((name) => !shipped.has(name));
    const extra = [...shipped.keys()].filter((name) => !source.has(name));
    const changed = [...source.keys()].filter((name) => shipped.has(name) && shipped.get(name) !== source.get(name));
    if (missing.length || extra.length || changed.length) {
      throw new Error([
        missing.length ? `Нет в CRX: ${missing.slice(0, 5).join(", ")}` : "",
        extra.length ? `Лишнее в CRX: ${extra.slice(0, 5).join(", ")}` : "",
        changed.length ? `Отличается: ${changed.slice(0, 5).join(", ")}` : ""
      ].filter(Boolean).join("; "));
    }

    const manifest = JSON.parse(await nodeFs.readFile(path.join(target, "manifest.json"), "utf8"));
    const sourceManifest = JSON.parse(await nodeFs.readFile(path.join(options.source, "manifest.json"), "utf8"));
    if (manifest.version !== sourceManifest.version) {
      throw new Error(`Версия манифеста ${manifest.version} не совпадает с исходником ${sourceManifest.version}`);
    }

    const id = [...crxId].map((b) => b.toString(16).padStart(2, "0")).join("");
    process.stdout.write([
      "CRX3: подпись верна",
      `ID: ${id}`,
      `Файлов: ${shipped.size}`,
      `Версия манифеста: ${manifest.version}`,
      `Размер: ${crx.length} байт, ZIP: ${zip.length} байт`
    ].join("\n") + "\n");
  } finally {
    await nodeFs.rm(target, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
