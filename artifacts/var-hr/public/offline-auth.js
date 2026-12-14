(() => {
  "use strict";

  // Stores only the last authenticated account profile, never a password or
  // the HttpOnly session token. It is used only to restore the UI after a
  // genuine network failure; the server remains authoritative whenever online.
  const CACHE_KEY = "varhr.offline-account.v1";
  const WORKSPACE_CACHE_KEY = "varhr.offline-workspace.v1";
  const PRIVATE_API_CACHE = "var-hr-private-api-v4";
  const PREVIOUS_PRIVATE_API_CACHES = ["var-hr-private-api-v3", "var-hr-private-api-v2"];
  const MAX_CACHE_AGE_MS = 30 * 24 * 60 * 60 * 1000;
  const nativeFetch = window.fetch.bind(window);

  const requestUrl = (input) => {
    const value = input instanceof Request ? input.url : String(input);
    return new URL(value, window.location.href);
  };

  const readCache = () => {
    try {
      const cached = JSON.parse(window.localStorage.getItem(CACHE_KEY) || "null");
      if (
        !cached ||
        !cached.user ||
        typeof cached.savedAt !== "number" ||
        Date.now() - cached.savedAt > MAX_CACHE_AGE_MS
      ) {
        window.localStorage.removeItem(CACHE_KEY);
        return null;
      }
      return cached.user;
    } catch {
      return null;
    }
  };

  const saveUser = (user) => {
    if (!user || typeof user.id !== "string" || user.active === false) return;
    try {
      window.localStorage.setItem(
        CACHE_KEY,
        JSON.stringify({ user, savedAt: Date.now() }),
      );
    } catch {
      // Private browsing or storage restrictions must not break online login.
    }
  };

  const clearWorkspace = () => {
    try {
      window.localStorage.removeItem(WORKSPACE_CACHE_KEY);
    } catch {
      // Ignore storage restrictions.
    }
    clearPrivateApiCache();
  };

  // API responses contain account- and company-specific data. Clear the
  // offline snapshot whenever the authenticated account changes or expires.
  const clearPrivateApiCache = () => {
    try {
      if ("caches" in window) {
        void Promise.all([
          window.caches.delete(PRIVATE_API_CACHE),
          ...PREVIOUS_PRIVATE_API_CACHES.map((cacheName) => window.caches.delete(cacheName)),
        ]);
      }
    } catch {
      // Cache Storage may be unavailable in restricted browsing modes.
    }
    try {
      navigator.serviceWorker?.controller?.postMessage({ type: "CLEAR_PRIVATE_API_CACHE" });
    } catch {
      // The service worker may not be available yet.
    }
  };

  const isPrivateApiGet = (url, method) =>
    method === "GET" &&
    url.origin === window.location.origin &&
    url.pathname.startsWith("/api/") &&
    !url.pathname.startsWith("/api/auth/");

  const cacheApiResponse = async (url, response) => {
    if (
      response.status !== 200 ||
      !(response.headers.get("content-type") || "").toLowerCase().includes("json") ||
      !("caches" in window)
    ) return;
    try {
      const cache = await window.caches.open(PRIVATE_API_CACHE);
      const copy = response.clone();
      const headers = new Headers(copy.headers);
      headers.delete("vary");
      headers.delete("set-cookie");
      headers.delete("set-cookie2");
      headers.delete("content-length");
      await cache.put(url.href, new Response(copy.body, {
        status: copy.status,
        statusText: copy.statusText,
        headers,
      }));
    } catch {
      // Offline cache failures must never break a successful online request.
    }
  };

  const readApiResponse = async (url) => {
    if (!("caches" in window)) return null;
    try {
      const cache = await window.caches.open(PRIVATE_API_CACHE);
      return await cache.match(url.href);
    } catch {
      return null;
    }
  };

  const clearUser = () => {
    try {
      window.localStorage.removeItem(CACHE_KEY);
      clearWorkspace();
    } catch {
      // Ignore storage restrictions.
    }
  };

  const readWorkspace = () => {
    try {
      const cached = JSON.parse(window.localStorage.getItem(WORKSPACE_CACHE_KEY) || "null");
      if (!cached || !cached.data || typeof cached.savedAt !== "number" ||
          Date.now() - cached.savedAt > MAX_CACHE_AGE_MS) {
        window.localStorage.removeItem(WORKSPACE_CACHE_KEY);
        return null;
      }
      return cached.data;
    } catch {
      return null;
    }
  };

  // Expose a read-only profile accessor so React can restore the signed-in
  // shell synchronously before attempting any network request.
  window.VARHROfflineAuth = Object.freeze({
    getCachedUser: readCache,
  });

  window.fetch = async (input, init) => {
    let url;
    let method;
    try {
      url = requestUrl(input);
      method = String(init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
    } catch {
      return nativeFetch(input, init);
    }

    const isMe = url.pathname.endsWith("/api/auth/me") && method === "GET";
    const isWorkspace = url.pathname.startsWith("/api/workspace") && method === "GET";
    const isLogin = url.pathname.endsWith("/api/auth/login") && method === "POST";
    const isLogout = url.pathname.endsWith("/api/auth/logout") && method === "POST";
    const isPrivateApi = isPrivateApiGet(url, method);

    try {
      const response = await nativeFetch(input, init);
      if (isMe && (response.status === 401 || response.status === 403)) {
        clearUser();
      } else if (isMe && response.ok) {
        const payload = await response.clone().json().catch(() => null);
        saveUser(payload?.user);
      } else if (isLogin && response.ok) {
        clearWorkspace();
        const payload = await response.clone().json().catch(() => null);
        saveUser(payload?.user);
      }
      if (isPrivateApi && response.ok) {
        await cacheApiResponse(url, response);
      }
      if (isWorkspace && response.ok) {
        const payload = await response.clone().json().catch(() => null);
        if (payload) {
          try {
            window.localStorage.setItem(WORKSPACE_CACHE_KEY, JSON.stringify({
              data: payload,
              savedAt: Date.now(),
            }));
          } catch {
            // Storage limits must not break normal online workspace loading.
          }
        }
      }
      // A reachable API can still fail temporarily (for example 502/503/504
      // during a backend restart). Keep the last authenticated snapshot usable
      // for transient server failures, but never mask 401/403 authorization.
      if (!response.ok && response.status >= 500 && response.status <= 599) {
        if (isPrivateApi) {
          const cachedResponse = await readApiResponse(url);
          if (cachedResponse) {
            const headers = new Headers(cachedResponse.headers);
            headers.set("X-VARHR-Stale-API", "true");
            return new Response(cachedResponse.body, {
              status: cachedResponse.status,
              statusText: cachedResponse.statusText,
              headers,
            });
          }
        }
        if (isWorkspace) {
          const workspace = readWorkspace();
          if (workspace) {
            return new Response(JSON.stringify(workspace), {
              status: 200,
              headers: { "Content-Type": "application/json", "X-VARHR-Offline-Workspace": "true", "X-VARHR-Stale-API": "true" },
            });
          }
        }
      }
      if (isLogout && response.ok) clearUser();
      return response;
    } catch (error) {
      if (isLogout) clearUser();
      if (isMe) {
        const user = readCache();
        if (user) {
          return new Response(JSON.stringify({ user }), {
            status: 200,
            headers: { "Content-Type": "application/json", "X-VARHR-Offline-Session": "true" },
          });
        }
      }
      if (isPrivateApi) {
        const cachedResponse = await readApiResponse(url);
        if (cachedResponse) return cachedResponse;
      }
      if (isWorkspace) {
        const workspace = readWorkspace();
        if (workspace) {
          return new Response(JSON.stringify(workspace), {
            status: 200,
            headers: { "Content-Type": "application/json", "X-VARHR-Offline-Workspace": "true" },
          });
        }
      }
      if (url.pathname.endsWith("/api/auth/provision/platform-owner/status") && method === "GET") {
        return new Response(JSON.stringify({ setupAvailable: false }), {
          status: 200,
          headers: { "Content-Type": "application/json", "X-VARHR-Offline-Session": "true" },
        });
      }
      throw error;
    }
  };
})();
