// src/lib/crypto/bytes.ts — utilidades de bytes/base64 do módulo de cifra. Puro, sem DOM.

export function randomBytes(n: number): Uint8Array {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return b;
}

export function toB64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]!);
  return btoa(s);
}

export function fromB64(s: string): Uint8Array {
  const raw = atob(s);
  const b = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) b[i] = raw.charCodeAt(i);
  return b;
}

// b64url (payloads compactos em coluna TEXT): sem +/ nem padding
export function toB64u(b: Uint8Array): string {
  return toB64(b).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64u(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  return fromB64(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
}

export const utf8 = {
  enc: (s: string): Uint8Array => new TextEncoder().encode(s),
  dec: (b: Uint8Array): string => new TextDecoder().decode(b),
};

/** Erro NOMEADO do módulo: quem chama distingue "senha errada" de bug. */
export class EutCryptoError extends Error {
  code: "bad-key" | "bad-payload" | "bad-version";
  constructor(code: "bad-key" | "bad-payload" | "bad-version", msg: string) {
    super(msg);
    this.name = "EutCryptoError";
    this.code = code;
  }
}
