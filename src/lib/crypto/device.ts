// src/lib/crypto/device.ts: DEVICE key: lets the MK survive a page reload without asking for the password again,
// without storing the raw MK anywhere an XSS could READ it and carry it off.
//
// How: a NON-EXTRACTABLE AES-GCM key (`extractable: false`) is generated once per browser and stored as a CryptoKey
// directly in IndexedDB (CryptoKey is structured-cloneable: no need to serialize to base64). The MK becomes
// ciphertext wrapped by this key. An XSS running in the page context CAN use the key (call decrypt) because the
// page's own JS can, but cannot EXPORT its raw bytes (`exportKey` fails on a non-extractable key), so the device
// key cannot be exfiltrated out of the browser. This is not perfect secrecy (it never is, against XSS in the same
// context), it reduces the blast radius: it steals local use, not the key.
//
// Never store the raw MK in sessionStorage/localStorage: only the ciphertext above, in IndexedDB.
//
// FALLBACK: if IndexedDB does not exist (the vitest test environment runs in plain Node, without DOM: see
// tests/setup.ts) or fails for any reason (private mode, quota, whatever), every function here becomes a
// no-op/returns null. session.ts treats that as "no local MK": the key session keeps working in memory only (lasts
// until the page reloads): it never throws, never blocks login. Verified: that is exactly what happens today under
// vitest.

const DB_NAME = "eutimea-device";
const DB_VERSION = 1;
const STORE = "kv";
const DEVICE_KEY_ID = "device-key";
const WRAPPED_MK_ID = "wrapped-mk";

interface WrappedMk {
  iv: Uint8Array;
  ct: Uint8Array;
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== "undefined";
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error as Error);
  });
}

async function idbGet<T>(key: string): Promise<T | undefined> {
  const db = await openDb();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const req = db.transaction(STORE, "readonly").objectStore(STORE).get(key);
      req.onsuccess = () => resolve(req.result as T | undefined);
      req.onerror = () => reject(req.error as Error);
    });
  } finally {
    db.close();
  }
}

async function idbSet(key: string, value: unknown): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error as Error);
    });
  } finally {
    db.close();
  }
}

async function idbClear(): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error as Error);
    });
  } finally {
    db.close();
  }
}

async function getOrCreateDeviceKey(): Promise<CryptoKey> {
  const existing = await idbGet<CryptoKey>(DEVICE_KEY_ID);
  if (existing) return existing;
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  await idbSet(DEVICE_KEY_ID, key);
  return key;
}

/**
 * Wraps the MK with the device key and persists it. Best-effort: a failure here must NEVER bring down the caller
 * (the in-memory key session is already alive anyway).
 */
export async function saveMasterKey(mkBytes: Uint8Array): Promise<void> {
  if (!hasIndexedDb()) return;
  try {
    const deviceKey = await getOrCreateDeviceKey();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(
      await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource }, deviceKey, mkBytes as BufferSource),
    );
    await idbSet(WRAPPED_MK_ID, { iv, ct } satisfies WrappedMk);
  } catch {
    // private/quota/whatever: the MK stays alive in memory (session.ts), it just does not survive reload.
  }
}

/**
 * Reads the persisted MK, if it exists and the device key still opens it. `null` covers ALL the "cannot rehydrate"
 * cases (never saved, IDB unavailable, corrupted): the caller treats them alike: asks for the password again, never
 * throws.
 */
export async function loadMasterKey(): Promise<Uint8Array | null> {
  if (!hasIndexedDb()) return null;
  try {
    const deviceKey = await idbGet<CryptoKey>(DEVICE_KEY_ID);
    const wrapped = await idbGet<WrappedMk>(WRAPPED_MK_ID);
    if (!deviceKey || !wrapped) return null;
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: wrapped.iv as BufferSource },
      deviceKey,
      wrapped.ct as BufferSource,
    );
    return new Uint8Array(pt);
  } catch {
    return null;
  }
}

/**
 * Erases everything (device key + stored MK). Not called automatically in this PR (no logout/account-switch wiring
 * yet): it is ready for when needed.
 */
export async function clearDevice(): Promise<void> {
  if (!hasIndexedDb()) return;
  try {
    await idbClear();
  } catch {
    // best-effort
  }
}
