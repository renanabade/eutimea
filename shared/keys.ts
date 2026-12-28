// shared/keys.ts — FONTE ÚNICA da chave canônica de conclusão.
//
// CONTRACTS.md §2–3: existe UMA linha por (fonte, ocorrência, item) em completion_log.
// A chave é `${sourceId}|${occurrenceKey}|${itemKey}`. Worker e client importam DAQUI —
// nunca remontar a string à mão em outro lugar (foi assim que o firelink divergiu).

export const KEY_SEP = "|" as const;

/** Monta a chave canônica. occurrenceKey vem de shared/occurrence.ts. */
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

/** Quebra a chave de volta nas 3 partes. Lança se não tiver exatamente 2 separadores. */
export function parseKey(key: string): ParsedKey {
  const parts = key.split(KEY_SEP);
  if (parts.length !== 3) {
    throw new Error(`chave de conclusão inválida: "${key}" (esperado 3 partes separadas por "${KEY_SEP}")`);
  }
  const [sourceId, occurrenceKey, itemKey] = parts as [string, string, string];
  return { sourceId, occurrenceKey, itemKey };
}

/** A chave pertence ao escopo `prefix`? Mesma regra do servidor (GET /completion,
 *  `scope_key LIKE prefix%`): a OCORRÊNCIA começa com o prefixo. Um escopo de semana
 *  ("week-2026-09-21") cobre as chaves de cada dia dela ("week-2026-09-21-dow-2"); exigir a
 *  ocorrência inteira igual ao prefixo deixava a página do Ritmo sem nenhuma marca local. */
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
