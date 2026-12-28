/* OFFLINE_ASSETS is generated from the finished Vite bundle. No runtime/user data. */
const CACHE_PREFIX = "eutimea-assets-v1-";
const CACHE_NAME = CACHE_PREFIX + OFFLINE_ASSETS.version;
// Previous releases kept after activation, so tabs opened on them can still load
// their lazy chunks (the server only serves the newest release's files).
const PREVIOUS_RELEASES_KEPT = 2;
const ASSETS = new Set(OFFLINE_ASSETS.assets.map((asset) => new URL(asset.url, self.location.origin).href));
const NAVIGATIONS = new Set(OFFLINE_ASSETS.navigationPaths);
const NAVIGATE_NETWORK_DEADLINE_MS = 4000;
const OFFLINE_FALLBACK_WINDOW_MS = 30_000;
let cachePromise = null;
let offlineFallbackUntil = 0;

function openCurrentCache() {
  if (!cachePromise) {
    cachePromise = caches.open(CACHE_NAME).catch((error) => {
      cachePromise = null;
      throw error;
    });
  }
  return cachePromise;
}

function isOfflineNow() {
  return (
    (typeof self.navigator !== "undefined" && self.navigator.onLine === false) || Date.now() < offlineFallbackUntil
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        // Small batches bound fetch/memory pressure, including on mobile. Wait for the
        // entire batch on failure before deleting so late writes cannot resurrect it.
        for (let i = 0; i < OFFLINE_ASSETS.assets.length; i += 6) {
          const results = await Promise.allSettled(
            OFFLINE_ASSETS.assets.slice(i, i + 6).map(async (asset) => {
              const url = new URL(asset.url, self.location.origin);
              if (url.origin !== self.location.origin || /^\/api(?:\/|$)/i.test(url.pathname)) {
                throw new Error("Invalid offline asset origin/path");
              }
              const request = new Request(url, {
                mode: "same-origin",
                credentials: "omit",
                cache: "reload",
                redirect: "error",
              });
              const response = await fetch(request);
              if (!response.ok || response.type !== "basic" || response.redirected)
                throw new Error(`Offline asset unavailable: ${asset.url} (${response.status}/${response.type})`);
              // Reject login HTML, soft 404s and mixed deployments, even for a 200 response.
              const bytes = await response.arrayBuffer();
              const hashBytes = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
              const hash = btoa(String.fromCharCode(...hashBytes));
              if (hash !== asset.hash) throw new Error(`Offline asset release mismatch: ${asset.url}`);
              // Persist verified bytes and security policy only. Never persist cookies,
              // identity-bearing response headers, or a server's per-request metadata.
              const headers = new Headers();
              for (const name of [
                "content-type",
                "content-security-policy",
                "x-content-type-options",
                "referrer-policy",
                "permissions-policy",
                "x-frame-options",
                "cross-origin-opener-policy",
                "cross-origin-resource-policy",
                "cross-origin-embedder-policy",
              ]) {
                const value = response.headers.get(name);
                if (value) headers.set(name, value);
              }
              await cache.put(request, new Response(bytes, { headers }));
            }),
          );
          const failure = results.find((result) => result.status === "rejected");
          if (failure) throw failure.reason;
        }
      } catch (error) {
        await caches.delete(CACHE_NAME);
        throw error;
      }
      // Every byte of this release is verified and cached: take over at once instead of
      // waiting for every old tab (and background browser process) to go away. Open tabs
      // keep working through the retained previous caches and are offered a reload.
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  // Activation no longer waits for old clients, so their release must outlive it.
  // caches.keys() is in creation order: keep only the most recent previous releases.
  event.waitUntil(
    (async () => {
      const previous = (await caches.keys()).filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME);
      for (const name of previous.slice(0, -PREVIOUS_RELEASES_KEPT)) await caches.delete(name);
      // No clients.claim(): an already loaded page keeps its original lifecycle.
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (
    request.method !== "GET" ||
    url.origin !== self.location.origin ||
    /^\/api(?:\/|$)/i.test(url.pathname) ||
    request.headers.has("range")
  )
    return;
  // The retry for a locale catalog (src/i18n/fetchLocale.ts) goes straight to the network.
  if (url.searchParams.has("eut-fresh")) return;

  if (request.mode === "navigate") {
    const path = url.pathname === "/" ? "/" : url.pathname.replace(/\/$/, "");
    if (!NAVIGATIONS.has(path) && !/^\/source\/[A-Za-z0-9_-]+$/.test(path)) return;
    event.respondWith(handleNavigate(request));
    return;
  }

  // Online: let the browser fetch hashed /assets/* and /fonts/* directly from its own HTTP cache
  // and network. Intercepting 20+ concurrent module/JSON subresources via respondWith on reload
  // can stall in-flight fetches in Chromium; offline (and lie-fi fallback) still serves from cache.
  if (!isOfflineNow()) return;

  // Exact URLs only (including query). No runtime writes.
  if (ASSETS.has(url.href)) {
    event.respondWith(
      (async () => {
        const cached = await (await openCurrentCache()).match(request);
        return cached || networkWithDeadline(request, url);
      })(),
    );
    return;
  }
  // A tab still running a previous release asks for that release's build files.
  if (!/^\/(?:assets|fonts)\//.test(url.pathname)) return;
  event.respondWith(
    (async () => {
      for (const name of (await caches.keys()).reverse()) {
        if (!name.startsWith(CACHE_PREFIX) || name === CACHE_NAME) continue;
        const cached = await (await caches.open(name)).match(request);
        if (cached) return cached;
      }
      return networkWithDeadline(request, url);
    })(),
  );
});

async function handleNavigate(request) {
  const offline = typeof self.navigator !== "undefined" && self.navigator.onLine === false;
  if (offline) {
    const shell = await (await openCurrentCache()).match(OFFLINE_ASSETS.shell);
    return shell || fetch(request);
  }
  let timer = null;
  try {
    const response = await Promise.race([
      fetch(request),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Navigation timed out")), NAVIGATE_NETWORK_DEADLINE_MS);
      }),
    ]);
    if (response && (response.ok || response.type === "opaqueredirect" || response.status < 500)) {
      offlineFallbackUntil = 0;
      return response;
    }
    const shell = await (await openCurrentCache()).match(OFFLINE_ASSETS.shell);
    if (shell) {
      offlineFallbackUntil = Date.now() + OFFLINE_FALLBACK_WINDOW_MS;
      return shell;
    }
    return response;
  } catch {
    const shell = await (await openCurrentCache()).match(OFFLINE_ASSETS.shell);
    if (shell) {
      offlineFallbackUntil = Date.now() + OFFLINE_FALLBACK_WINDOW_MS;
      return shell;
    }
    throw new Error("Navigation failed offline without cached shell");
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/**
 * Locale catalog (JSON) not in the cache: network with a deadline. Hanging here left the page
 *  waiting for the language forever; by answering 504 quickly, it retries straight to the network. Other
 *  files behave as before.
 */
async function networkWithDeadline(request, url) {
  if (!url.pathname.endsWith(".json")) return fetch(request);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    return await fetch(request, { signal: controller.signal });
  } catch {
    return new Response("", { status: 504, statusText: "Locale resource timed out" });
  } finally {
    clearTimeout(timer);
  }
}

// Daily reminder via web push (#73). The notice arrives without content: the text is fixed, in the
// browser's language, and nothing from the routine passes through the push service. Tapping opens the Rhythm.
const REMINDER_TEXT = {
  pt: ["Hora do seu Ritmo", "Abra o eutimea para marcar a prática de hoje."],
  en: ["Time for your Rhythm", "Open eutimea to check off today's practice."],
  es: ["Hora de tu Ritmo", "Abre eutimea para marcar la práctica de hoy."],
  de: ["Zeit für deinen Rhythmus", "Öffne eutimea, um die heutige Übung abzuhaken."],
  fr: ["L’heure de votre Rythme", "Ouvrez eutimea pour cocher la pratique du jour."],
  it: ["È l’ora del tuo Ritmo", "Apri eutimea per segnare la pratica di oggi."],
};
// Friend nudge: it also arrives empty. The service worker asks eutimea (with the session) only for
// the TYPE of notice; names and content never pass through the push service or appear in the notification.
const NUDGE_TEXT = {
  pt: ["Um amigo lembrou de você", "Marque algo hoje e mantenham a sequência juntos."],
  en: ["A friend is thinking of you", "Check something off today and keep your streak together."],
  es: ["Un amigo se acordó de ti", "Marca algo hoy y mantengan la racha juntos."],
  de: ["Jemand aus deinen Freunden denkt an dich", "Hake heute etwas ab und haltet eure Serie gemeinsam."],
  fr: ["Un ami pense à vous", "Cochez quelque chose aujourd’hui et gardez votre série ensemble."],
  it: ["Un amico ti ha pensato", "Spunta qualcosa oggi e mantenete la serie insieme."],
};
async function noticeKind() {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const response = await fetch("/api/push/notice", { credentials: "same-origin", signal: controller.signal });
    clearTimeout(timer);
    return response.ok ? (await response.json()).kind : "daily";
  } catch {
    return "daily";
  }
}
self.addEventListener("push", (event) => {
  const lang = String(self.navigator.language || "pt").slice(0, 2);
  event.waitUntil(
    (async () => {
      const nudge = (await noticeKind()) === "nudge";
      const [title, body] = (nudge ? NUDGE_TEXT : REMINDER_TEXT)[lang] || (nudge ? NUDGE_TEXT : REMINDER_TEXT).pt;
      return self.registration.showNotification(title, {
        body,
        tag: nudge ? "eutimea-nudge" : "eutimea-daily",
        icon: "/icon-v3-192.png",
        data: { path: nudge ? "/" : "/rhythm" },
      });
    })(),
  );
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const path = (event.notification.data && event.notification.data.path) || "/rhythm";
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const open = windows.find((client) => new URL(client.url).origin === self.location.origin);
      if (open) {
        await open.focus();
        return open.navigate(new URL(path, self.location.origin).href).catch(() => {});
      }
      return self.clients.openWindow(path);
    })(),
  );
});
