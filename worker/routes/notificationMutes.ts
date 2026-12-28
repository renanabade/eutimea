// "Do not notify" per item (#73): syncs across devices; the account comes from the session.
import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "../lib/validator";
import type { AppBindings } from "../env";
import { MUTE_KEY } from "../../shared/notificationMutes";

export const notificationMuteRoutes = new Hono<AppBindings>();
const body = z.object({ item_key: z.string().regex(MUTE_KEY) });

notificationMuteRoutes.get("/mutes", async (c) => {
  const rows = await c.env.DB.prepare("SELECT item_key FROM notification_mutes WHERE user_id=?1 ORDER BY item_key")
    .bind(c.var.userId)
    .all<{ item_key: string }>();
  return c.json({ keys: rows.results.map((row) => row.item_key) });
});
notificationMuteRoutes.put("/mutes", zValidator("json", body), async (c) => {
  await c.env.DB.prepare("INSERT OR IGNORE INTO notification_mutes(user_id,item_key) VALUES (?1,?2)")
    .bind(c.var.userId, c.req.valid("json").item_key)
    .run();
  return c.json({ ok: true });
});
notificationMuteRoutes.delete("/mutes", zValidator("json", body), async (c) => {
  await c.env.DB.prepare("DELETE FROM notification_mutes WHERE user_id=?1 AND item_key=?2")
    .bind(c.var.userId, c.req.valid("json").item_key)
    .run();
  return c.body(null, 204);
});
