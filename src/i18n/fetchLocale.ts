// src/i18n/fetchLocale.ts — busca de um catálogo de idioma sem prender a abertura do app.
// A primeira tentativa usa o caminho normal (service worker e cache HTTP) com prazo curto; se ela
// travar ou falhar, a seguinte vai direto à rede (marcador que o service worker deixa passar e
// cache "reload"), para não ficar presa a um service worker lento nem a uma resposta velha. Só
// depois disso quem chama decide cair no inglês.

export const LOCALE_ATTEMPT_TIMEOUTS_MS = [3000, 5000] as const;
/** Parâmetro que o service worker (scripts/offlineAssetsWorker.js) não intercepta. */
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
  // setTimeout (e não AbortSignal.timeout): o prazo também vale para quem simula o relógio.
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

/** Baixa um JSON de idioma: tentativa normal com prazo curto e, se falhar, uma direto à rede. */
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
