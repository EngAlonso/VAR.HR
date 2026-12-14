(() => {
  "use strict";

  // Stores only the last authenticated account profile, never a password or
  // the HttpOnly session token. It is used only to restore the UI after a
  // genuine network failure; the server remains authoritative whenever online.
  const CACHE_KEY = "varhr.offline-account.v1";
  const WORKSPACE_CACHE_KEY = "varhr.offline-workspace.v1";
  const PRIVATE_API_CACHE = "var-hr-private-api-v3";
  const PREVIOUS_PRIVATE_API_CACHE = "var-hr-private-api-v2";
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
        void window.caches.delete(PRIVATE_API_CACHE);
        void window.caches.delete(PREVIOUS_PRIVATE_API_CACHE);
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
