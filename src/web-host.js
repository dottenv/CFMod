/**
 * Автономный веб-сервер cfmod-local: статика web/dist и потоковый прокси /api.
 * Адреса берутся только из локальных констант; внешние зависимости не используются.
 */
import http from "node:http";
import https from "node:https";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ENDPOINTS } from "./constants.js";
import { isLocalHostHeader } from "./util.js";

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade"
]);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm"
};

function contentType(file) {
  return MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
}

function cleanHeaders(headers) {
  const result = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || HOP_BY_HOP.has(name.toLowerCase())) continue;
    result[name] = value;
  }
  return result;
}

function sendError(res, status, message) {
  if (res.headersSent || res.writableEnded) return;
  const body = JSON.stringify({ ok: false, error: message });
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body)
  });
  res.end(body);
}

/**
 * Без сессии навигация уходит на страницу входа SPA. Ответ остаётся редиректом,
 * а не HTML-заглушкой: экран входа живёт в веб-клиенте и знает про аккаунты.
 */
function sendLoginRequired(res) {
  if (res.headersSent || res.writableEnded) return;
  res.writeHead(302, {
    Location: "/login",
    "Cache-Control": "no-store",
    "Content-Length": 0
  });
  res.end();
}

/**
 * Гейтим только навигацию: корень, index.html и SPA-fallback без расширения файла.
 * /auth, манифест, service worker, иконки, ассеты и /api/* остаются публичными.
 */
function staticNeedsAuth(pathname) {
  const clean = pathname.replace(/\/+$/, "") || "/";
  if (clean === "/auth" || clean === "/login") return false;
  if (clean === "/" || clean === "/index.html") return true;
  return !path.extname(pathname);
}

/** Возвращает абсолютный путь только внутри root; любая попытка выхода отвергается. */
function safeResolve(root, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("\u0000") || decoded.includes("\\")) return null;
  const segments = decoded.split("/");
  if (segments.some((segment) => segment === "." || segment === "..")) return null;
  const full = path.resolve(root, segments.filter(Boolean).join("/"));
  const relative = path.relative(root, full);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
  return full;
}

export function createWebHost(options = {}) {
  const webUrl = new URL(ENDPOINTS.localWeb);
  const apiUrl = new URL(options.apiBaseUrl ?? ENDPOINTS.localApi);
  const root = path.resolve(
    options.root ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "web", "dist")
  );
  const host = options.host ?? webUrl.hostname;
  const port = options.port ?? (Number(webUrl.port) || (webUrl.protocol === "https:" ? 443 : 80));
  const logger = options.logger ?? (() => {});
  const isAuthorized = options.isAuthorized ?? null;

  async function serveStatic(req, res, pathname) {
    try {
      const rootStat = await fs.stat(root);
      if (!rootStat.isDirectory()) throw new Error("not-directory");
    } catch {
      sendError(res, 503, "Статика веб-клиента отсутствует: соберите web/dist");
      return;
    }

    const resolved = safeResolve(root, pathname);
    if (!resolved) {
      sendError(res, 403, "Недопустимый путь");
      return;
    }

    let full = resolved;
    let stat = null;
    try {
      stat = await fs.stat(full);
    } catch {
      stat = null;
    }
    if (stat?.isDirectory()) {
      full = path.join(full, "index.html");
      try {
        stat = await fs.stat(full);
      } catch {
        stat = null;
      }
    }
    // SPA-маршруты без расширения файла отдают index.html; отсутствующие ассеты — 404.
    if (!stat?.isFile() && !path.extname(pathname)) {
      full = path.join(root, "index.html");
      try {
        stat = await fs.stat(full);
      } catch {
        stat = null;
      }
    }
    if (!stat?.isFile()) {
      sendError(res, 404, "Файл не найден");
      return;
    }

    const name = path.basename(full);
    const noCache = name === "index.html" || name === "sw.js" || name.endsWith(".webmanifest");
    res.writeHead(200, {
      "Content-Type": contentType(full),
      "Content-Length": stat.size,
      "Cache-Control": noCache ? "no-cache" : "public, max-age=3600",
      ...(name === "sw.js" ? { "Service-Worker-Allowed": "/" } : {})
    });
    const stream = createReadStream(full);
    stream.on("error", () => {
      if (res.headersSent) res.destroy();
      else sendError(res, 500, "Не удалось прочитать файл");
    });
    stream.pipe(res);
  }

  /** Прокси без буферизации: тела и SSE-поток передаются напрямую. */
  function proxy(req, res, targetPath) {
    const transport = apiUrl.protocol === "https:" ? https : http;
    const headers = cleanHeaders(req.headers);
    headers.host = apiUrl.host;
    // Публичный туннель приходит с нелокальным Host: local API должен поставить Secure cookie.
    if (!isLocalHostHeader(req.headers.host)) headers["x-forwarded-proto"] = "https";

    const upstream = transport.request(
      {
        protocol: apiUrl.protocol,
        hostname: apiUrl.hostname,
        port: apiUrl.port || undefined,
        method: req.method,
        path: targetPath,
        headers
      },
      (proxyRes) => {
        if (res.writableEnded) {
          proxyRes.resume();
          return;
        }
        res.writeHead(proxyRes.statusCode || 502, cleanHeaders(proxyRes.headers));
        proxyRes.on("error", () => res.destroy());
        proxyRes.pipe(res);
      }
    );

    upstream.on("error", () => {
      if (!res.headersSent) sendError(res, 502, "Локальный API недоступен");
      else res.destroy();
    });
    req.on("aborted", () => upstream.destroy());
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  }

  async function handle(req, res) {
    // URL() нормализует закодированные сегменты ({%2e%2e}), поэтому путь берём как есть.
    const raw = req.url || "/";
    const withoutHash = raw.split("#", 1)[0];
    const queryIndex = withoutHash.indexOf("?");
    const pathname = queryIndex === -1 ? withoutHash : withoutHash.slice(0, queryIndex);
    const search = queryIndex === -1 ? "" : withoutHash.slice(queryIndex);
    const safePath = pathname.startsWith("/") ? pathname : `/${pathname}`;

    if (safePath === "/api" || safePath.startsWith("/api/")) {
      // Подтверждать код может только локальный процесс: туннель не проксирует confirm.
      if (safePath === "/api/auth/qr/confirm" && !isLocalHostHeader(req.headers.host)) {
        req.resume();
        sendError(res, 403, "Подтверждение разрешено только локально");
        return;
      }
      proxy(req, res, safePath + search);
      return;
    }
    if (staticNeedsAuth(safePath)) {
      let authorized = false;
      try {
        authorized = typeof isAuthorized === "function" && Boolean(await isAuthorized(req));
      } catch {
        authorized = false; // ошибка проверки не должна пускать внутрь
      }
      if (!authorized) {
        req.resume();
        sendLoginRequired(res);
        return;
      }
    }
    await serveStatic(req, res, safePath);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => sendError(res, 500, "Внутренняя ошибка веб-сервера"));
  });

  async function start() {
    if (server.listening) return;
    await new Promise((resolve, reject) => {
      const onError = (error) => {
        server.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        server.off("error", onError);
        resolve();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port, host, () => {});
    });
    logger({ event: "web.start", status: 200 });
  }

  async function stop() {
    if (!server.listening) return;
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
    });
    logger({ event: "web.stop", status: 200 });
  }

  return { server, start, stop, root, webUrl, apiUrl };
}
