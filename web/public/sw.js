/* CFMod service worker: версионированный, network-first для навигации и
   stale-while-revalidate для статики. /api/**, /auth/** и /api/stream не кэшируются. */

const CACHE_VERSION = "cfmod-v2";
const SHELL_CACHE = `${CACHE_VERSION}-shell`;
const STATIC_CACHE = `${CACHE_VERSION}-static`;
const CURRENT_CACHES = new Set([SHELL_CACHE, STATIC_CACHE]);
const PRECACHE_URLS = [
  "/",
  "/index.html",
  "/manifest.webmanifest",
  "/icon.svg",
  "/icon-192.png",
  "/icon-512.png",
  "/apple-touch-icon.svg",
  "/apple-touch-icon.png",
  "/favicon.svg"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(STATIC_CACHE);
      await Promise.allSettled(PRECACHE_URLS.map((url) => cache.add(url)));
      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith("cfmod-") && !CURRENT_CACHES.has(key))
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

function isExcludedFromCache(pathname) {
  return (
    pathname === "/api/stream" ||
    pathname.startsWith("/api/") ||
    pathname === "/auth" ||
    pathname.startsWith("/auth/")
  );
}

async function networkFirstNavigation(request) {
  const cache = await caches.open(SHELL_CACHE);

  try {
    const response = await fetch(request);
    if (response && response.ok && response.type === "basic") {
      await cache.put(request, response.clone());
    }
    return response;
  } catch {
    const cached =
      (await cache.match(request)) ||
      (await cache.match("/")) ||
      (await cache.match("/index.html"));
    if (cached) return cached;

    const staticCache = await caches.open(STATIC_CACHE);
    return (
      (await staticCache.match("/index.html")) ||
      (await staticCache.match("/")) ||
      Response.error()
    );
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (isExcludedFromCache(url.pathname)) return;

  if (request.mode === "navigate") {
    event.respondWith(networkFirstNavigation(request));
    return;
  }

  const revalidate = (async () => {
    try {
      const response = await fetch(request);
      if (response && response.ok && response.type === "basic") {
        const cache = await caches.open(STATIC_CACHE);
        await cache.put(request, response.clone());
      }
      return response;
    } catch {
      return null;
    }
  })();

  event.waitUntil(revalidate.then(() => undefined));
  event.respondWith(
    caches.open(STATIC_CACHE).then(async (cache) => {
      const cached = await cache.match(request);
      if (cached) return cached;
      return (await revalidate) || Response.error();
    })
  );
});

/** Web Push: сервер шлёт шифрованный JSON показать системное уведомление. */
self.addEventListener("push", (event) => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json();
    } catch {
      payload = { body: event.data.text() };
    }
  }
  const title = String(payload.title || "CFMod").slice(0, 200);
  const url = String(payload.url || "/");
  event.waitUntil(
    self.registration.showNotification(title, {
      body: String(payload.body || "").slice(0, 500),
      icon: "/icon-192.png",
      badge: "/favicon.svg",
      tag: String(payload.tag || "cfmod"),
      renotify: true,
      data: { url, taskId: payload.taskId || "" }
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const raw = String(event.notification.data?.url || "/");
  const target = new URL(raw, self.location.origin);
  if (target.origin !== self.location.origin) target.pathname = "/";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (list) => {
      const found = list.find((client) => client.url === target.href);
      if (found) return found.focus();
      return self.clients.openWindow(target.href);
    })
  );
});
