// worker/routes/shareRequests.ts: share a source with a FRIEND (CONTRACTS §13).
//
// The owner picks a friend and creates a request; the friend accepts or declines. Being a friend gives access to
// nothing: until acceptance, the recipient sees only the source name and who invited. The friend is identified by
// the FRIENDSHIP id, resolved with the session account; no route accepts or returns user_id. The request is only
// valid while the two are friends, the inviter is the owner and the deadline has not passed: every read and the
// acceptance check all three. After acceptance the person is a participant like someone who joined by link
// (source_members), and ending the friendship does not remove them: the owner removes them or they leave.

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

/**
 * Live request: within the deadline (?1 = now), from someone who is still the owner and still a friend of the
 * recipient.
 */
const LIVE_REQUEST = `
  FROM share_requests r
  JOIN sources s ON s.id = r.source_id AND s.user_id = r.from_user
  JOIN friendships f ON f.user_a = min(r.from_user, r.to_user) AND f.user_b = max(r.from_user, r.to_user)
  WHERE r.expires_at > ?1`;

const FRIEND_OF = `
  FROM friendships f JOIN users u ON u.id = CASE WHEN f.user_a = ?2 THEN f.user_b ELSE f.user_a END
  WHERE f.id = ?1 AND (f.user_a = ?2 OR f.user_b = ?2)`;

const friendSchema = z.object({ friend_id: z.string().min(1).max(64) }).strict();

// --- the OWNER's side ---

/** GET /sources/:id/friend-requests: the owner's friends and each one's status on this source. */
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

/** POST /sources/:id/friend-requests: invites a friend. Repeating only renews the deadline. */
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

/** DELETE /sources/:id/friend-requests/:friendId: the owner withdraws the invitation before acceptance. */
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

// --- the RECIPIENT's side ---

/** GET /share-requests: what friends want to share with me and still awaits an answer. */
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
      // Class C: decrypts with the OWNER's key, like the link preview.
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

/** POST /share-requests/:id/accept: joins the source as a participant. */
shareRequestRoutes.post("/share-requests/:id/accept", async (c) => {
  const me = c.var.userId;
  const id = c.req.param("id");
  const request = await c.env.DB.prepare(`SELECT r.source_id ${LIVE_REQUEST} AND r.id = ?2 AND r.to_user = ?3`)
    .bind(nowIso(), id, me)
    .first<{ source_id: string }>();
  if (!request) return c.json({ error: "not_found" }, 404);

  // The INSERT itself checks request, friendship, owner and limit again: a cancellation or another join between the
  // read above and here does not become access. The request is only removed if the person got in.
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

/** POST /share-requests/:id/decline: declines. The inviter gets no notice. */
shareRequestRoutes.post("/share-requests/:id/decline", async (c) => {
  const result = await c.env.DB.prepare("DELETE FROM share_requests WHERE id = ?1 AND to_user = ?2 RETURNING id")
    .bind(c.req.param("id"), c.var.userId)
    .first();
  return result ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
});
