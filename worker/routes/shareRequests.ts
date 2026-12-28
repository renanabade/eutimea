// worker/routes/shareRequests.ts — compartilhar uma fonte com um AMIGO (CONTRACTS §13).
//
// O dono escolhe um amigo e cria um pedido; o amigo aceita ou recusa. Ser amigo não dá acesso a nada:
// até o aceite, quem recebe vê só o nome da fonte e de quem convidou. O amigo é indicado pelo id da
// AMIZADE, resolvido com a conta da sessão; nenhuma rota aceita nem devolve user_id.
// O pedido só vale enquanto os dois são amigos, quem convidou é o dono e o prazo não passou: toda
// leitura e o aceite conferem as três coisas. Depois do aceite a pessoa é participante como quem
// entrou pelo link (source_members), e desfazer a amizade não a tira: o dono remove ou ela sai.

import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "../lib/validator";
import type { AppBindings } from "../env";
import { SHAREABLE_TYPES } from "../../shared/types";
import { isRetiredSource } from "../../shared/retiredTools";
import { LIMITS } from "../../shared/limits";
import { sourceAccess } from "../lib/access";
import { decryptTitle } from "../lib/sourceCrypto";

export const shareRequestRoutes = new Hono<AppBindings>();

const REQUEST_DAYS = 7;
const nowIso = () => new Date().toISOString();

/** Pedido vivo: dentro do prazo (?1 = agora), de quem ainda é o dono e ainda é amigo de quem recebe. */
const LIVE_REQUEST = `
  FROM share_requests r
  JOIN sources s ON s.id = r.source_id AND s.user_id = r.from_user
  JOIN friendships f ON f.user_a = min(r.from_user, r.to_user) AND f.user_b = max(r.from_user, r.to_user)
  WHERE r.expires_at > ?1`;

const FRIEND_OF = `
  FROM friendships f JOIN users u ON u.id = CASE WHEN f.user_a = ?2 THEN f.user_b ELSE f.user_a END
  WHERE f.id = ?1 AND (f.user_a = ?2 OR f.user_b = ?2)`;

const friendSchema = z.object({ friend_id: z.string().min(1).max(64) }).strict();

// --- lado do DONO --------------------------------------------------------------------

/** GET /sources/:id/friend-requests — os amigos do dono e a situação de cada um nesta fonte. */
shareRequestRoutes.get("/sources/:id/friend-requests", async (c) => {
  const me = c.var.userId;
  const sourceId = c.req.param("id");
  const access = await sourceAccess(c.env.DB, sourceId, me);
  if (!access || access.role !== "owner") return c.json({ error: "not_found" }, 404);
  const rows = await c.env.DB.prepare(
    `SELECT f.id, u.display_name AS name, u.avatar,
            EXISTS (SELECT 1 FROM source_members m WHERE m.source_id = ?2 AND m.user_id = u.id) AS joined,
            EXISTS (SELECT 1 FROM share_requests r
                    WHERE r.source_id = ?2 AND r.to_user = u.id AND r.from_user = ?1 AND r.expires_at > ?3) AS pending
     FROM friendships f
     JOIN users u ON u.id = CASE WHEN f.user_a = ?1 THEN f.user_b ELSE f.user_a END
     WHERE f.user_a = ?1 OR f.user_b = ?1
     ORDER BY f.created_at`,
  )
    .bind(me, sourceId, nowIso())
    .all<{ id: string; name: string | null; avatar: string | null; joined: number; pending: number }>();
  return c.json({
    friends: rows.results.map((row) => ({
      id: row.id,
      name: row.name,
      avatar: row.avatar ?? null,
      status: row.joined ? "member" : row.pending ? "pending" : "none",
    })),
  });
});

/** POST /sources/:id/friend-requests — convida um amigo. Repetir só renova o prazo. */
shareRequestRoutes.post("/sources/:id/friend-requests", zValidator("json", friendSchema), async (c) => {
  const me = c.var.userId;
  const sourceId = c.req.param("id");
  const access = await sourceAccess(c.env.DB, sourceId, me);
  if (!access || access.role !== "owner") return c.json({ error: "not_found" }, 404);
  const type = access.type ?? "";
  if (access.subscribed || !(SHAREABLE_TYPES as string[]).includes(type) || isRetiredSource({ type })) {
    return c.json({ error: "not_shareable" }, 422);
  }
  const friend = await c.env.DB.prepare(`SELECT u.id ${FRIEND_OF}`)
    .bind(c.req.valid("json").friend_id, me)
    .first<{ id: string }>();
  if (!friend) return c.json({ error: "not_found" }, 404);

  const state = await c.env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM source_members WHERE source_id = ?1) AS members,
            EXISTS (SELECT 1 FROM source_members WHERE source_id = ?1 AND user_id = ?2) AS joined,
            (SELECT COUNT(*) FROM share_requests
             WHERE from_user = ?3 AND expires_at > ?4 AND NOT (source_id = ?1 AND to_user = ?2)) AS live`,
  )
    .bind(sourceId, friend.id, me, nowIso())
    .first<{ members: number; joined: number; live: number }>();
  if (state?.joined) return c.json({ status: "member" });
  if ((state?.members ?? 0) >= LIMITS.membersPerSource)
    return c.json({ error: "limit_reached", limit: "members" }, 422);
  if ((state?.live ?? 0) >= LIMITS.liveInvitesPerUser) return c.json({ error: "limit_reached", limit: "invites" }, 422);

  const expires = new Date(Date.now() + REQUEST_DAYS * 86_400_000).toISOString();
  await c.env.DB.prepare(
    `INSERT INTO share_requests(id, source_id, from_user, to_user, expires_at) VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT(source_id, to_user) DO UPDATE SET from_user = excluded.from_user, expires_at = excluded.expires_at`,
  )
    .bind(crypto.randomUUID(), sourceId, me, friend.id, expires)
    .run();
  return c.json({ status: "pending" }, 201);
});

/** DELETE /sources/:id/friend-requests/:friendId — o dono desiste do convite antes do aceite. */
shareRequestRoutes.delete("/sources/:id/friend-requests/:friendId", async (c) => {
  const me = c.var.userId;
  const sourceId = c.req.param("id");
  const access = await sourceAccess(c.env.DB, sourceId, me);
  if (!access || access.role !== "owner") return c.json({ error: "not_found" }, 404);
  const friend = await c.env.DB.prepare(`SELECT u.id ${FRIEND_OF}`)
    .bind(c.req.param("friendId"), me)
    .first<{ id: string }>();
  if (!friend) return c.json({ error: "not_found" }, 404);
  await c.env.DB.prepare("DELETE FROM share_requests WHERE source_id = ?1 AND to_user = ?2")
    .bind(sourceId, friend.id)
    .run();
  return c.json({ deleted: true });
});

// --- lado de QUEM RECEBE -------------------------------------------------------------

/** GET /share-requests — o que amigos querem compartilhar comigo e ainda espera resposta. */
shareRequestRoutes.get("/share-requests", async (c) => {
  const me = c.var.userId;
  const rows = await c.env.DB.prepare(
    `SELECT r.id, s.id AS source_id, s.user_id, s.type, s.title, s.title_enc, s.enc,
            (SELECT display_name FROM users WHERE id = r.from_user) AS from_name,
            (SELECT avatar FROM users WHERE id = r.from_user) AS from_avatar
     ${LIVE_REQUEST} AND r.to_user = ?2
       AND NOT EXISTS (SELECT 1 FROM source_members m WHERE m.source_id = r.source_id AND m.user_id = ?2)
     ORDER BY r.created_at`,
  )
    .bind(nowIso(), me)
    .all<{
      id: string;
      source_id: string;
      user_id: string;
      type: string;
      title: string;
      title_enc: string | null;
      enc: number;
      from_name: string | null;
      from_avatar: string | null;
    }>();
  const requests = await Promise.all(
    rows.results.map(async (row) => ({
      id: row.id,
      type: row.type,
      // Classe C: decifra com a chave do DONO, como a prévia do link.
      title: await decryptTitle(c.env.DB, c.env, "sources", {
        id: row.source_id,
        user_id: row.user_id,
        title: row.title,
        title_enc: row.title_enc,
        enc: row.enc,
      }),
      from_name: row.from_name,
      from_avatar: row.from_avatar ?? null,
    })),
  );
  return c.json({ requests });
});

/** POST /share-requests/:id/accept — entra na fonte como participante. */
shareRequestRoutes.post("/share-requests/:id/accept", async (c) => {
  const me = c.var.userId;
  const id = c.req.param("id");
  const request = await c.env.DB.prepare(`SELECT r.source_id ${LIVE_REQUEST} AND r.id = ?2 AND r.to_user = ?3`)
    .bind(nowIso(), id, me)
    .first<{ source_id: string }>();
  if (!request) return c.json({ error: "not_found" }, 404);

  // O próprio INSERT confere de novo pedido, amizade, dono e limite: um cancelamento ou outra entrada
  // entre a leitura acima e aqui não vira acesso. O pedido só sai se a pessoa entrou.
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT OR IGNORE INTO source_members (source_id, user_id, role)
       SELECT r.source_id, r.to_user, 'editor' ${LIVE_REQUEST} AND r.id = ?2 AND r.to_user = ?3
         AND (SELECT COUNT(*) FROM source_members m WHERE m.source_id = r.source_id) < ?4`,
    ).bind(nowIso(), id, me, LIMITS.membersPerSource),
    c.env.DB.prepare(
      `DELETE FROM share_requests WHERE id = ?1 AND to_user = ?2
         AND EXISTS (SELECT 1 FROM source_members m WHERE m.source_id = share_requests.source_id AND m.user_id = ?2)`,
    ).bind(id, me),
  ]);
  const access = await sourceAccess(c.env.DB, request.source_id, me);
  if (access) return c.json({ source_id: request.source_id, joined: true });
  const still = await c.env.DB.prepare(`SELECT 1 ${LIVE_REQUEST} AND r.id = ?2 AND r.to_user = ?3`)
    .bind(nowIso(), id, me)
    .first();
  return still ? c.json({ error: "limit_reached", limit: "members" }, 422) : c.json({ error: "not_found" }, 404);
});

/** POST /share-requests/:id/decline — recusa. Quem convidou não recebe aviso. */
shareRequestRoutes.post("/share-requests/:id/decline", async (c) => {
  const result = await c.env.DB.prepare("DELETE FROM share_requests WHERE id = ?1 AND to_user = ?2 RETURNING id")
    .bind(c.req.param("id"), c.var.userId)
    .first();
  return result ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
});
