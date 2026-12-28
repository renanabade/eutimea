import { Dexie } from "dexie";
import { OrganizationLocalError } from "./transport";
export interface OrganizationEnvelope {
  iv: Uint8Array<ArrayBuffer>;
  body: ArrayBuffer;
}
const KEY_DB = "eutimea-organization-keys-v1";
export async function organizationLocalNamespace(userId: string, deviceId: string) {
  if (!userId || !deviceId) throw new OrganizationLocalError("invalid_namespace");
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(["organization", userId, deviceId])),
  );
  return (
    "eutimea-organization-v1-" + Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("")
  );
}
export async function openOrganizationVault(namespace: string) {
  const db = new Dexie(KEY_DB);
  db.version(1).stores({ keys: "id" });
  try {
    await db.open();
    const keys = db.table<{ id: string; key: CryptoKey }, string>("keys");
    let saved = await keys.get(namespace);
    if (!saved) {
      saved = {
        id: namespace,
        key: await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]),
      };
      try {
        await keys.add(saved);
      } catch (error) {
        /* another tab created the key at the same time: adopt the stored one, never overwrite it */ if (
          !(error instanceof Error) ||
          error.name !== "ConstraintError"
        )
          throw error;
        const winner = await keys.get(namespace);
        if (!winner) throw error;
        saved = winner;
      }
    }
    const encoder = new TextEncoder(),
      decoder = new TextDecoder(),
      aad = (store: string, id: string) => encoder.encode(JSON.stringify([namespace, store, id]));
    return {
      async encrypt(value: unknown, store: string, id: string): Promise<OrganizationEnvelope> {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        return {
          iv,
          body: await crypto.subtle.encrypt(
            { name: "AES-GCM", iv, additionalData: aad(store, id) },
            saved!.key,
            encoder.encode(JSON.stringify(value)),
          ),
        };
      },
      async decrypt<T>(value: OrganizationEnvelope, store: string, id: string): Promise<T> {
        try {
          return JSON.parse(
            decoder.decode(
              await crypto.subtle.decrypt(
                { name: "AES-GCM", iv: value.iv, additionalData: aad(store, id) },
                saved!.key,
                value.body,
              ),
            ),
          ) as T;
        } catch {
          throw new OrganizationLocalError("unreadable_local_data");
        }
      },
    };
  } finally {
    db.close();
  }
}
