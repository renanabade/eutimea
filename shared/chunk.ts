// shared/chunk.ts: pure slicer to respect D1's cap of ~100 parameters per statement.
//
// D1 rejects a statement with too many bound parameters (~100). A large list of ids in an
// `IN (?,?,…)` blows past that cap (see LIMITS.sources = 200). This helper splits the list into N
// chunks of at most `size`: each chunk fits in a single IN, and the caller merges the results.

/** Splits `arr` into chunks of at most `size`. Pure, no side effects; returns `[]` for empty. */
export function chunk<T>(arr: readonly T[], size: number): T[][] {
  if (!Number.isInteger(size) || size < 1) throw new Error("chunk: size deve ser inteiro >= 1");
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}
