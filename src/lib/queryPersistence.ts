// Cache cifrado das consultas que não têm réplica local (fontes remotas, conclusões, plano, agenda).
// A tela abre com a última resposta guardada no aparelho e a consulta refaz a busca em segundo plano
// (CONTRACTS §17). Mesmo regime das réplicas: AES-GCM 256 com chave não exportável por conta e
// aparelho; nada pessoal fica em claro. A exclusão de conta apaga junto (LOCAL_REPLICAS em purge.ts).
import { Dexie } from "dexie";
import { dehydrate, hydrate, type DehydratedState, type Query, type QueryClient } from "@tanstack/react-query";
import type { User } from "@shared/types";

export const QUERY_CACHE_DEVICE = "eut.query-cache.device";
export const QUERY_CACHE_KEY_DB = "eutimea-query-cache-keys-v1";
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const SAVE_DELAY_MS = 1000;

// Só respostas do servidor que uma tela espera para pintar. Réplicas locais já estão no aparelho;
// links de convite, conversas e moderação ficam fora de propósito.
const PERSISTED = new Set([
  "sources",
  "categories",
  "scenarios",
  "completion",
  "rhythm-streak",
  "account-streak",
  "flags",
  "billing-status",
  "google-calendar",
  "agenda-calendars",
  "note_pages",
  "reading-tracks",
  "statistics",
  "history",
  "assistant-status",
  "assistant-preferences",
  "today-priorities",
  "finance-budgets",
]);
const persisted = (query: Query) =>
  typeof query.queryKey[0] === "string" && PERSISTED.has(query.queryKey[0]) && query.state.status === "success";

type Saved = { id: string; iv: Uint8Array<ArrayBuffer>; body: ArrayBuffer };
type Snapshot = { userId: string; savedAt: number; state: DehydratedState };

export async function queryCacheNamespace(userId: string, deviceId: string) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(["query-cache", userId, deviceId])),
  );
  return (
    "eutimea-query-cache-v1-" + Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("")
  );
}

function deviceId() {
  let id = localStorage.getItem(QUERY_CACHE_DEVICE);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(QUERY_CACHE_DEVICE, id);
  }
  return id;
}

async function deviceKey(namespace: string): Promise<CryptoKey> {
  const db = new Dexie(QUERY_CACHE_KEY_DB);
  db.version(1).stores({ keys: "id" });
  try {
    await db.open();
    const keys = db.table<{ id: string; key: CryptoKey }, string>("keys");
    const saved = await keys.get(namespace);
    if (saved) {
      if (saved.key.extractable) throw new Error("invalid_key");
      return saved.key;
    }
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    try {
      await keys.add({ id: namespace, key });
      return key;
    } catch {
      const winner = await keys.get(namespace);
      if (!winner) throw new Error("key_unavailable");
      return winner.key;
    }
  } finally {
    db.close();
  }
}

export async function openQueryCacheStore(options: { userId: string; deviceId: string }) {
  const namespace = await queryCacheNamespace(options.userId, options.deviceId);
  const key = await deviceKey(namespace);
  const db = new Dexie(namespace);
  db.version(1).stores({ state: "id" });
  await db.open();
  const aad = new TextEncoder().encode(namespace);
  const table = db.table<Saved, string>("state");
  return {
    async read(): Promise<Snapshot | null> {
      const row = await table.get("state");
      if (!row) return null;
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: row.iv, additionalData: aad }, key, row.body);
      return JSON.parse(new TextDecoder().decode(plain)) as Snapshot;
    },
    async write(snapshot: Snapshot) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const body = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: aad },
        key,
        new TextEncoder().encode(JSON.stringify(snapshot)),
      );
      await table.put({ id: "state", iv, body });
    },
    close: () => db.close(),
  };
}

async function openCache(userId: string) {
  if (!globalThis.indexedDB || !globalThis.crypto?.subtle) return null;
  return openQueryCacheStore({ userId, deviceId: deviceId() });
}

/** Repõe as últimas respostas da conta lembrada antes do primeiro render. Nunca trava o boot. */
export async function restoreQueryCache(client: QueryClient, user: User | null): Promise<void> {
  if (!user) return;
  try {
    const cache = await openCache(user.id);
    if (!cache) return;
    try {
      const snapshot = await cache.read();
      if (snapshot?.userId === user.id && Date.now() - snapshot.savedAt < MAX_AGE_MS) {
        hydrate(client, snapshot.state);
        // O que veio do aparelho pinta a tela, mas nunca conta como resposta fresca: sem isto, reabrir
        // o app dentro do staleTime mostrava a versão guardada e não buscava o servidor.
        void client.invalidateQueries({
          predicate: (query) => typeof query.queryKey[0] === "string" && PERSISTED.has(query.queryKey[0]),
          refetchType: "none",
        });
      }
    } finally {
      cache.close();
    }
  } catch {
    /* Cache ilegível ou indisponível: a tela busca no servidor como antes. */
  }
}

/** Guarda as respostas permitidas da conta atual, um segundo depois da última mudança. */
export function persistQueryCache(client: QueryClient, currentUser: () => User | null | undefined): () => void {
  let timer: number | undefined;
  const save = async () => {
    const user = currentUser();
    if (!user) return;
    try {
      const cache = await openCache(user.id);
      if (!cache) return;
      try {
        // Uma troca de conta durante a gravação não pode guardar respostas da conta anterior.
        if (currentUser()?.id !== user.id) return;
        await cache.write({
          userId: user.id,
          savedAt: Date.now(),
          state: dehydrate(client, { shouldDehydrateQuery: persisted }),
        });
      } finally {
        cache.close();
      }
    } catch {
      /* Sem cache neste aparelho; o app segue pela rede. */
    }
  };
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success" || !persisted(event.query)) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      void save();
    }, SAVE_DELAY_MS);
  });
  return () => {
    window.clearTimeout(timer);
    unsubscribe();
  };
}
