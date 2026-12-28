// src/features/writing/search.ts: search inside the Notebook (client-side, no new endpoint).
//
// Why it exists: until now the Notebook had NO search at all. With the ceiling of 500 nodes per account, that turns
// the place into a graveyard: writing is easy, finding again is impossible. The whole tree already comes loaded in
// memory (GET /writing returns the bodies), so it can be found without asking the server anything.
//
// Pure on purpose: vitest runs in node, without DOM. The component only draws what comes out of here.

import { foldForSearch, foldSimple } from "@shared/text";

/**
 * Page already folded, ready to compare. Built ONCE per server response, never per keystroke, otherwise folding 500
 * bodies on each character freezes the field.
 */
export interface Indexed {
  id: string;
  kind: "folder" | "page";
  title: string;
  body: string;
  foldedTitle: string;
  foldedBody: string;
  /** folded index → original body index, so the excerpt comes out with the right accents and case */
  bodyMap: number[];
}

export interface Hit {
  id: string;
  /** body excerpt with the term in the middle; empty when the match was only in the title */
  snippet: string;
  /** position of the term INSIDE `snippet` (to highlight without searching again) */
  at: number;
  len: number;
  inTitle: boolean;
}

/**
 * Ceiling per page: the body goes up to 100k, and folding all of 500 pages would be expensive in memory with no
 * real gain: whoever wrote 30 thousand characters on a page finds it by its beginning.
 */
const SCAN_MAX = 30_000;
const AROUND = 44; // context characters on each side of the term

export function buildIndex(pages: { id: string; kind: "folder" | "page"; title: string; body: string }[]): Indexed[] {
  return pages.map((p) => {
    const body = p.body.slice(0, SCAN_MAX);
    const folded = foldForSearch(body);
    return {
      id: p.id,
      kind: p.kind,
      title: p.title,
      body,
      foldedTitle: foldSimple(p.title),
      foldedBody: folded.folded,
      bodyMap: folded.map,
    };
  });
}

export function searchPages(index: Indexed[], query: string, limit = 40): Hit[] {
  const q = foldSimple(query.trim());
  if (!q) return [];
  const out: Hit[] = [];

  for (const item of index) {
    const inTitle = item.foldedTitle.includes(q);
    // indexOf, not regex: the term is typed by the person and would become an invalid pattern (or ReDoS)
    const at = item.foldedBody.indexOf(q);

    if (!inTitle && at === -1) continue;

    if (at === -1) {
      out.push({ id: item.id, snippet: "", at: 0, len: 0, inTitle });
    } else {
      // goes back to the ORIGINAL text through the offset bridge: without it the excerpt comes out shifted exactly
      // on accented words, which in Portuguese are almost all of them
      const start = item.bodyMap[at] ?? 0;
      const endFolded = Math.min(at + q.length, item.bodyMap.length) - 1;
      const end = (item.bodyMap[endFolded] ?? start) + 1;

      const from = Math.max(0, start - AROUND);
      const to = Math.min(item.body.length, end + AROUND);
      const prefix = from > 0 ? "…" : "";
      const suffix = to < item.body.length ? "…" : "";
      out.push({
        id: item.id,
        snippet: prefix + item.body.slice(from, to).replace(/\s+/g, " ") + suffix,
        at: prefix.length + (start - from),
        len: end - start,
        inTitle,
      });
    }
    if (out.length >= limit) break;
  }

  // title matches first: it is usually what the person is looking for
  return out.sort((a, b) => Number(b.inTitle) - Number(a.inTitle));
}
