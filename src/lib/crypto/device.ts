// src/lib/crypto/device.ts — chave de DISPOSITIVO: deixa a MK sobreviver a um reload de página
// sem pedir a senha de novo, sem guardar a MK crua em lugar nenhum que um XSS possa LER e levar
// embora.
//
// Como: uma chave AES-GCM NÃO-EXTRAÍVEL (`extractable: false`) é gerada uma vez por navegador e
// guardada como CryptoKey direto no IndexedDB (CryptoKey é structured-cloneable — não precisa
// serializar pra base64). A MK vira ciphertext embrulhado por essa chave. Um XSS que rode no
// contexto da página PODE usar a chave (chamar decrypt) porque o próprio JS da página pode —
// mas não consegue EXPORTAR os bytes crus dela (`exportKey` falha em chave não-extraível), então
// não dá pra exfiltrar a chave de dispositivo pra fora do navegador. Isso não é sigilo perfeito
// (nunca é, contra XSS no mesmo contexto), é reduzir o raio de dano: rouba uso local, não a chave.
//
// Nunca guardar a MK crua em sessionStorage/localStorage — só o ciphertext acima, no IndexedDB.
//
// FALLBACK: se o IndexedDB não existir (ambiente de teste do vitest roda em Node puro, sem DOM —
// ver tests/setup.ts) ou falhar por qualquer motivo (modo privado, quota, o que for), toda
// função aqui vira no-op/retorna null. session.ts trata isso como "sem MK local": a sessão de
// chave segue funcionando só em memória (dura até a página recarregar) — nunca lança, nunca
// bloqueia login. Verificado nesta rodada: é exatamente o que acontece hoje sob vitest.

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

/** Embrulha a MK com a chave de dispositivo e persiste. Best-effort: falha aqui NUNCA deve
 *  derrubar quem chamou (a sessão de chave em memória já está viva de qualquer forma). */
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
    // privado/quota/o que for: a MK segue viva em memória (session.ts), só não sobrevive ao reload.
  }
}

/** Lê a MK persistida, se existir e a chave de dispositivo ainda abrir. `null` cobre TODOS os
 *  casos de "não dá pra reidratar" (nunca salvou, IDB indisponível, corrompido) — quem chama trata
 *  igual: pede a senha de novo, nunca lança. */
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

/** Apaga tudo (chave de dispositivo + MK guardada). Não é chamado automaticamente nesta PR
 *  (nenhum wiring de logout/troca-de-conta ainda) — fica pronto pra quando precisar. */
export async function clearDevice(): Promise<void> {
  if (!hasIndexedDb()) return;
  try {
    await idbClear();
  } catch {
    // best-effort
  }
}
