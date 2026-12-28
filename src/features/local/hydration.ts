// src/features/local/hydration.ts — fonte compartilhada que passou a ser acessível.
// Aceitar um convite só reversiona a linha da fonte: itens e marcações antigos ficam com versões
// abaixo do cursor de quem entrou, e o pull incremental nunca os traz (a lista abre vazia).
// Esta leitura limitada (0..until) do mesmo feed autorizado traz só o que falta dessas fontes,
// sem mexer no cursor normal nem na fila. Mesmo desenho das réplicas de Listas, Notas e Ciclo.

export type HydrationCheckpoint = { accessible: string[]; hydrated?: string[] };
type HydrationPage<D> = {
  documents: D[];
  accessible_source_ids: string[];
  after: number;
  until: number;
  has_more: boolean;
};

/** Fontes ainda não hidratadas que continuam acessíveis no manifesto da página. */
export const keepHydrated = (state: HydrationCheckpoint, accessible: string[]) =>
  (state.hydrated ?? []).filter((id) => accessible.includes(id));

export async function hydrateAccessibleSources<D extends { source_id: string; version: number }>(options: {
  state: HydrationCheckpoint;
  canonical: D[];
  until: number;
  pull: (query: { after: number; until: number; limit: number }) => Promise<HydrationPage<D>>;
  key: (doc: D) => string;
  /** Grava os documentos e depois o checkpoint (com `hydrated`), nessa ordem. */
  save: (canonical: D[]) => Promise<void>;
  error: (code: "sync_page_limit" | "invalid_pull_response") => Error;
}): Promise<D[]> {
  const { state, until } = options;
  // Checkpoints antigos não têm o marcador: reconciliam também as fontes que já eram acessíveis.
  const pending = new Set(state.accessible.filter((id) => !state.hydrated?.includes(id)));
  if (!pending.size) return options.canonical;
  const complete = new Set(pending);
  let canonical = options.canonical,
    after = 0;
  for (let pages = 0; ;) {
    if (++pages > 1000) throw options.error("sync_page_limit");
    const page = await options.pull({ after, until, limit: 100 });
    if (
      page.documents.length > 100 ||
      page.after < after ||
      page.until !== until ||
      page.after > until ||
      (page.has_more && page.after === after)
    )
      throw options.error("invalid_pull_response");
    const allowed = new Set(page.accessible_source_ids);
    for (const id of complete) if (!allowed.has(id)) complete.delete(id);
    const map = new Map(canonical.filter((doc) => allowed.has(doc.source_id)).map((doc) => [options.key(doc), doc]));
    for (const document of page.documents) {
      if (!pending.has(document.source_id) || !allowed.has(document.source_id)) continue;
      const key = options.key(document),
        previous = map.get(key);
      if (!previous || document.version >= previous.version) map.set(key, document);
    }
    canonical = [...map.values()];
    state.accessible = page.accessible_source_ids;
    state.hydrated = keepHydrated(state, page.accessible_source_ids);
    if (!page.has_more) state.hydrated.push(...complete);
    // O marcador só é publicado depois dos documentos. Uma interrupção repete esta leitura limitada;
    // IDs e versões se fundem em vez de duplicar.
    await options.save(canonical);
    if (!page.has_more) return canonical;
    after = page.after;
  }
}
