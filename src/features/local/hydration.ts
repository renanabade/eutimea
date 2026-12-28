// src/features/local/hydration.ts: a shared source that has become accessible. Accepting an invitation only
// re-versions the source row: old items and checks stay with versions below the newcomer's cursor, and the
// incremental pull never brings them (the list opens empty). This bounded read (0..until) of the same authorized
// feed brings only what is missing from those sources, without touching the normal cursor or the queue. Same design
// as the Lists, Notes and Cycle replicas.

export type HydrationCheckpoint = { accessible: string[]; hydrated?: string[] };
type HydrationPage<D> = {
  documents: D[];
  accessible_source_ids: string[];
  after: number;
  until: number;
  has_more: boolean;
};

/** Sources not hydrated yet that are still accessible in the page manifest. */
export const keepHydrated = (state: HydrationCheckpoint, accessible: string[]) =>
  (state.hydrated ?? []).filter((id) => accessible.includes(id));

export async function hydrateAccessibleSources<D extends { source_id: string; version: number }>(options: {
  state: HydrationCheckpoint;
  canonical: D[];
  until: number;
  pull: (query: { after: number; until: number; limit: number }) => Promise<HydrationPage<D>>;
  key: (doc: D) => string;
  /** Writes the documents and then the checkpoint (with `hydrated`), in that order. */
  save: (canonical: D[]) => Promise<void>;
  error: (code: "sync_page_limit" | "invalid_pull_response") => Error;
}): Promise<D[]> {
  const { state, until } = options;
  // Old checkpoints do not have the marker: they also reconcile sources that were already accessible.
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
    // The marker is only published after the documents. An interruption repeats this bounded read; IDs and versions
    // merge instead of duplicating.
    await options.save(canonical);
    if (!page.has_more) return canonical;
    after = page.after;
  }
}
