// worker/lib/safeEqual.ts: constant-time secret comparison (avoids the timing side channel of a naive `a === b`,
// which returns at the first differing byte). Compares the HASHES (SHA-256) of both values, byte by byte with
// accumulated OR (never an early `return`), the same trick already used for sessions (worker/auth/session.ts
// hashToken): the hash has a FIXED size, so not even the length of the original secret leaks through comparison
// time.

export async function safeEqualStrings(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const va = new Uint8Array(ha);
  const vb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < va.length; i++) diff |= va[i]! ^ vb[i]!;
  return diff === 0;
}
