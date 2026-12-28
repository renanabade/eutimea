// worker/lib/safeEqual.ts — comparação de segredo em tempo constante (evita side-channel de timing
// numa comparação ingênua `a === b`, que retorna no primeiro byte diferente). Compara os HASHES
// (SHA-256) dos dois valores, byte a byte com OR acumulado (nunca `return` cedo) — mesmo truque já
// usado pra sessão (worker/auth/session.ts hashToken): o hash tem tamanho FIXO, então nem o
// comprimento do segredo original vaza pelo tempo de comparação.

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
