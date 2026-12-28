import { Hono } from "hono";
import type { AppBindings } from "../env";
import { createSubscription, listSubscriptions, refreshSubscription } from "../lib/calendarSubscriptions";

// Calendars subscribed by iCal link (#75). Removing the subscription means deleting the calendar (DELETE
// /api/sources/:id), which takes the events and the encrypted link with it.
export const calendarSubscriptionRoutes = new Hono<AppBindings>();

const MANUAL_REFRESH_MIN_MS = 60_000;

calendarSubscriptionRoutes.get("/", async (c) => c.json(await listSubscriptions(c.env, c.var.userId)));

calendarSubscriptionRoutes.post("/", async (c) => {
  const body = await c.req
    .json<{ url?: unknown; title?: unknown; color?: unknown }>()
    .catch(() => ({}) as Record<string, unknown>);
  if (typeof body.url !== "string") return c.json({ error: "link_empty" }, 400);
  const created = await createSubscription(c.env, c.var.userId, {
    url: body.url,
    title: typeof body.title === "string" ? body.title : undefined,
    color: typeof body.color === "string" ? body.color.slice(0, 32) : null,
  });
  if (!created.ok)
    return c.json({ error: created.error, ...(created.limit ? { limit: created.limit } : {}) }, created.status);
  return c.json(created, 201);
});

calendarSubscriptionRoutes.post("/:id/refresh", async (c) => {
  const row = await c.env.DB.prepare(
    "SELECT last_fetched_at FROM calendar_subscriptions WHERE source_id = ?1 AND user_id = ?2",
  )
    .bind(c.req.param("id"), c.var.userId)
    .first<{ last_fetched_at: string | null }>();
  if (!row) return c.json({ error: "not_found" }, 404);
  if (row.last_fetched_at && Date.now() - Date.parse(row.last_fetched_at) < MANUAL_REFRESH_MIN_MS)
    return c.json({ error: "rate_limited" }, 429);
  const result = await refreshSubscription(c.env, c.req.param("id"), { force: true });
  if (!result.ok && result.error === "busy") return c.json({ error: "busy" }, 409);
  return c.json({ ...result, ...(await listSubscriptions(c.env, c.var.userId)) });
});
