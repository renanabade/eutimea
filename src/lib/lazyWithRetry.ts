// src/lib/lazyWithRetry.ts: on-demand loaded screens that do not get stuck on "Carregando…". After a deploy (or
// with unstable network/service worker) a screen's code chunk can fail to download. Before, Suspense waited
// forever. Now: retries a few times; if the failure is a module download one and persists, reloads the page ONCE
// (marked in sessionStorage with a short deadline, so it never loops); if it still fails, the error bubbles to the
// ErrorBoundary, which shows "Recarregar".
import { lazy, type ComponentType } from "react";

const RELOAD_KEY = "eut:chunk-reload-at";
/** Within this period after an automatic reload, it does not reload again. */
export const CHUNK_RELOAD_TTL_MS = 60_000;

const CHUNK_ERROR =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS|Loading (?:CSS )?chunk [\w-]+ failed|ChunkLoadError|Outdated Optimize Dep/i;

export function isChunkLoadError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { name, message } = error as { name?: unknown; message?: unknown };
  return name === "ChunkLoadError" || (typeof message === "string" && CHUNK_ERROR.test(message));
}

interface RecoveryEnv {
  storage?: Pick<Storage, "getItem" | "setItem"> | null;
  reload?: () => void;
  now?: () => number;
}

function sessionStore(): Pick<Storage, "getItem" | "setItem"> | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** Reloads the page if it has not reloaded for this in the last moments. Returns whether it reloaded. */
export function reloadOnce({
  storage = sessionStore(),
  reload = () => window.location.reload(),
  now = Date.now,
}: RecoveryEnv = {}): boolean {
  if (!storage) return false; // no way to remember: better to show the error than risk a loop
  try {
    const last = Number(storage.getItem(RELOAD_KEY) ?? 0);
    if (last && now() - last < CHUNK_RELOAD_TTL_MS) return false;
    storage.setItem(RELOAD_KEY, String(now()));
  } catch {
    return false;
  }
  reload();
  return true;
}

export interface RetryOptions extends RecoveryEnv {
  retries?: number;
  delayMs?: number;
}

/** Imports with quick retries; on persistent module failure, one reload. */
export async function importWithRetry<M>(
  importer: () => Promise<M>,
  { retries = 2, delayMs = 300, ...env }: RetryOptions = {},
): Promise<M> {
  let failure: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await importer();
    } catch (error) {
      failure = error;
      if (!isChunkLoadError(error)) throw error;
      if (attempt < retries) await new Promise((resolve) => setTimeout(resolve, delayMs * (attempt + 1)));
    }
  }
  // The page is reloading: hold Suspense instead of flashing the error screen.
  if (reloadOnce(env)) return new Promise<M>(() => {});
  throw failure;
}

/** React.lazy with retries and a single reload (see importWithRetry). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- mesma assinatura do React.lazy
export function lazyWithRetry<T extends ComponentType<any>>(
  importer: () => Promise<{ default: T }>,
  options?: RetryOptions,
) {
  return lazy<T>(() => importWithRetry(importer, options));
}

/**
 * Vite warns when it fails to preload a chunk (`vite:preloadError`). Same protection: reload once and, only then,
 * let the error proceed.
 */
export function installPreloadErrorRecovery(env: RecoveryEnv = {}): () => void {
  const onError = (event: Event) => {
    if (reloadOnce(env)) event.preventDefault();
  };
  window.addEventListener("vite:preloadError", onError);
  return () => window.removeEventListener("vite:preloadError", onError);
}
