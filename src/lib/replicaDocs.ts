// Estado já gravado na tabela `docs` de uma réplica, como JSON por chave. Lida no início do pull
// (sob a trava de sync entre abas), deixa cada página recifrar e gravar só o que mudou, em vez de
// apagar e recifrar a réplica inteira.

export type ReplicaBaseline = Map<string, string>;

export function replicaBaseline<T>(docs: readonly T[], keyOf: (doc: T) => string): ReplicaBaseline {
  return new Map(docs.map((doc) => [keyOf(doc), JSON.stringify(doc)]));
}

/** Sem linha de base, regrava tudo (`removed: null` = limpar a tabela antes). `commit` só depois
 *  da transação dar certo, para a linha de base nunca adiantar o que está no disco. */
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
