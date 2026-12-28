// src/lib/crypto/envelope.ts: the heart of the module.
// • KEY envelope (versioned JSON in a TEXT column): the master key wrapped by a KEK (from the password or the
//   recovery code). The KDF parameters travel inside.
// • FIELD payload (compact string "eutc2.<iv>.<ct>"): title/body encrypted with AAD
//   "eutimea:note_pages:<pageId>:<field>:v2": transplanting ciphertext between rows/fields (or between TABLES)
//   fails in GCM. The e2e regime only encrypts note_pages, so the table is always fixed here: whoever calls this
//   function still passes only pageId/field, as always.
//   Format MOVED to shared/fieldCrypto.ts (docs/ENCRYPTION.md): the Worker encrypts in the 'server' regime with the
//   SAME payload, so both ends use a single implementation. Here we only translate the error to the type this
//   module already exposes (EutCryptoError), so no consumer of `decryptField` from here needs to know that
//   underneath changed.
// The worker stores and returns all of this without understanding any of it (e2e regime; in the server regime it
// understands and decrypts, see worker/lib/contentCrypto.ts).

import { randomBytes, toB64, fromB64, EutCryptoError } from "./bytes";
import { kekFromPassword, kekFromRecovery, PBKDF2_ITER, type KdfParams } from "./kdf";
import {
  encryptField as encryptFieldShared,
  decryptField as decryptFieldShared,
  isEncryptedField as isEncryptedFieldShared,
  FieldCryptoError,
} from "@shared/fieldCrypto";

export type KeyEnvelope = {
  v: 1;
  alg: "A256GCM";
  kdf: KdfParams;
  iv: string;
  ct: string;
};

const GCM = (iv: Uint8Array, aad?: Uint8Array): AesGcmParams => ({
  name: "AES-GCM",
  iv: iv as BufferSource,
  ...(aad ? { additionalData: aad as BufferSource } : {}),
});

async function kekFor(
  params: KdfParams,
  secret: { password?: string; recoveryBytes?: Uint8Array },
): Promise<CryptoKey> {
  if (params.name === "PBKDF2") {
    if (secret.password == null) throw new EutCryptoError("bad-key", "envelope pede senha");
    return kekFromPassword(secret.password, fromB64(params.salt), params.iter);
  }
  if (secret.recoveryBytes == null) throw new EutCryptoError("bad-key", "envelope pede recovery code");
  return kekFromRecovery(secret.recoveryBytes, fromB64(params.salt));
}

/** Generates the master key (256 bits) as raw bytes: it only exists in plaintext in the caller's memory. */
export function generateMasterKeyBytes(): Uint8Array {
  return randomBytes(32);
}

export async function wrapMasterKey(
  mkBytes: Uint8Array,
  secret: { password: string } | { recoveryBytes: Uint8Array },
): Promise<KeyEnvelope> {
  const salt = randomBytes(16);
  const kdf: KdfParams =
    "password" in secret
      ? { name: "PBKDF2", hash: "SHA-256", iter: PBKDF2_ITER, salt: toB64(salt) }
      : { name: "HKDF", salt: toB64(salt) };
  const kek = await kekFor(
    kdf,
    "password" in secret ? { password: secret.password } : { recoveryBytes: secret.recoveryBytes },
  );
  const iv = randomBytes(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt(GCM(iv), kek, mkBytes as BufferSource));
  return { v: 1, alg: "A256GCM", kdf, iv: toB64(iv), ct: toB64(ct) };
}

export async function unwrapMasterKey(
  envelope: KeyEnvelope,
  secret: { password?: string; recoveryBytes?: Uint8Array },
): Promise<Uint8Array> {
  if (envelope.v !== 1 || envelope.alg !== "A256GCM") {
    throw new EutCryptoError("bad-version", `envelope v${String(envelope.v)} desconhecido`);
  }
  const kek = await kekFor(envelope.kdf, secret);
  try {
    const pt = await crypto.subtle.decrypt(GCM(fromB64(envelope.iv)), kek, fromB64(envelope.ct) as BufferSource);
    return new Uint8Array(pt);
  } catch {
    // GCM OperationError = wrong key (password/code) or corrupted envelope
    throw new EutCryptoError("bad-key", "não foi possível abrir o envelope");
  }
}

/** Imports key bytes as a NON-extractable AES-GCM CryptoKey (the form used in the app). */
export function importAesKey(bytes: Uint8Array, extractable = false): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", bytes as BufferSource, { name: "AES-GCM" }, extractable, [
    "encrypt",
    "decrypt",
  ]);
}

/** Scope key (e.g. "notes") wrapped by the MK: changing the password never re-encrypts content. */
export async function wrapScopeKey(scopeKeyBytes: Uint8Array, mk: CryptoKey): Promise<string> {
  const iv = randomBytes(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt(GCM(iv), mk, scopeKeyBytes as BufferSource));
  return JSON.stringify({ v: 1, alg: "A256GCM", iv: toB64(iv), ct: toB64(ct) });
}

export async function unwrapScopeKey(wrapped: string, mk: CryptoKey): Promise<Uint8Array> {
  let parsed: { v?: number; iv?: string; ct?: string };
  try {
    parsed = JSON.parse(wrapped) as { v?: number; iv?: string; ct?: string };
  } catch {
    throw new EutCryptoError("bad-payload", "wrapped_key malformada");
  }
  if (parsed.v !== 1 || !parsed.iv || !parsed.ct)
    throw new EutCryptoError("bad-version", "wrapped_key de versão desconhecida");
  try {
    const pt = await crypto.subtle.decrypt(GCM(fromB64(parsed.iv)), mk, fromB64(parsed.ct) as BufferSource);
    return new Uint8Array(pt);
  } catch {
    throw new EutCryptoError("bad-key", "não foi possível abrir a chave de escopo");
  }
}

// --- field payload (implementation in shared/fieldCrypto.ts) ---

// fixed table: the e2e regime only exists for note_pages (docs/ENCRYPTION.md): there is no other table for this
// module to encrypt, so it is not worth asking callers here for that parameter.
const NOTES_TABLE = "note_pages";

export async function encryptField(plain: string, key: CryptoKey, pageId: string, field: string): Promise<string> {
  return encryptFieldShared(plain, key, NOTES_TABLE, pageId, field);
}

export async function decryptField(payload: string, key: CryptoKey, pageId: string, field: string): Promise<string> {
  try {
    return await decryptFieldShared(payload, key, NOTES_TABLE, pageId, field);
  } catch (e) {
    // translates to this module's error (same codes): whoever already tests `code(e) === "bad-key"` against
    // EutCryptoError (tests/crypto.test.ts) sees no difference.
    if (e instanceof FieldCryptoError) throw new EutCryptoError(e.code, e.message);
    throw e;
  }
}

export const isEncryptedField = isEncryptedFieldShared;
