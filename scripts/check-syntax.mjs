/** Проверка синтаксиса исходников и тестов cfmod-local через node --check. */
import { spawnSync } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function collect(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const result = [];
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === "data") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) result.push(...(await collect(full)));
    else if (entry.name.endsWith(".js") || entry.name.endsWith(".mjs")) result.push(full);
  }
  return result;
}

const files = [
  ...(await collect(path.join(root, "src"))),
  ...(await collect(path.join(root, "test"))),
  ...(await collect(path.join(root, "installer"))),
  ...(await collect(path.join(root, "test-installer")))
];
let failed = 0;
for (const file of files) {
  const result = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
  if (result.status !== 0) {
    failed += 1;
    process.stdout.write(`${path.relative(root, file)}: ${result.stderr.trim()}\n`);
  }
}
process.stdout.write(`Проверено файлов: ${files.length}, ошибок: ${failed}\n`);
process.exitCode = failed ? 1 : 0;
