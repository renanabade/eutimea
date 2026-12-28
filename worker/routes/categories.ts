// worker/routes/categories.ts — CRUD de life-areas (categories).
// Escopo user_id em todo query (CONTRACTS §9).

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
  // 0023 (docs/ENCRYPTION.md): nome é Classe C — mesmo formato de campo simples de sources.title.
  name_enc: string | null;
  enc: number;
}

/** decryptName/encryptName vêm de sourceCrypto.ts, que fala `title`/`title_enc` (o nome genérico
 *  de lá reaproveitado por sources/categories/scenarios) — aqui o campo real é `name`/`name_enc`,
 *  então adaptamos o formato do objeto na entrada e na saída, sem duplicar a lógica de cifra. */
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

/** Pendurar uma pasta dentro de OUTRA pasta pede um pai que exista e seja do usuário —
 * senão a subárvore some do GET (que filtra por user_id) e vira lixo inalcançável.
 * Mesmo espírito do isValidParent do Caderno (writing.ts). */
export async function isValidCategoryParent(db: D1Database, parentId: string, userId: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 FROM categories WHERE id = ?1 AND user_id = ?2")
    .bind(parentId, userId)
    .first();
  return row !== null;
}

/** Mover uma pasta para si mesma ou para uma descendente criaria ciclo (a subárvore se
 * desconecta da raiz — o cliente aninha por parent_id a partir de NULL). Subimos os ANCESTRAIS
 * do novo pai; se a pasta movida aparece no caminho, é ciclo. UNION (não UNION ALL) deduplica e
 * garante término mesmo se o dado já tiver um ciclo. O passo recursivo filtra user_id
 * (CONTRACTS §9). Espelha o wouldCycle do Caderno. */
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

// GET / — lista categorias do usuário (incluindo ocultas para o hub de edição)
categoryRoutes.get("/", async (c) => {
  const userId = c.var.userId;
  const res = await c.env.DB.prepare("SELECT * FROM categories WHERE user_id = ?1 ORDER BY position, created_at")
    .bind(userId)
    .all<CategoryRow>();

  const categories = await Promise.all(res.results.map((r) => toCategory(c.env.DB, c.env, r)));
  return c.json({ categories });
});

// POST / — cria categoria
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
  // 0023 · cifra obrigatória e sem cerimônia: o nome já nasce cifrado (regime 'server') se a
  // cifra está ligada — mesmo pacto de POST /sources.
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

// PATCH /:id — atualiza categoria (estreito: só os campos enviados)
categoryRoutes.patch("/:id", zValidator("json", updateCategorySchema), async (c) => {
  const userId = c.var.userId;
  const catId = c.req.param("id");
  const body = c.req.valid("json");

  const owns = await c.env.DB.prepare("SELECT 1 FROM categories WHERE id = ?1 AND user_id = ?2")
    .bind(catId, userId)
    .first();
  if (!owns) return c.json({ error: "not_found" }, 404);

  // Mover pra dentro de outra pasta (parent_id não-nulo): pai válido + anti-ciclo (mesmo guarda do
  // Caderno). parent_id = null volta a pasta pra raiz — sempre ok. Sem estes guardas, uma subárvore
  // pendurada em si mesma some do GET e vira lixo inalcançável.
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
    // 0023: nome troca inteiro (nunca "parcial") — sempre re-cifra os 3 campos juntos, nunca
    // deixa `enc` mentir sobre o que está de fato na coluna `name` (mesmo pacto de PATCH /sources/:id).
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

// DELETE /:id — apaga categoria (cascade em source_categories)
categoryRoutes.delete("/:id", async (c) => {
  const userId = c.var.userId;
  const catId = c.req.param("id");

  const owns = await c.env.DB.prepare("SELECT 1 FROM categories WHERE id = ?1 AND user_id = ?2")
    .bind(catId, userId)
    .first();
  if (!owns) return c.json({ error: "not_found" }, 404);

  // 0017 · cascade CALMO do vínculo por Área: apagar a área SOLTA os vínculos, nunca destrói o
  // conteúdo. No Caderno é automático (note_pages.category_id ON DELETE SET NULL). Nas Tarefas o
  // vínculo mora em sources.config.section_links (JSON, sem FK) → soltamos à mão aqui: a SEÇÃO fica,
  // só perde a etiqueta. Escopo user_id em toda query (§9); só as MINHAS Tarefas.
  await c.env.DB.batch(await prepareCategoryDelete(c.env.DB, userId, catId));

  return c.json({ deleted: true });
});
