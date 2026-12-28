import { Dexie, type Table } from "dexie";
import { TaskLocalError } from "./transport";

export interface TaskEnvelope {
  iv: Uint8Array<ArrayBuffer>;
  body: ArrayBuffer;
}
interface SavedKey {
  id: string;
  key: CryptoKey;
}
const KEY_DB = "eutimea-local-keys-v1";

export async function taskLocalNamespace(userId: string, deviceId: string) {
  if (!userId || !deviceId) throw new TaskLocalError("invalid_namespace");
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(["tasks", userId, deviceId])),
  );
  return "eutimea-tasks-v1-" + Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function openTaskVault(namespace: string) {
  const db = new Dexie(KEY_DB);
  db.version(1).stores({ keys: "id" });
  try {
    await db.open();
    const keys: Table<SavedKey, string> = db.table("keys");
    let saved = await keys.get(namespace);
    if (!saved) {
      saved = {
        id: namespace,
        key: await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]),
      };
      try {
        await keys.add(saved);
      } catch (error) {
        // StrictMode, two composers or another tab can create this namespace concurrently.
        // Always adopt the persisted winner; overwriting it would strand encrypted drafts.
        if (!(error instanceof Error) || error.name !== "ConstraintError") throw error;
        const winner = await keys.get(namespace);
        if (!winner) throw error;
        saved = winner;
      }
    }
    if (saved.key.extractable) throw new TaskLocalError("invalid_key");
    const encoder = new TextEncoder(),
      decoder = new TextDecoder();
    const aad = (store: string, id: string) => encoder.encode(JSON.stringify([namespace, store, id]));
    return {
      async encrypt(value: unknown, store: string, id: string): Promise<TaskEnvelope> {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const body = await crypto.subtle.encrypt(
          { name: "AES-GCM", iv, additionalData: aad(store, id) },
          saved!.key,
          encoder.encode(JSON.stringify(value)),
        );
        return { iv, body };
      },
      async decrypt<T>(value: TaskEnvelope, store: string, id: string): Promise<T> {
        try {
          const plain = await crypto.subtle.decrypt(
            { name: "AES-GCM", iv: value.iv, additionalData: aad(store, id) },
            saved!.key,
            value.body,
          );
          return JSON.parse(decoder.decode(plain)) as T;
        } catch {
          throw new TaskLocalError("unreadable_local_data");
        }
      },
    };
  } finally {
    db.close();
  }
}

export async function deleteTaskVaultKey(namespace: string) {
  const db = new Dexie(KEY_DB);
  db.version(1).stores({ keys: "id" });
  try {
    await db.open();
    await db.table("keys").delete(namespace);
  } finally {
    db.close();
  }
}
