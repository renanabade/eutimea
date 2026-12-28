// worker/lib/access.ts: access to a source in the SHARED world (phase 1, 2026-07-06).
//
// CONTRACT §9 ("every query filters by user_id") evolves here, in one place only: a source is accessible if the
// user is the OWNER (sources.user_id) or a MEMBER (source_members). EVERY route that touches a
// source/item/completion goes through this function: never reimplement the criterion inline (that is how an
// oversight becomes a leak between accounts).

export type SourceRole = "owner" | "member";

export interface SourceAccess {
  role: SourceRole;
  /**
   * source owner: items created by a member store the OWNER's user_id (the source is the home; limits and per-owner
   * queries stay consistent).
   */
  ownerId: string;
  /**
   * source type (e.g. 'reading_list'): free in this SAME query, so that type-specific rules (e.g. checking "read"
   * clears the highlight, CONTRACTS §6) need no separate SELECT. Absent in noteAccess (a Notebook node has no
   * "source type").
   */
  type?: string;
  /** Calendar subscribed by link (#75): read-only for events, exceptions and import. */
  subscribed?: boolean;
}

/**
 * The user's role in the source, or null if it does not exist / is not theirs / is not shared with them. Single
 * query, always scoped by BOTH ids (CONTRACTS §9).
 */
export async function sourceAccess(db: D1Database, sourceId: string, userId: string): Promise<SourceAccess | null> {
  const row = await db
    .prepare(
      `SELECT s.user_id AS owner_id, s.type AS type,
              CASE WHEN s.user_id = ?2 THEN 'owner' ELSE 'member' END AS role
       FROM sources s
       LEFT JOIN source_members m ON m.source_id = s.id AND m.user_id = ?2
       WHERE s.id = ?1 AND (s.user_id = ?2 OR m.user_id IS NOT NULL)`,
    )
    .bind(sourceId, userId)
    .first<{ owner_id: string; role: SourceRole; type: string }>();
  if (!row) return null;
  // Only a calendar can be a link subscription; the other sources do not pay for the query.
  const subscribed =
    row.type === "calendar" &&
    !!(await db.prepare("SELECT 1 FROM calendar_subscriptions WHERE source_id = ?1").bind(sourceId).first());
  return { role: row.role, ownerId: row.owner_id, type: row.type, subscribed };
}

/**
 * Ids of SHARED sources the user sees from BOTH ends (those others shared with them, as a member, AND their own
 * that have guests), to widen completion queries ("who checked it") without opening the rest of the database. In a
 * shared source the completion is common state: seeing who checked it applies to the owner and the member.
 */
export async function sharedSourceIds(db: D1Database, userId: string): Promise<string[]> {
  const rows = await db
    .prepare(
      `SELECT source_id FROM source_members WHERE user_id = ?1
       UNION
       SELECT m.source_id FROM source_members m
       JOIN sources s ON s.id = m.source_id
       WHERE s.user_id = ?1`,
    )
    .bind(userId)
    .all<{ source_id: string }>();
  return rows.results.map((r) => r.source_id);
}

// --- Notebook (note_pages): SAME §9 contract, but the unit is the tree NODE ---
// Sharing a FOLDER shares the subtree: a node's access goes UP through its ancestors. Every note_pages route other
// than "create at my root" goes through noteAccess: never check `user_id = ?` inline on a page that may belong to a
// shared branch (it would leak the diary).

/**
 * The user's role on THIS Notebook node, or null if it does not exist / is not theirs / nor from a branch shared
 * with them. They are OWNER if the page is theirs; MEMBER if they appear in note_page_members of the node itself OR
 * of any ANCESTOR (the shared folder carries its descendants). The CTE walks up the parent_id chain (UNION dedup →
 * terminates even with a pre-guard cycle); the tree has a single owner (isValidParent blocks another owner's parent
 * on POST and on PATCH-move). The recursive step STILL filters by the page's owner (defense in depth, like
 * wouldCycle): if a parent_id points to ANOTHER account (future bug / poisoned row), the walk STOPS at the boundary
 * and a membership in the other account's tree does NOT leak this owner's page.
 */
export async function noteAccess(db: D1Database, pageId: string, userId: string): Promise<SourceAccess | null> {
  const row = await db
    .prepare(noteAccessQuery("np.user_id AS owner_id, CASE WHEN np.user_id=?2 THEN 'owner' ELSE 'member' END AS role"))
    .bind(pageId, userId)
    .first<{ owner_id: string; role: SourceRole }>();
  return row ? { role: row.role, ownerId: row.owner_id } : null;
}

/** Internal, static projection only. Read the row and authorize it in the same statement,
 * so a membership revoked between separate queries cannot expose private content. */
export function noteAccessQuery(projection: string): string {
  return `WITH RECURSIVE chain(id, parent_id) AS (
         SELECT id, parent_id FROM note_pages WHERE id = ?1
         UNION
         SELECT np.id, np.parent_id FROM note_pages np JOIN chain c ON np.id = c.parent_id
         WHERE np.user_id = (SELECT user_id FROM note_pages WHERE id = ?1)
       )
       SELECT ${projection} FROM note_pages np
       WHERE np.id=?1 AND (np.user_id=?2 OR EXISTS(
           SELECT 1 FROM note_page_members m JOIN chain c ON c.id = m.note_page_id
           WHERE m.user_id = ?2
         ))`;
}
