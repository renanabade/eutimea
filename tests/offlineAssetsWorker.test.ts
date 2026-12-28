import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";

const SW_SOURCE = readFileSync(resolve(process.cwd(), "scripts/offlineAssetsWorker.js"), "utf8");

interface HarnessOptions {
  onLine?: boolean;
  fetchImpl?: (input: Request | string, init?: RequestInit) => Promise<Response>;
  cached?: Record<string, Response>;
}

function loadWorker({ onLine = true, fetchImpl, cached = {} }: HarnessOptions = {}) {
  const origin = "https://eutimea.example";
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  const cacheMap = new Map<string, Map<string, Response>>();
  const version = "testv1";
  const cacheName = `eutimea-assets-v1-${version}`;
  const currentEntries = new Map<string, Response>();
  for (const [path, response] of Object.entries(cached)) {
    currentEntries.set(new URL(path, origin).href, response);
  }
  cacheMap.set(cacheName, currentEntries);

  const caches = {
    open: vi.fn(async (name: string) => {
      let bucket = cacheMap.get(name);
      if (!bucket) {
        bucket = new Map();
        cacheMap.set(name, bucket);
      }
      return {
        match: vi.fn(async (req: Request | string) => {
          const url = typeof req === "string" ? new URL(req, origin).href : req.url;
          const hit = bucket!.get(url);
          return hit ? hit.clone() : undefined;
        }),
        put: vi.fn(async (req: Request | string, res: Response) => {
          const url = typeof req === "string" ? new URL(req, origin).href : req.url;
          bucket!.set(url, res);
        }),
      };
    }),
    keys: vi.fn(async () => [...cacheMap.keys()]),
    delete: vi.fn(async (name: string) => cacheMap.delete(name)),
  };

  const nav = { onLine, language: "pt" };
  const fetcher = vi.fn(fetchImpl ?? (async () => new Response("network-ok", { status: 200 })));

  const selfObj: Record<string, unknown> = {
    location: new URL(`${origin}/offline-assets-sw.js`),
    navigator: nav,
    caches,
    fetch: fetcher,
    skipWaiting: vi.fn(async () => undefined),
    addEventListener(type: string, fn: (event: unknown) => void) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
  };
  selfObj.self = selfObj;

  const OFFLINE_ASSETS = {
    version,
    shell: "/assets/offline-shell-test",
    navigationPaths: ["/", "/rhythm", "/tasks", "/calendar", "/statistics", "/areas", "/now", "/settings"],
    assets: [
      { url: "/assets/offline-shell-test", hash: "h0" },
      { url: "/assets/common-abc.json", hash: "h1" },
      { url: "/assets/OnboardingGate-abc.js", hash: "h2" },
      { url: "/fonts/sans.woff2", hash: "h3" },
    ],
  };

  const context = vm.createContext({
    ...selfObj,
    OFFLINE_ASSETS,
    URL,
    Request,
    Response,
    Headers,
    AbortController,
    setTimeout,
    clearTimeout,
    Date,
    crypto,
    btoa,
    Uint8Array,
    Set,
  });
  vm.runInContext(SW_SOURCE, context);

  async function dispatchFetch(path: string, mode: RequestMode = "cors") {
    const url = new URL(path, origin).href;
    const request = { method: "GET", url, mode, headers: new Headers() } as unknown as Request;
    let responded: Promise<Response> | null = null;
    const event = {
      request,
      respondWith(promise: Promise<Response> | Response) {
        responded = Promise.resolve(promise);
      },
    };
    for (const fn of listeners.get("fetch") ?? []) fn(event);
    return { intercepted: responded !== null, response: responded ? await responded : null };
  }

  return { dispatchFetch, nav, fetcher, caches };
}

describe("offlineAssetsWorker", () => {
  it("does not intercept subresources (JS/JSON/fonts) when online, avoiding stalls during boot bursts", async () => {
    const w = loadWorker({
      onLine: true,
      cached: {
        "/assets/common-abc.json": new Response('{"ok":1}', { status: 200 }),
        "/assets/OnboardingGate-abc.js": new Response("export {};", { status: 200 }),
        "/fonts/sans.woff2": new Response("font", { status: 200 }),
      },
    });

    expect((await w.dispatchFetch("/assets/common-abc.json")).intercepted).toBe(false);
    expect((await w.dispatchFetch("/assets/OnboardingGate-abc.js")).intercepted).toBe(false);
    expect((await w.dispatchFetch("/fonts/sans.woff2")).intercepted).toBe(false);
  });

  it("online navigation uses network first and returns the current response", async () => {
    const w = loadWorker({
      onLine: true,
      cached: { "/assets/offline-shell-test": new Response("cached-shell", { status: 200 }) },
      fetchImpl: async () => new Response("fresh-html", { status: 200 }),
    });

    const r = await w.dispatchFetch("/rhythm", "navigate");
    expect(r.intercepted).toBe(true);
    expect(await r.response!.text()).toBe("fresh-html");
  });

  it("offline serves the shell at /rhythm and /statistics and delivers subresources from the cache", async () => {
    const w = loadWorker({
      onLine: false,
      cached: {
        "/assets/offline-shell-test": new Response("cached-shell", { status: 200 }),
        "/assets/common-abc.json": new Response('{"pt":true}', { status: 200 }),
        "/assets/OnboardingGate-abc.js": new Response("export const x=1;", { status: 200 }),
      },
    });

    for (const path of ["/", "/rhythm", "/calendar", "/statistics"]) {
      const nav = await w.dispatchFetch(path, "navigate");
      expect(nav.intercepted).toBe(true);
      expect(await nav.response!.text()).toBe("cached-shell");
    }

    const json = await w.dispatchFetch("/assets/common-abc.json");
    expect(json.intercepted).toBe(true);
    expect(await json.response!.text()).toBe('{"pt":true}');

    const chunk = await w.dispatchFetch("/assets/OnboardingGate-abc.js");
    expect(chunk.intercepted).toBe(true);
    expect(await chunk.response!.text()).toBe("export const x=1;");
  });

  it("on a network failure during online navigation (lie-fi), falls back to the shell and serves subresources from the cache", async () => {
    const w = loadWorker({
      onLine: true,
      cached: {
        "/assets/offline-shell-test": new Response("cached-shell", { status: 200 }),
        "/assets/common-abc.json": new Response('{"pt":true}', { status: 200 }),
      },
      fetchImpl: async () => {
        throw new TypeError("Failed to fetch");
      },
    });

    const nav = await w.dispatchFetch("/calendar", "navigate");
    expect(nav.intercepted).toBe(true);
    expect(await nav.response!.text()).toBe("cached-shell");

    const json = await w.dispatchFetch("/assets/common-abc.json");
    expect(json.intercepted).toBe(true);
    expect(await json.response!.text()).toBe('{"pt":true}');
  });

  it("never intercepts /api/* or ?eut-fresh=, even offline", async () => {
    const w = loadWorker({
      onLine: false,
      cached: { "/assets/common-abc.json": new Response("{}", { status: 200 }) },
    });

    expect((await w.dispatchFetch("/api/auth/me")).intercepted).toBe(false);
    expect((await w.dispatchFetch("/assets/common-abc.json?eut-fresh=1")).intercepted).toBe(false);
  });
});
