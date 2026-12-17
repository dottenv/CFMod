import assert from "node:assert/strict";
import http from "node:http";
import { promises as fs } from "node:fs";
import path from "node:path";
import test from "node:test";
import { ENDPOINTS } from "../src/constants.js";
import { createWebHost } from "../src/web-host.js";
import { httpRequest, tempDir } from "./helpers.js";

const host = new URL(ENDPOINTS.localApi).hostname;

function webBase(web) {
  return `http://${host}:${web.server.address().port}`;
}

/** Отправляет путь как есть: fetch нормализует закодированные сегменты до отправки. */
function rawStatus(base, requestPath) {
  const url = new URL(base);
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: url.hostname, port: url.port, method: "GET", path: requestPath },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      }
    );
    req.on("error", reject);
    req.end();
  });
}

async function readChunk(reader, timeoutMs = 2000) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
  });
  try {
    return await Promise.race([reader.read(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

test("web-host: отсутствующая статика даёт 503 и не останавливает сервер", async (t) => {
  const dir = await tempDir(t);
  const web = createWebHost({
    root: path.join(dir, "dist"),
    host,
    port: 0,
    isAuthorized: async () => true
  });
  await web.start();
  t.after(() => web.stop());

  const first = await fetch(`${webBase(web)}/`);
  assert.equal(first.status, 503);
  assert.match((await first.json()).error, /Статика/);

  const second = await fetch(`${webBase(web)}/index.html`);
  assert.equal(second.status, 503);
});

test("web-host: статика, SPA-fallback и запрет выхода за каталог", async (t) => {
  const dir = await tempDir(t);
  const root = path.join(dir, "dist");
  await fs.mkdir(path.join(root, "assets"), { recursive: true });
  await fs.writeFile(path.join(root, "index.html"), "<html>ok</html>");
  await fs.writeFile(path.join(root, "assets", "app.js"), "console.log(1);");
  await fs.writeFile(path.join(dir, "secret.txt"), "секрет");

  const web = createWebHost({ root, host, port: 0, isAuthorized: async () => true });
  await web.start();
  t.after(() => web.stop());

  const index = await fetch(`${webBase(web)}/`);
  assert.equal(index.status, 200);
  assert.match(index.headers.get("content-type"), /text\/html/);
  assert.equal(await index.text(), "<html>ok</html>");

  const asset = await fetch(`${webBase(web)}/assets/app.js`);
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get("content-type"), /javascript/);
  assert.equal(await asset.text(), "console.log(1);");

  const fallback = await fetch(`${webBase(web)}/tasks/42`);
  assert.equal(fallback.status, 200);
  assert.equal(await fallback.text(), "<html>ok</html>");

  assert.equal(await rawStatus(webBase(web), "/%2e%2e/secret.txt"), 403);

  const missingAsset = await fetch(`${webBase(web)}/assets/missing.js`);
  assert.equal(missingAsset.status, 404);
});

test("web-host: /api проксирует метод, заголовки, тело и поток SSE", async (t) => {
  const api = http.createServer((req, res) => {
    if (req.url === "/api/stream") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      res.write('event: revision\ndata: {"revision":7}\n\n');
      req.on("close", () => res.end());
      return;
    }
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      res.writeHead(207, {
        "Content-Type": "application/json; charset=utf-8",
        "X-Forwarded-Method": req.method,
        "X-Forwarded-Header": String(req.headers["x-test"] || "")
      });
      res.end(JSON.stringify({ url: req.url, body: Buffer.concat(chunks).toString("utf8") }));
    });
  });
  await new Promise((resolve) => api.listen(0, host, resolve));

  const web = createWebHost({
    root: path.join(await tempDir(t), "dist"),
    host,
    port: 0,
    apiBaseUrl: `http://${host}:${api.address().port}`,
    isAuthorized: async () => true
  });
  await web.start();
  let controller = null;
  t.after(async () => {
    controller?.abort();
    await web.stop();
    await new Promise((resolve) => {
      api.close(resolve);
      api.closeAllConnections?.();
    });
  });

  const proxied = await fetch(`${webBase(web)}/api/echo?x=1`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-test": "ok" },
    body: JSON.stringify({ value: 42 })
  });
  assert.equal(proxied.status, 207);
  assert.equal(proxied.headers.get("x-forwarded-method"), "POST");
  assert.equal(proxied.headers.get("x-forwarded-header"), "ok");
  assert.deepEqual(await proxied.json(), { url: "/api/echo?x=1", body: '{"value":42}' });

  const emptyBody = await fetch(`${webBase(web)}/api/health`, { method: "DELETE" });
  assert.equal(emptyBody.status, 207);
  assert.equal(emptyBody.headers.get("x-forwarded-method"), "DELETE");
  assert.deepEqual(await emptyBody.json(), { url: "/api/health", body: "" });

  controller = new AbortController();
  const stream = await fetch(`${webBase(web)}/api/stream`, { signal: controller.signal });
  assert.equal(stream.status, 200);
  assert.match(stream.headers.get("content-type"), /text\/event-stream/);
  const reader = stream.body.getReader();
  try {
    const first = await readChunk(reader);
    assert.match(Buffer.from(first.value).toString("utf8"), /event: revision/);
  } finally {
    controller.abort();
    controller = null;
  }
});

test("web-host: x-forwarded-proto=https только для нелокального Host", async (t) => {
  const api = http.createServer((req, res) => {
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "X-Seen-Proto": String(req.headers["x-forwarded-proto"] ?? "")
    });
    res.end("{}");
  });
  await new Promise((resolve) => api.listen(0, host, resolve));

  const web = createWebHost({
    root: path.join(await tempDir(t), "dist"),
    host,
    port: 0,
    apiBaseUrl: `http://${host}:${api.address().port}`,
    isAuthorized: async () => true
  });
  await web.start();
  t.after(async () => {
    await web.stop();
    await new Promise((resolve) => {
      api.close(resolve);
      api.closeAllConnections?.();
    });
  });

  const base = webBase(web);
  assert.equal((await httpRequest(base, "/api/health")).headers["x-seen-proto"], "");
  assert.equal(
    (await httpRequest(base, "/api/health", { host: new URL(ENDPOINTS.localApi).host })).headers[
      "x-seen-proto"
    ],
    ""
  );
  assert.equal(
    (await httpRequest(base, "/api/health", { host: "localhost:9999" })).headers["x-seen-proto"],
    ""
  );
  assert.equal(
    (await httpRequest(base, "/api/health", { host: "public.example.test" })).headers[
      "x-seen-proto"
    ],
    "https"
  );

  // Публичный туннель не может подтвердить QR: запрос не уходит на локальный API.
  const publicConfirm = await httpRequest(base, "/api/auth/qr/confirm", {
    method: "POST",
    host: "public.example.test",
    body: { sessionId: "любой" }
  });
  assert.equal(publicConfirm.status, 403);
  assert.equal(publicConfirm.body.ok, false);

  const localConfirm = await httpRequest(base, "/api/auth/qr/confirm", {
    method: "POST",
    body: {}
  });
  assert.equal(localConfirm.status, 200);
});

test("web-host: без cookie навигация уходит на /login, /login открыт", async (t) => {
  const dir = await tempDir(t);
  const root = path.join(dir, "dist");
  await fs.mkdir(path.join(root, "assets"), { recursive: true });
  await fs.writeFile(path.join(root, "index.html"), "<html>index</html>");
  await fs.writeFile(path.join(root, "assets", "app.js"), "console.log(1);");
  await fs.writeFile(path.join(root, "manifest.webmanifest"), "{}");
  await fs.writeFile(path.join(root, "sw.js"), "self.postMessage(1);");
  await fs.writeFile(path.join(root, "icon.svg"), "<svg/>");

  const api = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end('{"ok":true}');
  });
  await new Promise((resolve) => api.listen(0, host, resolve));

  let authorized = false;
  const web = createWebHost({
    root,
    host,
    port: 0,
    apiBaseUrl: `http://${host}:${api.address().port}`,
    isAuthorized: async (req) => authorized || req.headers.cookie === "cfmod_session=ok"
  });
  await web.start();
  t.after(async () => {
    await web.stop();
    await new Promise((resolve) => {
      api.close(resolve);
      api.closeAllConnections?.();
    });
  });
  const base = webBase(web);

  for (const route of ["/", "/index.html", "/tasks/42", "/orders"]) {
    const response = await fetch(`${base}${route}`, { redirect: "manual" });
    assert.equal(response.status, 302, route);
    assert.equal(response.headers.get("location"), "/login", route);
  }
  const login = await fetch(`${base}/login`);
  assert.equal(login.status, 200);
  assert.match(await login.text(), /<html>index<\/html>/);
  for (const route of ["/auth", "/manifest.webmanifest", "/sw.js", "/icon.svg", "/assets/app.js"]) {
    assert.equal((await fetch(`${base}${route}`)).status, 200, route);
  }
  assert.equal((await fetch(`${base}/api/health`)).status, 200);

  // Функция получает запрос: валидная cookie пускает на те же страницы.
  assert.equal(
    (await fetch(`${base}/`, { headers: { cookie: "cfmod_session=ok" } })).status,
    200
  );
  authorized = true;
  assert.equal((await fetch(`${base}/`)).status, 200);
  assert.equal((await fetch(`${base}/tasks/42`)).status, 200);
});
