// worker/routes/writing.ts: "Writing": CRUD of the folder→page tree (note_pages). user_id scope in every query
// (CONTRACTS §9). The UI reuses the note's autosave surface; here the body persists straight into the row (PATCH
// with client-side debounce).

import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import { noteImageUploadSchema } from "../../shared/noteImages";
import { readNoteImage, saveNoteImage } from "../writing/images";
import type { AppBindings, Env } from "../env";
import type { NotePage, NotePageMember } from "../../shared/types";
import { createNotePageSchema, updateNotePageSchema, encCommitSchema } from "../../shared/schemas";
import { LIMITS } from "../../shared/limits";
import { plainPairHash } from "../../shared/plainHash";
import { noteAccess } from "../lib/access";
import { getOrCreateDek, encryptField, decryptField } from "../lib/contentCrypto";
import { creditWritingDay, writesBody } from "../writing/days";

export const writingRoutes = new Hono<AppBindings>();

// Notebook images (CONTRACTS §20): the page body stores only the reference `[[image:ID]]`.
writingRoutes.get("/images/:imageId", async (c) => {
  const image = await readNoteImage(c.env, c.var.userId, c.req.param("imageId"));
  if (!image) return c.json({ error: "not_found" }, 404);
  return new Response(image.body, {
    headers: {
      "Content-Type": image.mime,
      "Cache-Control": "private, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
});

writingRoutes.post("/:id/images", zValidator("json", noteImageUploadSchema), async (c) => {
  const result = await saveNoteImage(c.env, c.var.userId, c.req.param("id"), c.req.valid("json"));
  if (!result.ok) return c.json({ error: result.error }, result.status);
  return c.json({ id: result.id }, 201);
});

const INVITE_DAYS = 7;
const nowIso = () => new Date().toISOString();
const newToken = () => (crypto.randomUUID() + crypto.randomUUID()).replace(/-/g, ""); // ~64 hex

export interface NotePageRow {
  id: string;
  user_id: string;
  parent_id: string | null;
  kind: string;
  title: string;
  body: string;
  position: number;
  updated_at: string;
  category_id: string | null; // 0017: link to an Area (life-area). NULL = loose folder.
  source_id: string | null; // 0020: link to a SOURCE (the create door lives there now).
  // 0019 (encryption at rest): PARALLEL columns. During the migration plaintext and ciphertext coexist; `enc=1`
  // only after the commit, and the flag is what rules the reader (never guess from content).
  title_enc: string | null;
  body_enc: string | null;
  enc: number;
  // 0042: WHO created the row. NULL in old rows = the owner (it was the only possibility). It differs from user_id
  // only when a guest creates inside a shared branch.
  created_by: string | null;
  // 0021: which REGIME encrypted this row: 'e2e' (the client, with its own key; the Worker never decrypts) or
  // 'server' (the Worker, with the account DEK, docs/ENCRYPTION.md). Matters only when enc=1; in plaintext rows
  // (enc=0) it is the column default and means nothing.
  enc_mode: "e2e" | "server";
}

/**
 * What goes over the wire: the contract's NotePage + the Area link (0017) + the encrypted fields (0019). Kept LOCAL
 * (does not pollute shared/types): the client decrypts and resolves the area.
 */
export type WireNotePage = NotePage & {
  category_id: string | null;
  source_id: string | null;
  title_enc: string | null;
  body_enc: string | null;
  enc: boolean;
};

/**
 * Parent guard: it must exist and belong to the SAME user. Without the second half one could hang a node in SOMEONE
 * ELSE's account: the GET filters by user_id, so the node would "vanish" for its owner and become unreachable
 * garbage.
 *
 * The `AND kind = 'folder'` that used to be here WAS DROPPED (2026-08-15). It guarded the old folder→page model;
 * since the screen started creating everything as `page` (nothing is born `folder`), it rejected with 422 exactly
 * the Notebook's normal operation, the "+" of a tree row. Page inside page is the model now, and the PATCH
 * anti-cycle check (wouldCycle) is still what protects the tree.
 */
export async function isValidParent(db: D1Database, parentId: string, userId: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 FROM note_pages WHERE id = ?1 AND user_id = ?2")
    .bind(parentId, userId)
    .first();
  return row !== null;
}

/**
 * Linking a folder to an Area (0017) is valid only if the category belongs to the user THEMSELVES (§9), otherwise
 * the folder would point to an area of another account (ghost link, unreachable).
 */
async function isValidCategory(db: D1Database, categoryId: string, userId: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 FROM categories WHERE id = ?1 AND user_id = ?2")
    .bind(categoryId, userId)
    .first();
  return row !== null;
}

/** 0020: same guard for the link to the SOURCE: only the user's own source (§9). */
async function isValidSource(db: D1Database, sourceId: string, userId: string): Promise<boolean> {
  const row = await db.prepare("SELECT 1 FROM sources WHERE id = ?1 AND user_id = ?2").bind(sourceId, userId).first();
  return row !== null;
}

/**
 * Moving into itself or into a descendant would create a cycle: the whole subtree disconnects from the root and
 * disappears from the GET (the client nests by parent_id starting from NULL). We walk up the ANCESTORS of the new
 * parent (WITH RECURSIVE, which D1/SQLite supports): if the moved node shows up on the path to the root, it is a
 * cycle. UNION (not UNION ALL): deduplicates and therefore TERMINATES even if the data already contains a pre-guard
 * cycle (the old PATCH accepted parent_id without checks), otherwise the CTE spins until D1 kills the query and a
 * legitimate move becomes a 500. The recursive step also filters by user_id (CONTRACTS §9): poisoned chains with
 * another user's parent stop at the boundary.
 */
export async function wouldCycle(
  db: D1Database,
  nodeId: string,
  newParentId: string,
  userId: string,
): Promise<boolean> {
  const row = await db
    .prepare(
      `WITH RECURSIVE ancestors(id, parent_id) AS (
       SELECT id, parent_id FROM note_pages WHERE id = ?1 AND user_id = ?3
       UNION
       SELECT np.id, np.parent_id FROM note_pages np
       JOIN ancestors a ON np.id = a.parent_id
       WHERE np.user_id = ?3
     )
     SELECT 1 FROM ancestors WHERE id = ?2 LIMIT 1`,
    )
    .bind(newParentId, nodeId, userId)
    .first();
  return row !== null;
}

/**
 * Builds the WIRE object from the raw row. In the 'server' regime (0021) encryption is an internal Worker detail:
 * it decrypts here with the DEK of the row's OWNER (r.user_id, NEVER the requester's, essential in a shared branch)
 * and returns title/body in plaintext, with enc=false and title_enc/body_enc null: the client does not know (and
 * need not know) it went through encryption. Exposing the server ciphertext as if it were e2e would confuse a
 * future e2e client, which would try to decrypt it with its OWN key and fail (keys from different regimes never
 * mix). In the 'e2e' regime the behavior is the usual one: it passes the blobs along untouched.
 */
export async function toNotePage(
  env: Env,
  db: D1Database,
  r: NotePageRow,
  shared?: { role: "member"; root: boolean; mine: boolean } | { role: "owner" },
): Promise<WireNotePage> {
  let title = r.title;
  let body = r.body;
  let titleEnc = r.title_enc ?? null;
  let bodyEnc = r.body_enc ?? null;
  let enc = r.enc === 1;

  if (enc && r.enc_mode === "server") {
    const dek = await getOrCreateDek(db, env, r.user_id);
    if (dek) {
      // each field decrypts independently (payload/AAD per field): one may be missing (never set)
      title = titleEnc ? await decryptField(titleEnc, dek, "note_pages", r.id, "title") : title;
      body = bodyEnc ? await decryptField(bodyEnc, dek, "note_pages", r.id, "body") : body;
      titleEnc = null;
      bodyEnc = null;
      enc = false; // transparent to the client: from its point of view, this is a plaintext page
    }
    // dek === null (CONTENT_KEK removed after rows were encrypted, an unusual configuration): cannot decrypt;
    // return the fields as they are (title/body stay empty, title_enc/body_enc with the ciphertext) instead of
    // failing the request with a 500.
  }

  // Branch of ANOTHER account (I am a guest): different from "my page, with guests" (role 'owner'), where the links
  // below are still mine and apply.
  const alheio = shared?.role === "member";

  return {
    id: r.id,
    user_id: r.user_id,
    parent_id: r.parent_id,
    kind: r.kind === "folder" ? "folder" : "page",
    title,
    body,
    position: r.position,
    updated_at: r.updated_at,
    // 0017: the Area link only makes sense for the OWNER (the category is theirs). In a branch of ANOTHER account,
    // category_id would point to an area that is not mine → not exposed (resolves to nothing).
    category_id: alheio ? null : (r.category_id ?? null),
    // 0020: same pact as category_id: in a branch of ANOTHER account the source is not mine, not exposed.
    source_id: alheio ? null : (r.source_id ?? null),
    title_enc: titleEnc,
    body_enc: bodyEnc,
    enc,
    ...(shared
      ? shared.role === "member"
        ? {
            shared_role: "member" as const,
            ...(shared.root ? { shared_root: true } : {}),
            // 0042: a page I created inside the branch: that is what authorizes me to delete it.
            ...(shared.mine ? { shared_mine: true } : {}),
          }
        : { shared_role: "owner" as const }
      : {}),
  };
}

// GET /: the user's tree + the BRANCHES shared with me (flat; the client nests by parent_id). A shared branch is
// the node another account shared with me + its WHOLE subtree (recursive subtree); the branch ROOT is marked
// (shared_root) so the client lists it under "Compartilhado comigo"; the descendants come along, without the flag,
// and nest normally under it.
writingRoutes.get("/", async (c) => {
  const userId = c.var.userId;
  const mine = await c.env.DB.prepare("SELECT * FROM note_pages WHERE user_id = ?1 ORDER BY position, created_at")
    .bind(userId)
    .all<NotePageRow>();

  // ids I am a direct member of (the roots of the branches I see)
  const memberRows = await c.env.DB.prepare("SELECT note_page_id FROM note_page_members WHERE user_id = ?1")
    .bind(userId)
    .all<{ note_page_id: string }>();
  const rootIds = new Set(memberRows.results.map((r) => r.note_page_id));

  let sharedPages: WireNotePage[] = [];
  if (rootIds.size > 0) {
    // subtree: the membership roots + everything below (descends by parent_id). UNION dedup.
    const sub = await c.env.DB.prepare(
      `WITH RECURSIVE subtree(id) AS (
         SELECT note_page_id FROM note_page_members WHERE user_id = ?1
         UNION
         SELECT np.id FROM note_pages np JOIN subtree s ON np.parent_id = s.id
       )
       SELECT np.* FROM note_pages np JOIN subtree s ON np.id = s.id
       ORDER BY np.position, np.created_at`,
    )
      .bind(userId)
      .all<NotePageRow>();
    const inSet = new Set(sub.results.map((r) => r.id));
    sharedPages = await Promise.all(
      sub.results.map((r) =>
        // branch root = membership node whose parent is NOT in the branch (the parent belongs to the owner,
        // invisible to me): it is what anchors the "Compartilhado" section. Sub-folders shared separately are also
        // roots if the parent did not come in my branch. toNotePage decrypts with the OWNER's DEK (r.user_id),
        // never the requester's (essential: I have no DEK of others).
        toNotePage(c.env, c.env.DB, r, {
          role: "member",
          root: rootIds.has(r.id) && !(r.parent_id && inSet.has(r.parent_id)),
          mine: r.created_by === userId, // 0042: my writing inside someone else's notebook
        }),
      ),
    );
  }

  // MY pages that have guests (the root of each branch I shared). They get shared_role='owner', the meaning the
  // field always had in the contract and nobody filled in, so the column can group them in the "Compartilhado"
  // section, as Notion does. Without this, what I share is mixed into my tree with no sign at all: nowhere in the
  // app answers "what is ours?".
  const meusCompartilhados = await c.env.DB.prepare(
    `SELECT DISTINCT m.note_page_id AS id FROM note_page_members m
     JOIN note_pages p ON p.id = m.note_page_id WHERE p.user_id = ?1`,
  )
    .bind(userId)
    .all<{ id: string }>();
  const comConvidados = new Set(meusCompartilhados.results.map((r) => r.id));

  const minePages = await Promise.all(
    mine.results.map((r) => toNotePage(c.env, c.env.DB, r, comConvidados.has(r.id) ? { role: "owner" } : undefined)),
  );
  return c.json({ pages: [...minePages, ...sharedPages] });
});

// POST /: creates a folder or page
writingRoutes.post("/", zValidator("json", createNotePageSchema), async (c) => {
  const userId = c.var.userId;
  const { kind, title, parent_id, body } = c.req.valid("json");

  // 0017: the Area link (category_id) is NOT in the narrow schema: it arrives in the raw body (zValidator drops
  // keys it does not know). Read the already parsed body (Hono caches the json) and accept only a string; anything
  // else = no link.
  const raw = (await c.req.json().catch(() => ({}))) as { category_id?: unknown; source_id?: unknown };
  const categoryId = typeof raw.category_id === "string" ? raw.category_id : null;
  // 0020: the SOURCE link travels the same way (raw body, ownership guard below).
  const sourceId = typeof raw.source_id === "string" ? raw.source_id : null;

  // IN WHICH SPACE the page is born. Almost always in mine; but inside a branch someone shared with me, it is born
  // in the OWNER's space, otherwise it would hang from a tree that is not theirs and vanish for both (the branch
  // GET builds the subtree from the owner's user_id).
  //
  // Until 2026-08-15 this was `isValidParent(parent_id, userId)`, which requires the parent to be MINE: the guest
  // could rewrite the body of a branch page but not add a new page inside it, and got 422 `invalid_parent`, the
  // same code as malformed data. In a notebook a couple shares, that was untenable. `noteAccess` already knows how
  // to answer "I am owner, I am member, or I am nothing", and still closes the door on anyone with no access at
  // all.
  let ownerId = userId;
  if (parent_id != null) {
    const acesso = await noteAccess(c.env.DB, parent_id, userId);
    if (!acesso) return c.json({ error: "invalid_parent" }, 422);
    ownerId = acesso.ownerId;
  }
  const noGalhoDeOutro = ownerId !== userId;

  // Linking to an Area/Source belongs to MY space: hanging the guest's area on a page that will live in the owner's
  // account would create a ghost link (the owner does not have that area). Inside someone else's branch, the page
  // is born without a link.
  const linkCategoria = noGalhoDeOutro ? null : categoryId;
  const linkFonte = noGalhoDeOutro ? null : sourceId;
  if (linkCategoria != null && !(await isValidCategory(c.env.DB, linkCategoria, userId))) {
    return c.json({ error: "invalid_category" }, 422);
  }
  if (linkFonte != null && !(await isValidSource(c.env.DB, linkFonte, userId))) {
    return c.json({ error: "invalid_source" }, 422);
  }

  // The cap belongs to the OWNER of the space: it is their notebook that grows.
  const count = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM note_pages WHERE user_id = ?1")
    .bind(ownerId)
    .first<{ n: number }>();
  if ((count?.n ?? 0) >= LIMITS.notePages) return c.json({ error: "limit_reached", limit: "notePages" }, 422);

  const next = await c.env.DB.prepare(
    "SELECT COALESCE(MAX(position) + 1, 0) AS pos FROM note_pages WHERE user_id = ?1 AND parent_id IS ?2",
  )
    .bind(ownerId, parent_id ?? null)
    .first<{ pos: number }>();

  const id = crypto.randomUUID();

  // 0021: mandatory encryption with no ceremony: if encryption is on, every NEW page is born encrypted ('server'
  // regime) and no instant of plaintext is ever stored in the database. Without CONTENT_KEK (local dev), dek is
  // null and the path is the usual one (plaintext, enc=0). The DEK is the row OWNER's: that is what `toNotePage`
  // will decrypt with later (it reads `r.user_id`, never the requester). Encrypting with the guest's key would
  // leave the page unreadable for both.
  const dek = await getOrCreateDek(c.env.DB, c.env, ownerId);
  const plainTitle = title ?? "";
  const plainBody = body ?? "";
  let storeTitle = plainTitle;
  let storeBody = plainBody;
  let titleEnc: string | null = null;
  let bodyEnc: string | null = null;
  if (dek) {
    titleEnc = await encryptField(plainTitle, dek, "note_pages", id, "title");
    bodyEnc = await encryptField(plainBody, dek, "note_pages", id, "body");
    storeTitle = "";
    storeBody = "";
  }

  // 0042: created_by = WHO wrote it, always (even when I am the owner, so the column is never half-filled and the
  // reader never has to guess). `user_id` still answers whose SPACE it is; these have been different questions
  // since a guest became able to create in here.
  const insertPage = c.env.DB.prepare(
    `INSERT INTO note_pages
       (id, user_id, parent_id, kind, title, body, position, category_id, source_id, title_enc, body_enc, enc, enc_mode, created_by)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)`,
  ).bind(
    id,
    ownerId,
    parent_id ?? null,
    kind,
    storeTitle,
    storeBody,
    next?.pos ?? 0,
    linkCategoria,
    linkFonte,
    titleEnc,
    bodyEnc,
    dek ? 1 : 0,
    dek ? "server" : "e2e",
    userId,
  );
  await insertPage.run();
  if (writesBody({ body })) await creditWritingDay(c.env.DB, userId);

  const row = await c.env.DB.prepare("SELECT * FROM note_pages WHERE id = ?1").bind(id).first<NotePageRow>();
  const page = await toNotePage(c.env, c.env.DB, row!);
  // Whoever creates inside someone else's branch receives the page already marked as part of the branch: without
  // this the client would cache it as "mine" until the next GET and draw it in the wrong place. `shared_mine` goes
  // along because it is what authorizes the ⋯ with "Apagar" on the newborn row; without it, the page would get its
  // trash option only after the next GET.
  return c.json({ page: noGalhoDeOutro ? { ...page, shared_role: "member" as const, shared_mine: true } : page }, 201);
});

// POST /enc/commit: the ONLY place where plaintext leaves the database (0019). It is reached only after the client
// has exported everything in plaintext and checked the round trip of each row (§3 of the plan). Empties the
// plaintext and sets `enc` only on rows that ALREADY have ciphertext; a shared branch is left out (encryption +
// sharing is phase 2), so the owner never loses access to what they shared.
//
// CAS by plaintext hash (real bug that existed without it): the client sends, per page, the hash of the plaintext
// IT encrypted. Before erasing, we recompute the hash of what is stored at THIS instant and clear only if it
// matches, otherwise another device may have saved a new plaintext version (enc is still 0, the regular PATCH
// accepts it) AFTER this tab encrypted an old version, and an unchecked commit would erase the new version forever.
// A row that does not match is NOT cleared (stays plaintext+ciphertext: a sound state, the reader uses the
// plaintext) and comes back in `skipped_changed`; the caller does not declare the migration complete while that
// list is not empty. We do not use `updated_at` as CAS: SQLite's `datetime('now')` has SECOND granularity, and two
// saves in the same second would slip through; the content hash is exact.
writingRoutes.post("/enc/commit", zValidator("json", encCommitSchema), async (c) => {
  const userId = c.var.userId;
  const { pages: requested } = c.req.valid("json");

  // shared nodes: the root with members and its whole subtree
  const shared = await c.env.DB.prepare(
    `WITH RECURSIVE sh(id) AS (
       SELECT m.note_page_id FROM note_page_members m
       JOIN note_pages p ON p.id = m.note_page_id
       WHERE p.user_id = ?1
       UNION
       SELECT np.id FROM note_pages np JOIN sh ON np.parent_id = sh.id WHERE np.user_id = ?1
     )
     SELECT id FROM sh`,
  )
    .bind(userId)
    .all<{ id: string }>();
  const skip = new Set((shared.results ?? []).map((r) => r.id));

  const toCommit: string[] = [];
  const skippedChanged: string[] = [];
  for (const { id, plain_sha256 } of requested) {
    if (skip.has(id)) continue; // shared branch: do not even try (not "changed", it is out of scope)
    const row = await c.env.DB.prepare(
      "SELECT title, body FROM note_pages WHERE id = ?1 AND user_id = ?2 AND title_enc IS NOT NULL",
    )
      .bind(id, userId)
      .first<{ title: string; body: string }>();
    if (!row) continue; // does not exist (anymore) for this user, or has no ciphertext yet: nothing to commit
    const hashAgora = await plainPairHash(row.title, row.body);
    if (hashAgora === plain_sha256) {
      toCommit.push(id);
    } else {
      skippedChanged.push(id); // plaintext changed after the client encrypted: keep the new version
    }
  }

  if (toCommit.length > 0) {
    await c.env.DB.batch(
      toCommit.map((id) =>
        c.env.DB.prepare(
          // explicit enc_mode = 'e2e' (0021): this route is the E2E path: the client encrypted with its OWN key,
          // the Worker must never try to decrypt this (toNotePage only decrypts enc_mode='server'). The column
          // default already covers it, but being explicit does not trust a silent default for a security decision.
          "UPDATE note_pages SET title = '', body = '', enc = 1, enc_mode = 'e2e' WHERE id = ?1 AND user_id = ?2 AND title_enc IS NOT NULL",
        ).bind(id, userId),
      ),
    );
  }
  return c.json({ ok: true, committed: toCommit.length, skipped_shared: skip.size, skipped_changed: skippedChanged });
});

// POST /enc/backfill: batch-converts the pages STILL plaintext (enc=0) to the 'server' regime (docs/ENCRYPTION.md,
// Slice 2). Unlike /enc/commit above (e2e regime: the CLIENT encrypts and only asks the Worker to erase the
// plaintext), here the WORKER reads the plaintext, encrypts and stores it. It needs no CAS by hash because it is
// the ONLY writer of content (every new write already goes through POST/PATCH above, which encrypt right away); a
// row touched by another request BETWEEN the SELECT and the UPDATE already has enc=1 at that instant, and the
// UPDATE's `WHERE enc = 0` guard simply does not find the row: no race, no loss. Resumable: processes one BATCH per
// call (large accounts need several calls; the caller repeats until `remaining` reaches 0).
const BACKFILL_BATCH = 50;
writingRoutes.post("/enc/backfill", async (c) => {
  const userId = c.var.userId;

  const dek = await getOrCreateDek(c.env.DB, c.env, userId);
  if (!dek) return c.json({ error: "encryption_disabled" }, 422); // no CONTENT_KEK: nothing to do

  const batch = await c.env.DB.prepare("SELECT id, title, body FROM note_pages WHERE user_id = ?1 AND enc = 0 LIMIT ?2")
    .bind(userId, BACKFILL_BATCH)
    .all<{ id: string; title: string; body: string }>();

  let converted = 0;
  for (const row of batch.results) {
    const titleEnc = await encryptField(row.title, dek, "note_pages", row.id, "title");
    const bodyEnc = await encryptField(row.body, dek, "note_pages", row.id, "body");
    // WHERE enc = 0 guard: if this row was encrypted by ANOTHER request in the meantime (e.g. a concurrent autosave
    // PATCH), the UPDATE matches nothing and overwrites nothing.
    const res = await c.env.DB.prepare(
      `UPDATE note_pages SET title = '', body = '', title_enc = ?1, body_enc = ?2, enc = 1, enc_mode = 'server'
       WHERE id = ?3 AND user_id = ?4 AND enc = 0`,
    )
      .bind(titleEnc, bodyEnc, row.id, userId)
      .run();
    if (res.meta.changes > 0) converted++;
  }

  const remaining = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM note_pages WHERE user_id = ?1 AND enc = 0")
    .bind(userId)
    .first<{ n: number }>();
  return c.json({ converted, remaining: remaining?.n ?? 0 });
});

// PATCH /:id: update (autosave sends body; rename sends title; move sends parent_id)
writingRoutes.patch("/:id", zValidator("json", updateNotePageSchema), async (c) => {
  const userId = c.var.userId;
  const id = c.req.param("id");
  const body = c.req.valid("json");

  // Access by NODE (owner OR member of a shared branch), never inline `user_id = ?` (§9): for a branch of another
  // account the row belongs to the OWNER, and checking by me would give a false not_found.
  const access = await noteAccess(c.env.DB, id, userId);
  if (!access) return c.json({ error: "not_found" }, 404);
  // The guest edits only CONTENT (title/body); the owner's STRUCTURE (move/reorder) is theirs.
  if (access.role === "member" && (body.parent_id !== undefined || body.position !== undefined)) {
    return c.json({ error: "forbidden" }, 403);
  }
  const ownerId = access.ownerId; // tree guards and the UPDATE are in the OWNER's space

  // Move (non-null parent_id): same guard as POST + anti-cycle. parent_id null = root, always ok. (Only the owner
  // gets here: the member was already blocked above; ownerId === userId in this branch.)
  if (body.parent_id != null) {
    if (!(await isValidParent(c.env.DB, body.parent_id, ownerId))) {
      return c.json({ error: "invalid_parent" }, 422);
    }
    if (id === body.parent_id || (await wouldCycle(c.env.DB, id, body.parent_id, ownerId))) {
      return c.json({ error: "circular_move" }, 422);
    }
  }

  // 0021: 'server' regime: the regular PATCH (autosave sends title/body in PLAINTEXT, unaware of encryption) stays
  // transparent: if encryption is on, encrypt here and never let the plaintext touch disk. It is SKIPPED when the
  // payload already brings explicit title_enc/body_enc: that is the old E2E path (kept for a future phase,
  // docs/ENCRYPTION.md) and does not mix with this one.
  const plainContentTouched =
    (body.title !== undefined || body.body !== undefined) &&
    body.title_enc === undefined &&
    body.body_enc === undefined;
  let serverEncTitle: string | null = null;
  let serverEncBody: string | null = null;
  let serverEncApplies = false;

  if (plainContentTouched) {
    // the DEK is the row OWNER's (ownerId), never the requester's: a guest editing a shared branch encrypts with
    // the owner's key, otherwise the owner could not open it later.
    const dek = await getOrCreateDek(c.env.DB, c.env, ownerId);
    if (dek) {
      const current = await c.env.DB.prepare("SELECT title, body, enc, enc_mode FROM note_pages WHERE id = ?1")
        .bind(id)
        .first<{ title: string; body: string; enc: number; enc_mode: "e2e" | "server" }>();
      // enc_mode='e2e' with enc=1 is the old untouched path (row already migrated by /enc/commit): never overwrite
      // it with server encryption. Otherwise (enc=0, or already enc=1/'server' from a previous PATCH) follow the
      // new regime.
      if (current) {
        const isE2eRow = current.enc === 1 && current.enc_mode === "e2e";
        if (!isE2eRow) {
          serverEncApplies = true;
          // field touched by this PATCH: encrypt the NEW value. Field NOT touched: if it is still plaintext in the
          // column (never encrypted), encrypt what is already there; never leave the row "half encrypted", where
          // `enc=1` would lie about half of the content still being plaintext.
          if (body.title !== undefined) serverEncTitle = await encryptField(body.title, dek, "note_pages", id, "title");
          else if (current.enc !== 1)
            serverEncTitle = await encryptField(current.title, dek, "note_pages", id, "title");
          if (body.body !== undefined) serverEncBody = await encryptField(body.body, dek, "note_pages", id, "body");
          else if (current.enc !== 1) serverEncBody = await encryptField(current.body, dek, "note_pages", id, "body");
        }
      }
    }
  }

  const sets: string[] = ["updated_at = datetime('now')"];
  const vals: unknown[] = [];
  let n = 1;
  if (serverEncApplies) {
    if (serverEncTitle !== null) {
      sets.push("title = ''", `title_enc = ?${n}`);
      vals.push(serverEncTitle);
      n++;
    }
    if (serverEncBody !== null) {
      sets.push("body = ''", `body_enc = ?${n}`);
      vals.push(serverEncBody);
      n++;
    }
    sets.push("enc = 1", "enc_mode = 'server'");
  } else {
    if (body.title !== undefined) {
      sets.push(`title = ?${n}`);
      vals.push(body.title);
      n++;
    }
    if (body.body !== undefined) {
      sets.push(`body = ?${n}`);
      vals.push(body.body);
      n++;
    }
  }
  // 0019: ciphertext goes IN ALONGSIDE the plaintext (the plaintext only disappears at the migration commit, §3 of
  // the plan): E2E path, untouched. A member of a shared branch does not encrypt: per-member keys are a future
  // phase, and encrypting here would lock the branch out from the owner themselves.
  if (body.title_enc !== undefined || body.body_enc !== undefined) {
    if (access.role === "member") return c.json({ error: "forbidden" }, 403);
    if (body.title_enc !== undefined) {
      sets.push(`title_enc = ?${n}`);
      vals.push(body.title_enc);
      n++;
    }
    if (body.body_enc !== undefined) {
      sets.push(`body_enc = ?${n}`);
      vals.push(body.body_enc);
      n++;
    }
  }
  if (body.parent_id !== undefined) {
    sets.push(`parent_id = ?${n}`);
    vals.push(body.parent_id);
    n++;
  }
  if (body.position !== undefined) {
    sets.push(`position = ?${n}`);
    vals.push(body.position);
    n++;
  }

  const updatePage = c.env.DB.prepare(
    `UPDATE note_pages SET ${sets.join(", ")} WHERE id = ?${n} AND user_id = ?${n + 1}`,
  ).bind(...vals, id, ownerId);
  await updatePage.run();
  // Whoever wrote gets the writing day, even in a branch of another account (migration 0114).
  if (writesBody(body)) await creditWritingDay(c.env.DB, userId);

  const row = await c.env.DB.prepare("SELECT * FROM note_pages WHERE id = ?1").bind(id).first<NotePageRow>();
  return c.json({ page: await toNotePage(c.env, c.env.DB, row!) });
});

// DELETE /:id: deletes a node (children fall by self-referential cascade, as in categories).
//
// The OWNER deletes whatever they want in their space. The GUEST deletes only what THEY THEMSELVES created
// (created_by, 0042) and only while that page has NO children, because the DELETE cascades, and a page that gained
// content later may be full of the owner's text; undoing one's own creation cannot become a door to take the
// other's stuff along. Beyond that, the guest does not touch the owner's structure: to leave the branch they
// "leave" (DELETE /:id/members/:me), which only releases the membership.
writingRoutes.delete("/:id", async (c) => {
  const userId = c.var.userId;
  const id = c.req.param("id");

  const access = await noteAccess(c.env.DB, id, userId);
  if (!access) return c.json({ error: "not_found" }, 404);

  if (access.role !== "owner") {
    const row = await c.env.DB.prepare("SELECT created_by FROM note_pages WHERE id = ?1")
      .bind(id)
      .first<{ created_by: string | null }>();
    if (row?.created_by !== userId) return c.json({ error: "forbidden" }, 403);
    const kid = await c.env.DB.prepare("SELECT 1 FROM note_pages WHERE parent_id = ?1 LIMIT 1").bind(id).first();
    if (kid) return c.json({ error: "forbidden" }, 403);
  }

  // The DELETE scope is the row OWNER (access.ownerId), not the requester: in a shared branch the row belongs to
  // the owner, and `user_id = userId` would find nothing.
  await c.env.DB.prepare("DELETE FROM note_pages WHERE id = ?1 AND user_id = ?2").bind(id, access.ownerId).run();
  return c.json({ deleted: true });
});

// --- SHARE the node (page/folder): mirrors worker/routes/share.ts, unit = note_pages ---
// Invitation by LINK (1 live per node; recreating revokes the previous one). Only the owner invites/manages
// members; a member only sees themselves and can LEAVE. Every decision goes through noteAccess (§9). Accept/preview
// live in share.ts (/invites/:token): the SAME /invite:token of sources resolves both tables.

/** POST /:id/invite: (re)creates the node's link. Owner only; any node (page OR folder). */
writingRoutes.post("/:id/invite", async (c) => {
  const userId = c.var.userId;
  const id = c.req.param("id");
  const access = await noteAccess(c.env.DB, id, userId);
  if (!access || access.role !== "owner") return c.json({ error: "not_found" }, 404);

  const live = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM note_invites WHERE created_by = ?1 AND note_page_id != ?2 AND expires_at > ?3",
  )
    .bind(userId, id, nowIso())
    .first<{ n: number }>();
  if ((live?.n ?? 0) >= LIMITS.liveInvitesPerUser) {
    return c.json({ error: "limit_reached", limit: "invites" }, 422);
  }

  const token = newToken();
  const expires = new Date(Date.now() + INVITE_DAYS * 86_400_000).toISOString();
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM note_invites WHERE note_page_id = ?1").bind(id),
    c.env.DB.prepare(
      "INSERT INTO note_invites (token, note_page_id, created_by, expires_at) VALUES (?1, ?2, ?3, ?4)",
    ).bind(token, id, userId, expires),
  ]);
  return c.json({ token, expires_at: expires }, 201);
});

/** GET /:id/invite: the live link (if any), for the owner's panel. */
writingRoutes.get("/:id/invite", async (c) => {
  const userId = c.var.userId;
  const id = c.req.param("id");
  const access = await noteAccess(c.env.DB, id, userId);
  if (!access || access.role !== "owner") return c.json({ error: "not_found" }, 404);

  const row = await c.env.DB.prepare("SELECT token, expires_at FROM note_invites WHERE note_page_id = ?1")
    .bind(id)
    .first<{ token: string; expires_at: string }>();
  if (!row || row.expires_at <= nowIso()) return c.json({ link: null });
  return c.json({ link: { token: row.token, expires_at: row.expires_at } });
});

/** DELETE /:id/invite: revokes the link (members who already joined stay). */
writingRoutes.delete("/:id/invite", async (c) => {
  const userId = c.var.userId;
  const id = c.req.param("id");
  const access = await noteAccess(c.env.DB, id, userId);
  if (!access || access.role !== "owner") return c.json({ error: "not_found" }, 404);

  await c.env.DB.prepare("DELETE FROM note_invites WHERE note_page_id = ?1").bind(id).run();
  return c.json({ deleted: true });
});

/**
 * GET /:id/members: owner + guests of the node. Display name, NEVER email. Visible to whoever has access (owner or
 * branch member).
 */
writingRoutes.get("/:id/members", async (c) => {
  const userId = c.var.userId;
  const id = c.req.param("id");
  const access = await noteAccess(c.env.DB, id, userId);
  if (!access) return c.json({ error: "not_found" }, 404);

  const rows = await c.env.DB.prepare(
    `SELECT np.user_id AS user_id, u.display_name AS name, 'owner' AS role
       FROM note_pages np JOIN users u ON u.id = np.user_id WHERE np.id = ?1
       UNION ALL
       SELECT m.user_id, u.display_name, 'editor'
       FROM note_page_members m JOIN users u ON u.id = m.user_id
       WHERE m.note_page_id = ?1
       ORDER BY role DESC`,
  )
    .bind(id)
    .all<{ user_id: string; name: string | null; role: "owner" | "editor" }>();
  const members: NotePageMember[] = rows.results.map((r) => ({ ...r, me: r.user_id === userId }));
  return c.json({ members });
});

/** DELETE /:id/members/:userId — dono remove qualquer convidado; membro remove a si (sair). */
writingRoutes.delete("/:id/members/:userId", async (c) => {
  const userId = c.var.userId;
  const id = c.req.param("id");
  const target = c.req.param("userId");
  const access = await noteAccess(c.env.DB, id, userId);
  if (!access) return c.json({ error: "not_found" }, 404);
  if (access.role !== "owner" && target !== userId) return c.json({ error: "not_found" }, 404);

  await c.env.DB.prepare("DELETE FROM note_page_members WHERE note_page_id = ?1 AND user_id = ?2")
    .bind(id, target)
    .run();
  return c.json({ deleted: true });
});
