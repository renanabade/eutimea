// shared/text.ts: text folding for SEARCH and COMPARISON (pure, no DOM, no dependency).
//
// "Folding" = lowercasing and stripping accents, so "cafe" finds "café" and "CAFÉ" finds "cafe". The detail that
// requires code instead of a one-liner: search must return the ORIGINAL SNIPPET (with accents and the case the
// person typed: it is user data, CONTRACTS §8). Since folding can change the length, we keep a MAP from folded
// index → original index; without it the highlight is offset exactly on accented words, which in Portuguese are the
// majority.

/**
 * Folded text + positional map back to the original. `map[i]` = index, in the original, of the character that
 * produced `folded[i]`. `map` has the same length as `folded`.
 */
export interface Folded {
  folded: string;
  map: number[];
}

/**
 * Folding that preserves offsets. Iterates by CODE POINT (`for..of`), not by UTF-16 unit: emoji and other surrogate
 * pairs count as a single character, otherwise the map drifts after them.
 */
export function foldForSearch(s: string): Folded {
  let folded = "";
  const map: number[] = [];
  let i = 0; // index in UTF-16 UNITS in the original (what slice/indexOf use)
  for (const ch of s) {
    // NFD splits the letter from the accent; the first code point is the base letter.
    const base = ch.normalize("NFD")[0]!.toLowerCase();
    // toLowerCase may yield more than one character (e.g. "İ"): all point to the same original.
    for (const c of base) {
      folded += c;
      map.push(i);
    }
    i += ch.length;
  }
  return { folded, map };
}

/** Simple folding, without a map, to compare/deduplicate names (exercise autocomplete). */
export function foldSimple(s: string): string {
  let out = "";
  for (const ch of s) out += ch.normalize("NFD")[0]!.toLowerCase();
  return out;
}
