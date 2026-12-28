// Encrypted cache of the queries with no local replica (remote sources, completions, plan, calendar). The screen
// opens with the last response saved on the device and the query refetches in the background (CONTRACTS §17). Same
// regime as the replicas: AES-GCM 256 with a non-exportable key per account and device; nothing personal stays in
// plaintext. Account deletion erases it too (LOCAL_REPLICAS in purge.ts).
import { Dexie } from "dexie";
import { dehydrate, hydrate, type DehydratedState, type Query, type QueryClient } from "@tanstack/react-query";
import type { User } from "@shared/types";

export const QUERY_CACHE_DEVICE = "eut.query-cache.device";
export const QUERY_CACHE_KEY_DB = "eutimea-query-cache-keys-v1";
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const SAVE_DELAY_MS = 1000;

// Only server responses a screen waits for before painting. Local replicas are already on the device; invite links,
// conversations and moderation are deliberately left out.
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

/** Restores the remembered account's last responses before the first render. Never blocks boot. */
export async function restoreQueryCache(client: QueryClient, user: User | null): Promise<void> {
  if (!user) return;
  try {
    const cache = await openCache(user.id);
    if (!cache) return;
    try {
      const snapshot = await cache.read();
      if (snapshot?.userId === user.id && Date.now() - snapshot.savedAt < MAX_AGE_MS) {
        hydrate(client, snapshot.state);
        // What came from the device paints the screen, but never counts as a fresh response: without this,
        // reopening the app within staleTime showed the stored version and did not fetch from the server.
        void client.invalidateQueries({
          predicate: (query) => typeof query.queryKey[0] === "string" && PERSISTED.has(query.queryKey[0]),
          refetchType: "none",
        });
      }
    } finally {
      cache.close();
    }
  } catch {
    /* Unreadable or unavailable cache: the screen fetches from the server as before. */
  }
}

/** Stores the allowed responses of the current account, one second after the last change. */
export function persistQueryCache(client: QueryClient, currentUser: () => User | null | undefined): () => void {
  let timer: number | undefined;
  const save = async () => {
    const user = currentUser();
    if (!user) return;
    try {
      const cache = await openCache(user.id);
      if (!cache) return;
      try {
        // An account switch during the write must not store responses of the previous account.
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
      /* No cache on this device; the app goes on over the network. */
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
