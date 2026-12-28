import { Hono } from "hono";
import type { AppBindings } from "../env";
import { feedUrl, listFeeds, newFeedToken, ownedCalendarIds, renderFeed, tokenHash } from "../lib/calendarFeeds";

// Calendar subscription links (#75). Management requires a session; the feed itself is public via the token.
export const calendarFeedRoutes = new Hono<AppBindings>();

type FeedBody = { scope?: unknown; source_id?: unknown; source_ids?: unknown; hide_details?: unknown };

/** Only calendars the account owns go into a link: those shared by other people do not. */
async function validSelection(
  c: { env: AppBindings["Bindings"] },
  userId: string,
  ids: unknown,
): Promise<string[] | null> {
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string")) return null;
  const owned = new Set(await ownedCalendarIds(c.env, userId));
  const chosen = [...new Set(ids as string[])];
  return chosen.every((id) => owned.has(id)) ? chosen : null;
}

calendarFeedRoutes.get("/", async (c) => c.json({ feeds: await listFeeds(c.env, c.var.userId) }));

calendarFeedRoutes.post("/", async (c) => {
  const userId = c.var.userId;
  const body = await c.req.json<FeedBody>().catch(() => ({}) as FeedBody);
  const id = crypto.randomUUID();
  const token = newFeedToken();
  const hide = body.hide_details === true ? 1 : 0;
  if (body.scope === "source") {
    if (typeof body.source_id !== "string" || !(await ownedCalendarIds(c.env, userId)).includes(body.source_id))
      return c.json({ error: "not_found" }, 404);
    await c.env.DB.prepare(
      "INSERT INTO calendar_feeds (id, user_id, token_hash, scope, source_id, hide_details) VALUES (?1, ?2, ?3, 'source', ?4, ?5)",
    )
      .bind(id, userId, await tokenHash(token), body.source_id, hide)
      .run();
  } else if (body.scope === "all") {
    const selection = await validSelection(c, userId, body.source_ids);
    if (!selection) return c.json({ error: "invalid_selection" }, 400);
    await c.env.DB.batch([
      c.env.DB.prepare(
        "INSERT INTO calendar_feeds (id, user_id, token_hash, scope, hide_details) VALUES (?1, ?2, ?3, 'all', ?4)",
      ).bind(id, userId, await tokenHash(token), hide),
      ...selection.map((sourceId) =>
        c.env.DB.prepare("INSERT INTO calendar_feed_sources (feed_id, source_id) VALUES (?1, ?2)").bind(id, sourceId),
      ),
    ]);
  } else {
    return c.json({ error: "invalid_scope" }, 400);
  }
  return c.json({ id, url: feedUrl(c.env, token) }, 201);
});

calendarFeedRoutes.patch("/:id", async (c) => {
  const userId = c.var.userId;
  const feedId = c.req.param("id");
  const feed = await c.env.DB.prepare(
    "SELECT scope FROM calendar_feeds WHERE id = ?1 AND user_id = ?2 AND revoked_at IS NULL",
  )
    .bind(feedId, userId)
    .first<{ scope: string }>();
  if (!feed) return c.json({ error: "not_found" }, 404);
  const body = await c.req.json<FeedBody>().catch(() => ({}) as FeedBody);
  const statements: D1PreparedStatement[] = [];
  if (typeof body.hide_details === "boolean") {
    statements.push(
      c.env.DB.prepare("UPDATE calendar_feeds SET hide_details = ?3 WHERE id = ?1 AND user_id = ?2").bind(
        feedId,
        userId,
        body.hide_details ? 1 : 0,
      ),
    );
  }
  if (body.source_ids !== undefined) {
    if (feed.scope !== "all") return c.json({ error: "invalid_selection" }, 400);
    const selection = await validSelection(c, userId, body.source_ids);
    if (!selection) return c.json({ error: "invalid_selection" }, 400);
    statements.push(c.env.DB.prepare("DELETE FROM calendar_feed_sources WHERE feed_id = ?1").bind(feedId));
    statements.push(
      ...selection.map((sourceId) =>
        c.env.DB.prepare("INSERT INTO calendar_feed_sources (feed_id, source_id) VALUES (?1, ?2)").bind(
          feedId,
          sourceId,
        ),
      ),
    );
  }
  if (statements.length) await c.env.DB.batch(statements);
  return c.json({ feeds: await listFeeds(c.env, userId) });
});

// Generate a new link: the old token stops working in the same write.
calendarFeedRoutes.post("/:id/rotate", async (c) => {
  const token = newFeedToken();
  const written = await c.env.DB.prepare(
    "UPDATE calendar_feeds SET token_hash = ?3, last_accessed_on = NULL WHERE id = ?1 AND user_id = ?2 AND revoked_at IS NULL",
  )
    .bind(c.req.param("id"), c.var.userId, await tokenHash(token))
    .run();
  if (!(written.meta.changes > 0)) return c.json({ error: "not_found" }, 404);
  return c.json({ id: c.req.param("id"), url: feedUrl(c.env, token) });
});

calendarFeedRoutes.delete("/:id", async (c) => {
  const written = await c.env.DB.prepare(
    "UPDATE calendar_feeds SET revoked_at = datetime('now') WHERE id = ?1 AND user_id = ?2 AND revoked_at IS NULL",
  )
    .bind(c.req.param("id"), c.var.userId)
    .run();
  return written.meta.changes > 0 ? c.body(null, 204) : c.json({ error: "not_found" }, 404);
});

// The public feed: the token is the credential. Same response for an invalid or revoked token, with no detail;
// nothing here writes the token to logs.
export const calendarFeedPublicRoutes = new Hono<AppBindings>();
calendarFeedPublicRoutes.on(["GET", "HEAD"], "/:file", async (c) => {
  const match = /^([A-Za-z0-9_-]{43})\.ics$/.exec(c.req.param("file"));
  const feed = match ? await renderFeed(c.env, match[1]!) : null;
  const headers = {
    "x-robots-tag": "noindex",
    "cache-control": "private, max-age=300",
    "referrer-policy": "no-referrer",
  };
  if (!feed) return c.body("Not found", 404, headers);
  if (c.req.header("if-none-match") === feed.etag) return c.body(null, 304, { ...headers, etag: feed.etag });
  const ok = { ...headers, etag: feed.etag, "content-type": "text/calendar; charset=utf-8" };
  return c.req.method === "HEAD" ? c.body(null, 200, ok) : c.body(feed.body, 200, ok);
});
