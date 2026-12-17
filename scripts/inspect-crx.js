import { readFileSync } from "node:fs";

const file = process.argv[2];
const raw = readFileSync(file);
if (raw.subarray(0, 4).toString("ascii") !== "Cr24") throw new Error("not crx");
const version = raw.readUInt32LE(4);
console.log("version", version);
const headerLen = raw.readUInt32LE(8);
console.log("headerLen", headerLen, "fileLen", raw.length);
const header = raw.subarray(12, 12 + headerLen);

function readVarint(buf, offset) {
  let result = 0n;
  let shift = 0n;
  for (let i = offset; i < buf.length; i += 1) {
    const byte = buf[i];
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: Number(result), next: i + 1 };
    shift += 7n;
  }
  throw new Error("varint");
}

function parse(buf) {
  const out = [];
  let i = 0;
  while (i < buf.length) {
    const key = readVarint(buf, i);
    i = key.next;
    const field = key.value >> 3;
    const wire = key.value & 7;
    if (wire === 2) {
      const len = readVarint(buf, i);
      i = len.next;
      out.push({ field, wire, bytes: buf.subarray(i, i + len.value) });
      i += len.value;
    } else if (wire === 0) {
      const v = readVarint(buf, i);
      i = v.next;
      out.push({ field, wire, value: v.value });
    } else {
      throw new Error(`wire ${wire} at ${i}`);
    }
  }
  return out;
}

const fields = parse(header);
console.log(fields.map((f) => ({ field: f.field, wire: f.wire, len: f.bytes ? f.bytes.length : f.value })));
for (const f of fields) {
  if (f.field === 2 || f.field === 3) {
    const proof = parse(f.bytes);
    console.log("proof", f.field, proof.map((p) => ({ field: p.field, len: p.bytes ? p.bytes.length : p.value })));
    for (const p of proof) {
      if (p.bytes && p.bytes.length < 64) console.log("  bytes", p.bytes.toString("hex").slice(0, 80));
    }
  }
  if (f.field === 10000) {
    const signed = parse(f.bytes);
    console.log("signedHeader", signed.map((p) => ({ field: p.field, wire: p.wire, len: p.bytes ? p.bytes.length : p.value })));
    for (const p of signed) {
      if (p.field === 2) {
        const proof = parse(p.bytes);
        console.log("  signed proof", proof.map((x) => ({ field: x.field, len: x.bytes ? x.bytes.length : x.value })));
      }
    }
  }
}
