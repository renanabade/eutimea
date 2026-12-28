// src/i18n/fetchLocale.ts: fetching a language catalog without holding up app opening. The first attempt uses the
// normal path (service worker and HTTP cache) with a short deadline; if it hangs or fails, the next one goes
// straight to the network (a marker the service worker lets through and "reload" cache), so it is not stuck on a
// slow service worker or a stale response. Only after that does the caller decide to fall back to English.

export const LOCALE_ATTEMPT_TIMEOUTS_MS = [3000, 5000] as const;
/** Parameter the service worker (scripts/offlineAssetsWorker.js) does not intercept. */
export const FRESH_PARAM = "eut-fresh";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

function withFresh(url: string): string {
  const next = new URL(url, typeof location === "undefined" ? "http://localhost" : location.href);
  next.searchParams.set(FRESH_PARAM, String(Date.now()));
  return /^[a-z]+:/i.test(url) ? next.href : `${next.pathname}${next.search}`;
}

async function attempt(
  fetcher: Fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Record<string, string>> {
  const controller = new AbortController();
  // setTimeout (and not AbortSignal.timeout): the deadline also applies to whoever fakes the clock.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("Locale resource timed out"));
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      (async () => {
        const response = await fetcher(url, { ...init, signal: controller.signal });
        if (!response.ok) throw new Error("Locale resource unavailable");
        return (await response.json()) as Record<string, string>;
      })(),
      expired,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Downloads a language JSON: normal attempt with a short deadline and, if it fails, one straight to the network.
 */
export async function fetchLocaleJson(
  url: string,
  fetcher: Fetch = (input, init) => fetch(input, init),
): Promise<Record<string, string>> {
  let failure: unknown;
  for (const [index, timeout] of LOCALE_ATTEMPT_TIMEOUTS_MS.entries()) {
    try {
      return index === 0
        ? await attempt(fetcher, url, {}, timeout)
        : await attempt(fetcher, withFresh(url), { cache: "reload" }, timeout);
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}
