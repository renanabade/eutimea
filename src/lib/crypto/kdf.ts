// src/lib/crypto/kdf.ts — derivação de KEK (a chave que embrulha a master key).
// Senha → PBKDF2-SHA256 600k (roda no BROWSER; o teto de 100k é do workerd, não daqui).
// Recovery code → HKDF-SHA256 (128 bits de entropia plena não precisam de KDF caro).
// Os parâmetros viajam NO ENVELOPE — conta antiga abre mesmo se o padrão subir depois.

import { utf8 } from "./bytes";

export const PBKDF2_ITER = 600_000;

export type KdfParams =
  { name: "PBKDF2"; hash: "SHA-256"; iter: number; salt: string } | { name: "HKDF"; salt: string };

export async function kekFromPassword(password: string, saltBytes: Uint8Array, iter: number): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", utf8.enc(password) as BufferSource, "PBKDF2", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", iterations: iter, salt: saltBytes as BufferSource },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function kekFromRecovery(codeBytes: Uint8Array, saltBytes: Uint8Array): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", codeBytes as BufferSource, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: saltBytes as BufferSource,
      info: utf8.enc("eutimea:mk-wrap:v1") as BufferSource,
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}
