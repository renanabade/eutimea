// src/lib/crypto/recovery.ts: the recovery code: 128 bits → Crockford Base32 in 8 groups of 4 (without the
// ambiguous I/L/O/U). Shown ONCE; getting the code wrong = GCM failure on unwrap (there is no separate verifier to
// leak information).

import { randomBytes, EutCryptoError } from "./bytes";

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford

export function generateRecoveryCode(): { code: string; bytes: Uint8Array } {
  const bytes = randomBytes(16); // 128 bits
  let bits = 0;
  let acc = 0;
  let out = "";
  for (const byte of bytes) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(acc >> bits) & 31];
    }
  }
  if (bits > 0) out += ALPHABET[(acc << (5 - bits)) & 31];
  // 26 chars → pad to 32 with readable groups of 4? No: 128 bits = 25.6 chars → 26. We format the 26 in groups of 4
  // (the last has 2), but EQUAL groups are easier to check; so generate 160 bits? No: we keep 128 and group 26
  // chars as 6×4+2. Decision: readability wins: groups of 4 with a short remainder at the end.
  const groups = out.match(/.{1,4}/g)!;
  return { code: groups.join("-"), bytes };
}

/** Normalizes what the user typed: case, separators and Crockford's ambiguous characters (I/L→1, O→0). */
export function normalizeRecoveryCode(input: string): string {
  return input
    .toUpperCase()
    .replace(/[\s-]+/g, "")
    .replace(/[IL]/g, "1")
    .replace(/O/g, "0");
}

/** Turns the typed code back into bytes (for HKDF). Rejects a foreign alphabet with a named error. */
export function recoveryCodeToBytes(input: string): Uint8Array {
  const s = normalizeRecoveryCode(input);
  if (s.length === 0 || /[^0-9A-HJKMNP-TV-Z]/.test(s)) {
    throw new EutCryptoError("bad-payload", "recovery code malformado");
  }
  let bits = 0;
  let acc = 0;
  const out: number[] = [];
  for (const ch of s) {
    acc = (acc << 5) | ALPHABET.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 255);
    }
  }
  return new Uint8Array(out.slice(0, 16));
}
