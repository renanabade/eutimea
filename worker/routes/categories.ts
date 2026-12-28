// worker/routes/categories.ts: CRUD of life areas (categories). user_id scope on every query (CONTRACTS §9).

import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import type { AppBindings, Env } from "../env";
import type { Category } from "../../shared/types";
import { createCategorySchema, updateCategorySchema } from "../../shared/schemas";
import { LIMITS } from "../../shared/limits";
import { decryptName, encryptName } from "../lib/sourceCrypto";

export const categoryRoutes = new Hono<AppBindings>();

export interface CategoryRow {
  id: string;
  user_id: string;
  parent_id: string | null;
  name: string;
  icon: string | null;
  color: string | null;
  position: number;
  hidden: number;
  // 0023 (docs/ENCRYPTION.md): the name is Class C: same simple field shape as sources.title.
  name_enc: string | null;
  enc: number;
}

/**
 * decryptName/encryptName come from sourceCrypto.ts, which speaks `title`/`title_enc` (the generic name there,
 * reused by sources/categories/scenarios). Here the real field is `name`/`name_enc`, so we adapt the object shape
 * on the way in and out, without duplicating the encryption logic.
 */
export async function toCategory(db: D1Database, env: Env, r: CategoryRow): Promise<Category> {
  const name = await decryptName(db, env, "categories", {
    id: r.id,
    user_id: r.user_id,
    title: r.name,
    title_enc: r.name_enc,
    enc: r.enc,
  });
  return {
    id: r.id,
    user_id: r.user_id,
    parent_id: r.parent_id,
    name,
    icon: r.icon,
    color: r.color,
    position: r.position,
    hidden: r.hidden === 1,
  };
}

/**
 * Hanging a folder inside ANOTHER folder requires a parent that exists and belongs to the user; otherwise the
 * subtree vanishes from GET (which filters by user_id) and becomes unreachable junk. Same spirit as the Notebook's
 * isValidParent (writing.ts).
 */
export async function isValidCategoryParent(db: D1Database, parentId: string, userId: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 FROM categories WHERE id = ?1 AND user_id = ?2")
    .bind(parentId, userId)
    .first();
  return row !== null;
}

/**
 * Moving a folder into itself or into a descendant would create a cycle (the subtree detaches from the root: the
 * client nests by parent_id starting from NULL). We walk up the ANCESTORS of the new parent; if the moved folder
 * shows up on the way, it is a cycle. UNION (not UNION ALL) deduplicates and guarantees termination even if the
 * data already has a cycle. The recursive step filters by user_id (CONTRACTS §9). Mirrors the Notebook's
 * wouldCycle.
 */
export async function wouldCategoryCycle(
  db: D1Database,
  nodeId: string,
  newParentId: string,
  userId: string,
): Promise<boolean> {
  const row = await db
    .prepare(
      `WITH RECURSIVE ancestors(id, parent_id) AS (
       SELECT id, parent_id FROM categories WHERE id = ?1 AND user_id = ?3
       UNION
       SELECT c.id, c.parent_id FROM categories c
       JOIN ancestors a ON c.id = a.parent_id
       WHERE c.user_id = ?3
     )
     SELECT 1 FROM ancestors WHERE id = ?2 LIMIT 1`,
    )
    .bind(newParentId, nodeId, userId)
    .first();
  return row !== null;
}

export async function prepareCategoryDelete(
  db: D1Database,
  userId: string,
  catId: string,
): Promise<D1PreparedStatement[]> {
  const statements: D1PreparedStatement[] = [];
  const tasksSrc = await db
    .prepare("SELECT id, config_json FROM sources WHERE user_id = ?1 AND type = 'tasks'")
    .bind(userId)
    .all<{ id: string; config_json: string }>();
  for (const row of tasksSrc.results) {
    let config: Record<string, unknown>;
    try {
      config = JSON.parse(row.config_json) as Record<string, unknown>;
    } catch {
      continue;
    }
    const links = config.section_links;
    if (!links || typeof links !== "object") continue;
    const entries = Object.entries(links as Record<string, unknown>),
      kept = entries.filter(([, value]) => value !== catId);
    if (kept.length === entries.length) continue;
    config.section_links = Object.fromEntries(kept);
    statements.push(
      db
        .prepare("UPDATE sources SET config_json = ?1, updated_at = datetime('now') WHERE id = ?2 AND user_id = ?3")
        .bind(JSON.stringify(config), row.id, userId),
    );
  }
  statements.push(db.prepare("DELETE FROM categories WHERE id = ?1 AND user_id = ?2").bind(catId, userId));
  return statements;
}

// GET /: lists the user's categories (including hidden ones for the editing hub)
categoryRoutes.get("/", async (c) => {
  const userId = c.var.userId;
  const res = await c.env.DB.prepare("SELECT * FROM categories WHERE user_id = ?1 ORDER BY position, created_at")
    .bind(userId)
    .all<CategoryRow>();

  const categories = await Promise.all(res.results.map((r) => toCategory(c.env.DB, c.env, r)));
  return c.json({ categories });
});

// POST /: creates a category
categoryRoutes.post("/", zValidator("json", createCategorySchema), async (c) => {
  const userId = c.var.userId;
  const { name, parent_id, icon, color } = c.req.valid("json");

  const count = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM categories WHERE user_id = ?1")
    .bind(userId)
    .first<{ n: number }>();
  if ((count?.n ?? 0) >= LIMITS.categories) return c.json({ error: "limit_reached", limit: "categories" }, 422);

  const next = await c.env.DB.prepare(
    "SELECT COALESCE(MAX(position) + 1, 0) AS pos FROM categories WHERE user_id = ?1 AND parent_id IS ?2",
  )
    .bind(userId, parent_id ?? null)
    .first<{ pos: number }>();

  const id = crypto.randomUUID();
  // 0023: mandatory encryption with no ceremony: the name is born already encrypted ('server' regime) if encryption
  // is on, same pact as POST /sources.
  const nameEnc = await encryptName(c.env.DB, c.env, "categories", userId, id, name);
  await c.env.DB.prepare(
    `INSERT INTO categories (id, user_id, parent_id, name, icon, color, position, name_enc, enc)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
  )
    .bind(
      id,
      userId,
      parent_id ?? null,
      nameEnc.title,
      icon ?? null,
      color ?? null,
      next?.pos ?? 0,
      nameEnc.titleEnc,
      nameEnc.enc,
    )
    .run();

  const row = await c.env.DB.prepare("SELECT * FROM categories WHERE id = ?1").bind(id).first<CategoryRow>();
  return c.json({ category: await toCategory(c.env.DB, c.env, row!) }, 201);
});

// PATCH /:id: updates a category (narrow: only the fields sent)
categoryRoutes.patch("/:id", zValidator("json", updateCategorySchema), async (c) => {
  const userId = c.var.userId;
  const catId = c.req.param("id");
  const body = c.req.valid("json");

  const owns = await c.env.DB.prepare("SELECT 1 FROM categories WHERE id = ?1 AND user_id = ?2")
    .bind(catId, userId)
    .first();
  if (!owns) return c.json({ error: "not_found" }, 404);

  // Moving into another folder (non-null parent_id): valid parent + anti-cycle (same guard as the Notebook).
  // parent_id = null returns the folder to the root: always ok. Without these guards, a subtree hung on itself
  // vanishes from GET and becomes unreachable junk.
  if (body.parent_id != null) {
    if (body.parent_id === catId || !(await isValidCategoryParent(c.env.DB, body.parent_id, userId))) {
      return c.json({ error: "invalid_parent" }, 422);
    }
    if (await wouldCategoryCycle(c.env.DB, catId, body.parent_id, userId)) {
      return c.json({ error: "circular_move" }, 422);
    }
  }

  const sets: string[] = ["updated_at = datetime('now')"];
  const vals: unknown[] = [];
  let n = 1;

  if (body.name !== undefined) {
    // 0023: the name is replaced whole (never "partial"): always re-encrypts the 3 fields together, never lets
    // `enc` lie about what is actually in the `name` column (same pact as PATCH /sources/:id).
    const nameEnc = await encryptName(c.env.DB, c.env, "categories", userId, catId, body.name);
    sets.push(`name = ?${n}`);
    vals.push(nameEnc.title);
    n++;
    sets.push(`name_enc = ?${n}`);
    vals.push(nameEnc.titleEnc);
    n++;
    sets.push(`enc = ?${n}`);
    vals.push(nameEnc.enc);
    n++;
  }
  if (body.parent_id !== undefined) {
    sets.push(`parent_id = ?${n}`);
    vals.push(body.parent_id);
    n++;
  }
  if (body.icon !== undefined) {
    sets.push(`icon = ?${n}`);
    vals.push(body.icon);
    n++;
  }
  if (body.color !== undefined) {
    sets.push(`color = ?${n}`);
    vals.push(body.color);
    n++;
  }
  if (body.position !== undefined) {
    sets.push(`position = ?${n}`);
    vals.push(body.position);
    n++;
  }
  if (body.hidden !== undefined) {
    sets.push(`hidden = ?${n}`);
    vals.push(body.hidden ? 1 : 0);
    n++;
  }

  await c.env.DB.prepare(`UPDATE categories SET ${sets.join(", ")} WHERE id = ?${n} AND user_id = ?${n + 1}`)
    .bind(...vals, catId, userId)
    .run();

  const row = await c.env.DB.prepare("SELECT * FROM categories WHERE id = ?1").bind(catId).first<CategoryRow>();
  return c.json({ category: await toCategory(c.env.DB, c.env, row!) });
});

// DELETE /:id: deletes a category (cascades in source_categories)
categoryRoutes.delete("/:id", async (c) => {
  const userId = c.var.userId;
  const catId = c.req.param("id");

  const owns = await c.env.DB.prepare("SELECT 1 FROM categories WHERE id = ?1 AND user_id = ?2")
    .bind(catId, userId)
    .first();
  if (!owns) return c.json({ error: "not_found" }, 404);

  // 0017: CALM cascade of the Area link: deleting the area RELEASES the links, never destroys content. In the
  // Notebook it is automatic (note_pages.category_id ON DELETE SET NULL). In Tasks the link lives in
  // sources.config.section_links (JSON, no FK) → we release it by hand here: the SECTION stays, it only loses the
  // label. user_id scope on every query (§9); only MY Tasks.
  await c.env.DB.batch(await prepareCategoryDelete(c.env.DB, userId, catId));

  return c.json({ deleted: true });
});
