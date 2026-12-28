// src/lib/lazyWithRetry.ts — telas carregadas sob demanda que não travam em "Carregando…".
// Depois de um deploy (ou com rede/service worker instáveis) o pedaço de código de uma tela pode
// falhar ao baixar. Antes, o Suspense ficava esperando para sempre. Agora: tenta de novo algumas
// vezes; se a falha for de download de módulo e persistir, recarrega a página UMA vez (marcada no
// sessionStorage com prazo curto, para nunca entrar em ciclo); se ainda assim falhar, o erro sobe
// para a ErrorBoundary, que mostra "Recarregar".
import { lazy, type ComponentType } from "react";

const RELOAD_KEY = "eut:chunk-reload-at";
/** Dentro deste prazo depois de um recarregamento automático, não recarrega de novo. */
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

/** Recarrega a página se ainda não recarregou por isso nos últimos instantes. Devolve se recarregou. */
export function reloadOnce({
  storage = sessionStore(),
  reload = () => window.location.reload(),
  now = Date.now,
}: RecoveryEnv = {}): boolean {
  if (!storage) return false; // sem como lembrar: melhor mostrar o erro do que arriscar um ciclo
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

/** Importa com novas tentativas rápidas; em falha persistente de módulo, um recarregamento. */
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
  // A página está recarregando: segura o Suspense em vez de piscar a tela de erro.
  if (reloadOnce(env)) return new Promise<M>(() => {});
  throw failure;
}

/** React.lazy com novas tentativas e recarregamento único (ver importWithRetry). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- mesma assinatura do React.lazy
export function lazyWithRetry<T extends ComponentType<any>>(
  importer: () => Promise<{ default: T }>,
  options?: RetryOptions,
) {
  return lazy<T>(() => importWithRetry(importer, options));
}

/** O Vite avisa quando falha ao pré-carregar um pedaço (`vite:preloadError`). Mesma proteção:
 *  recarrega uma vez e, só então, deixa o erro seguir. */
export function installPreloadErrorRecovery(env: RecoveryEnv = {}): () => void {
  const onError = (event: Event) => {
    if (reloadOnce(env)) event.preventDefault();
  };
  window.addEventListener("vite:preloadError", onError);
  return () => window.removeEventListener("vite:preloadError", onError);
}
