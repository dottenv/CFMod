/** Точка входа: `npm run start` / `npm run dev` в cfmod-local. */
import { fileURLToPath } from "node:url";
import { config } from "./config.js";
import { createLocalServer } from "./server.js";
import { createWebHost } from "./web-host.js";

export { createLocalServer, createWebHost, config };

const isEntry = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isEntry) {
  const api = await createLocalServer({ config });
  // Аккаунты создаются сервером: одна и та же проверка cookie для API и статики.
  const web = createWebHost({ isAuthorized: (req) => api.accounts.isAuthorized(req) });

  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    await Promise.allSettled([api.stop(), web.stop()]);
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  try {
    await api.start();
    await web.start();
  } catch (error) {
    await Promise.allSettled([api.stop(), web.stop()]);
    throw error;
  }
  process.stdout.write(`cfmod-local API listening on ${config.host}:${config.port}\n`);
  process.stdout.write(`cfmod-local web listening on ${web.webUrl.host}\n`);
}
