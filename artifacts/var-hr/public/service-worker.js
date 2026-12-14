const basePath = new URL("./", self.location.href).pathname;
// Bump the shell cache so existing installs fetch the offline-auth bootstrap.
const SHELL_CACHE = "var-hr-shell-v46";
const PRIVATE_API_CACHE = "var-hr-private-api-v4";
const CORE_SHELL_ASSETS = [
  basePath,
  `${basePath}index.html`,
  `${basePath}offline-auth.js`,
];
const OPTIONAL_SHELL_ASSETS = [
  `${basePath}manifest.webmanifest`,
  `${basePath}favicon.svg`,
  `${basePath}icons/icon-180.png`,
  `${basePath}icons/icon-192.png`,
  `${basePath}icons/icon-512.png`,
  `${basePath}var-hr-intro.mp4`,
];

function resolveNotificationUrl(value) {
  if (typeof value !== "string" || value.length === 0) {
    return new URL(basePath, self.location.origin).href;
  }

  if (value.startsWith("http://") || value.startsWith("https://")) return value;

  let relativePath = value;
  while (relativePath.startsWith("/")) relativePath = relativePath.slice(1);
  return new URL(relativePath, new URL(basePath, self.location.origin)).href;
}
async function notifyClients(message) {
  const clients = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  clients.forEach((client) => client.postMessage(message));
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(async (cache) => {
      // The HTML and offline-auth bootstrap are essential: without the
      // bootstrap, the cached app cannot restore its locally saved account.
      await cache.addAll(CORE_SHELL_ASSETS);

      // The HTML shell alone is not enough: after a cold offline launch the
      // browser must also have the compiled React entry point and its chunks.
      // Vite emits a manifest containing every static and lazy-loaded bundle.
      try {
        const manifestUrl = new URL(`${basePath}.vite/manifest.json`, self.location.origin);
        const manifestResponse = await fetch(manifestUrl, { cache: "reload" });
        if (manifestResponse.ok) {
          const manifest = await manifestResponse.json();
          const bundleFiles = [
            ...new Set(
              Object.values(manifest).flatMap((entry) => [
                entry.file,
                ...(Array.isArray(entry.css) ? entry.css : []),
              ]).filter((file) => typeof file === "string" && /\.(js|css)$/.test(file)),
            ),
          ];
          await Promise.all(
            bundleFiles.map(async (file) => {
              const assetUrl = new URL(file, new URL(basePath, self.location.origin));
              try {
                const response = await fetch(assetUrl, { cache: "reload" });
                if (response.ok) await cache.put(assetUrl.href, response);
              } catch {
                // Keep the worker install alive; successful bundles are retained.
              }
            }),
          );
        }
      } catch {
        // A missing manifest must not block the normal online application.
      }

      // Optional branding/media assets must not prevent offline sign-in.
      await Promise.all(
        OPTIONAL_SHELL_ASSETS.map(async (asset) => {
          try {
            const response = await fetch(asset, { cache: "reload" });
            if (response.ok) await cache.put(asset, response);
          } catch {
            // Keep installing even if an optional asset is unavailable.
          }
        }),
      );
    }),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (key) =>
                (key.startsWith("var-hr-shell-") && key !== SHELL_CACHE) ||
                (key.startsWith("var-hr-private-api-") && key !== PRIVATE_API_CACHE) ||
                key === "var-hr-private-workspace-v1",
            )
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);

  if (
    request.method !== "GET" ||
    url.origin !== self.location.origin ||
    url.pathname.endsWith("/service-worker.js")
  ) {
    return;
  }

  // Auth endpoints remain network-only; offline-auth.js handles the limited
  // cached profile fallback. Other GET APIs use network-first caching so pages
  // can show their last successfully loaded data when the device is offline.
  if (url.pathname.startsWith(`${basePath}api/`)) {
    if (url.pathname.startsWith(`${basePath}api/auth/`)) return;

    event.respondWith(
      fetch(request)
        .then(async (response) => {
          const contentType = response.headers.get("content-type") || "";
          if (response.status === 200 && contentType.toLowerCase().includes("json")) {
            // Cache by URL rather than the original Request. API responses may
            // carry Vary headers (for example Cookie or Authorization) that
            // make Cache.match fail when browser-managed headers are absent
            // from a later offline request. Strip Vary from the stored copy.
            try {
              const cache = await caches.open(PRIVATE_API_CACHE);
              const cachedResponse = response.clone();
              const headers = new Headers(cachedResponse.headers);
              headers.delete("vary");
              headers.delete("set-cookie");
              headers.delete("set-cookie2");
              headers.delete("content-length");
              const cacheable = new Response(cachedResponse.body, {
                status: cachedResponse.status,
                statusText: cachedResponse.statusText,
                headers,
              });
              await cache.put(url.href, cacheable);
            } catch {
              // A cache write failure must never turn a successful online API
              // response into an application error.
            }
          }
          return response;
        })
        .catch(async () => {
          try {
            const cache = await caches.open(PRIVATE_API_CACHE);
            return (await cache.match(url.href)) || Response.error();
          } catch {
            return Response.error();
          }
        }),
    );
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          void caches.open(SHELL_CACHE).then((cache) => cache.put(basePath, copy));
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(SHELL_CACHE);
          return (
            (await cache.match(basePath)) ||
            (await cache.match(`${basePath}index.html`)) ||
            Response.error()
          );
        }),
    );
    return;
  }

  if (["script", "style", "font", "image", "video", "audio"].includes(request.destination)) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (response.ok) {
            const copy = response.clone();
            void caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        });
      }),
    );
  }
});

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { body: event.data ? event.data.text() : "" };
  }

  const title =
    typeof payload.title === "string" && payload.title
      ? payload.title
      : "VAR.HR update";
  const body =
    typeof payload.body === "string"
      ? payload.body
      : typeof payload.message === "string"
        ? payload.message
        : "You have a new notification.";
  const data = payload.data && typeof payload.data === "object" ? payload.data : {};
  const notificationId =
    typeof payload.id === "string"
      ? payload.id
      : typeof data.notificationId === "string"
        ? data.notificationId
        : undefined;
  const targetUrl = resolveNotificationUrl(
    typeof data.url === "string" ? data.url : basePath,
  );

  const options = {
    body,
    data: { ...data, notificationId, url: targetUrl },
    tag: typeof payload.tag === "string" ? payload.tag : "var-hr-notification",
    renotify: true,
  };
  if (typeof payload.icon === "string") options.icon = resolveNotificationUrl(payload.icon);
  if (typeof payload.badge === "string") options.badge = resolveNotificationUrl(payload.badge);

  event.waitUntil(
    Promise.all([
      self.registration.showNotification(title, options),
      notifyClients({ type: "NEW_NOTIFICATION", notificationId }),
    ]),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = resolveNotificationUrl(event.notification.data?.url);

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      const matchingClient = clients.find((client) => client.url === targetUrl);
      if (matchingClient && "focus" in matchingClient) return matchingClient.focus();
      if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
      return undefined;
    }),
  );
});

self.addEventListener("notificationclose", (event) => {
  const notificationId = event.notification.data?.notificationId;
  event.waitUntil(
    notifyClients({ type: "NOTIFICATION_CLOSED", notificationId }),
  );
});

self.addEventListener("message", (event) => {
  if (
    event.data?.type === "CLEAR_PRIVATE_API_CACHE" ||
    event.data?.type === "CLEAR_OFFLINE_WORKSPACE"
  ) {
    event.waitUntil(
      Promise.all([
        caches.delete(PRIVATE_API_CACHE),
        caches.delete("var-hr-private-api-v3"),
        caches.delete("var-hr-private-api-v2"),
        caches.delete("var-hr-private-workspace-v1"),
      ]),
    );
  }
});
