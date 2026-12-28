// shared/keys.ts: SINGLE SOURCE of the canonical completion key.
//
// CONTRACTS.md §2–3: there is ONE row per (source, occurrence, item) in completion_log.
// The key is `${sourceId}|${occurrenceKey}|${itemKey}`. Worker and client import from HERE:
// never rebuild the string by hand elsewhere (that is how firelink diverged).

export const KEY_SEP = "|" as const;

/** Builds the canonical key. occurrenceKey comes from shared/occurrence.ts. */
export function sourceKey(sourceId: string, occurrenceKey: string, itemKey: string): string {
  assertNoSep(sourceId, "sourceId");
  assertNoSep(occurrenceKey, "occurrenceKey");
  assertNoSep(itemKey, "itemKey");
  return `${sourceId}${KEY_SEP}${occurrenceKey}${KEY_SEP}${itemKey}`;
}

export interface ParsedKey {
  sourceId: string;
  occurrenceKey: string;
  itemKey: string;
}

/** Splits the key back into its 3 parts. Throws if it does not have exactly 2 separators. */
export function parseKey(key: string): ParsedKey {
  const parts = key.split(KEY_SEP);
  if (parts.length !== 3) {
    throw new Error(`chave de conclusão inválida: "${key}" (esperado 3 partes separadas por "${KEY_SEP}")`);
  }
  const [sourceId, occurrenceKey, itemKey] = parts as [string, string, string];
  return { sourceId, occurrenceKey, itemKey };
}

/**
 * Does the key belong to scope `prefix`? Same rule as the server (GET /completion,
 *  `scope_key LIKE prefix%`): the OCCURRENCE starts with the prefix. A week scope
 *  ("week-2026-09-21") covers the keys of each of its days ("week-2026-09-21-dow-2"); requiring the
 *  whole occurrence to equal the prefix left the Rhythm page with no local checks at all.
 */
export function inScope(key: string, prefix: string): boolean {
  if (prefix === "") return true;
  try {
    return parseKey(key).occurrenceKey.startsWith(prefix);
  } catch {
    return false;
  }
}

function assertNoSep(value: string, field: string): void {
  if (value.includes(KEY_SEP)) {
    throw new Error(`${field} não pode conter o separador "${KEY_SEP}": "${value}"`);
  }
}
