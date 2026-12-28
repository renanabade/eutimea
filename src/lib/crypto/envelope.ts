// src/lib/crypto/envelope.ts — o coração do módulo.
// • Envelope de CHAVE (JSON versionado em coluna TEXT): a master key embrulhada por uma KEK
//   (da senha ou do recovery code). Os parâmetros do KDF viajam dentro.
// • Payload de CAMPO (string compacta "eutc2.<iv>.<ct>"): title/body cifrados com AAD
//   "eutimea:note_pages:<pageId>:<campo>:v2" — transplantar ciphertext entre linhas/campos (ou
//   entre TABELAS) falha no GCM. O regime e2e só cifra note_pages, então a tabela é sempre fixa
//   aqui — quem chama esta função continua passando só pageId/campo, como sempre.
//   Formato MOVIDO para shared/fieldCrypto.ts (docs/ENCRYPTION.md): o Worker cifra em regime
//   'server' com o MESMO payload, então as duas pontas usam uma implementação só. Aqui só
//   traduzimos o erro pro tipo que este módulo já expõe (EutCryptoError), pra ninguém que
//   consome `decryptField` daqui precisar saber que por baixo mudou.
// O worker guarda e devolve tudo isso sem entender nada (regime e2e — regime server ele entende
// e decifra, ver worker/lib/contentCrypto.ts).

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

/** Gera a master key (256 bits) em bytes crus — só existe em claro na memória de quem chama. */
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
    // OperationError do GCM = chave errada (senha/código) ou envelope corrompido
    throw new EutCryptoError("bad-key", "não foi possível abrir o envelope");
  }
}

/** Importa bytes de chave como CryptoKey AES-GCM NÃO-extraível (forma de uso no app). */
export function importAesKey(bytes: Uint8Array, extractable = false): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", bytes as BufferSource, { name: "AES-GCM" }, extractable, [
    "encrypt",
    "decrypt",
  ]);
}

/** Chave de escopo (ex.: "notes") embrulhada pela MK — trocar senha nunca re-cifra conteúdo. */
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

// ── payload de campo (implementação em shared/fieldCrypto.ts) ──────────────────────────────

// tabela fixa: o regime e2e só existe pra note_pages (docs/ENCRYPTION.md) — não há outra tabela
// pra este módulo cifrar, então não vale pedir esse parâmetro a quem chama daqui.
const NOTES_TABLE = "note_pages";

export async function encryptField(plain: string, key: CryptoKey, pageId: string, field: string): Promise<string> {
  return encryptFieldShared(plain, key, NOTES_TABLE, pageId, field);
}

export async function decryptField(payload: string, key: CryptoKey, pageId: string, field: string): Promise<string> {
  try {
    return await decryptFieldShared(payload, key, NOTES_TABLE, pageId, field);
  } catch (e) {
    // traduz pro erro deste módulo (mesmos códigos) — quem já testa `code(e) === "bad-key"`
    // contra EutCryptoError (tests/crypto.test.ts) não vê diferença nenhuma.
    if (e instanceof FieldCryptoError) throw new EutCryptoError(e.code, e.message);
    throw e;
  }
}

export const isEncryptedField = isEncryptedFieldShared;
