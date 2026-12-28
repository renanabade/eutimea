// shared/chunk.ts — fatiador puro p/ respeitar o teto de ~100 parâmetros por statement do D1.
//
// D1 recusa um statement com muitos parâmetros ligados (~100). Uma lista grande de ids num
// `IN (?,?,…)` estoura esse teto (ver LIMITS.sources = 200). Este helper quebra a lista em N
// blocos de no máximo `size` — cada bloco cabe num único IN, e o chamador une os resultados.

/** Divide `arr` em blocos de no máximo `size`. Puro, sem efeito colateral; devolve `[]` p/ vazio. */
export function chunk<T>(arr: readonly T[], size: number): T[][] {
  if (!Number.isInteger(size) || size < 1) throw new Error("chunk: size deve ser inteiro >= 1");
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}
