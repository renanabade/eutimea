// State already written in a replica's `docs` table, as JSON per key. Read at the start of the pull (under the
// cross-tab sync lock), it lets each page re-encrypt and write only what changed, instead of deleting and
// re-encrypting the whole replica.

export type ReplicaBaseline = Map<string, string>;

export function replicaBaseline<T>(docs: readonly T[], keyOf: (doc: T) => string): ReplicaBaseline {
  return new Map(docs.map((doc) => [keyOf(doc), JSON.stringify(doc)]));
}

/**
 * Without a baseline, rewrites everything (`removed: null` = clear the table first). `commit` only after the
 * transaction succeeds, so the baseline never gets ahead of what is on disk.
 */
export function replicaDelta<T>(values: readonly T[], keyOf: (doc: T) => string, baseline?: ReplicaBaseline) {
  const next: ReplicaBaseline = new Map(values.map((doc) => [keyOf(doc), JSON.stringify(doc)]));
  if (!baseline) return { changed: values, removed: null, commit: () => {} };
  return {
    changed: values.filter((doc) => {
      const key = keyOf(doc);
      return baseline.get(key) !== next.get(key);
    }),
    removed: [...baseline.keys()].filter((key) => !next.has(key)),
    commit: () => {
      baseline.clear();
      for (const [key, json] of next) baseline.set(key, json);
    },
  };
}
