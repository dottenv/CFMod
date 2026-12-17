#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, printHelp } from "./lib/args.js";
import { runInstall } from "./lib/install.js";
import { redact } from "./lib/io.js";

/** Точка входа установщика: 0 — успех, 1 — ошибка или отмена. */
export async function main(argv = process.argv.slice(2)) {
  try {
    const options = parseArgs(argv);
    if (options.help) {
      printHelp();
      return 0;
    }
    const result = await runInstall(options);
    return result?.code === 0 ? 0 : 1;
  } catch (error) {
    process.stderr.write(`Ошибка установки: ${redact(error?.message ?? String(error))}\n`);
    return 1;
  }
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath && invokedPath === fileURLToPath(import.meta.url)) {
  main().then((code) => {
    process.exitCode = code;
  });
}
