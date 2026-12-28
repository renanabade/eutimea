// src/lib/crypto/recovery.ts — o código de recuperação: 128 bits → Base32 Crockford em
// 8 grupos de 4 (sem I/L/O/U ambíguos). Mostrado UMA vez; errar o código = falha de GCM
// no unwrap (não existe verifier separado pra vazar informação).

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
  // 26 chars → completa a 32 com grupos de 4 legíveis? Não: 128 bits = 25.6 chars → 26.
  // Formatamos os 26 em grupos de 4 (o último tem 2) — mas grupos IGUAIS são mais fáceis de
  // conferir; então geramos 160 bits? Não: mantemos 128 e agrupamos 26 chars como 6×4+2.
  // Decisão: legibilidade vence — grupos de 4 com resto curto no fim.
  const groups = out.match(/.{1,4}/g)!;
  return { code: groups.join("-"), bytes };
}

/** Normaliza o que o usuário digitou: caixa, separadores e os ambíguos de Crockford (I/L→1, O→0). */
export function normalizeRecoveryCode(input: string): string {
  return input
    .toUpperCase()
    .replace(/[\s-]+/g, "")
    .replace(/[IL]/g, "1")
    .replace(/O/g, "0");
}

/** Volta o código digitado a bytes (pro HKDF). Rejeita alfabeto estranho com erro nomeado. */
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
