import { Dexie, type Table } from "dexie";
import { FinanceLocalError } from "./transport";

export interface Envelope {
  iv: Uint8Array<ArrayBuffer>;
  body: ArrayBuffer;
}
interface SavedKey {
  id: string;
  key: CryptoKey;
}
export const FINANCE_VAULT = "eutimea-finance-keys-v1";

export async function financeLocalNamespace(userId: string, deviceId: string): Promise<string> {
  if (!userId || !deviceId) throw new FinanceLocalError("invalid_namespace");
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([userId, deviceId])));
  return "eutimea-finance-v1-" + Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Caller holds the namespace's local lock, including first creation/unlock. */
export async function openFinanceVault(name: string, initialized: boolean) {
  const db = new Dexie(FINANCE_VAULT);
  db.version(1).stores({ keys: "id" });
  try {
    await db.open();
    const keys: Table<SavedKey, string> = db.table("keys");
    let saved = await keys.get(name);
    if (!saved && initialized) throw new FinanceLocalError("missing_key");
    if (!saved) {
      const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      saved = { id: name, key };
      try {
        await keys.add(saved);
      } catch (error) {
        /* another tab created the key at the same time: adopt the stored one, never overwrite it */ if (
          !(error instanceof Error) ||
          error.name !== "ConstraintError"
        )
          throw error;
        const winner = await keys.get(name);
        if (!winner) throw error;
        saved = winner;
      }
    }
    const key = saved.key;
    if (
      key.extractable ||
      key.algorithm.name !== "AES-GCM" ||
      !key.usages.includes("decrypt") ||
      !key.usages.includes("encrypt")
    ) {
      throw new FinanceLocalError("invalid_key");
    }
    const encoder = new TextEncoder(),
      decoder = new TextDecoder();
    const aad = (store: string, id: string) => encoder.encode(JSON.stringify([name, store, id]));
    return {
      async encrypt(value: unknown, store: string, id: string): Promise<Envelope> {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const body = await crypto.subtle.encrypt(
          { name: "AES-GCM", iv, additionalData: aad(store, id) },
          key,
          encoder.encode(JSON.stringify(value)),
        );
        return { iv, body };
      },
      async decrypt<T>(envelope: Envelope, store: string, id: string): Promise<T> {
        try {
          const plain = await crypto.subtle.decrypt(
            { name: "AES-GCM", iv: envelope.iv, additionalData: aad(store, id) },
            key,
            envelope.body,
          );
          return JSON.parse(decoder.decode(plain)) as T;
        } catch {
          throw new FinanceLocalError("unreadable_local_data");
        }
      },
    };
  } finally {
    db.close();
  }
}
