// Inscrição de web push do lembrete diário (#73). A conta vem da sessão; o endereço só é aceito se
// for de um serviço de push conhecido, porque o cron faz POST nele.
import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "../lib/validator";
import type { AppBindings } from "../env";
import { isPushEndpoint, webPushConfigured } from "../lib/webPush";

export const pushRoutes = new Hono<AppBindings>();

const endpoint = z.string().max(1000).refine(isPushEndpoint, "invalid_endpoint");
const reminder = z.object({
  remind_at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  dow: z.array(z.number().int().min(0).max(6)).max(7),
});

pushRoutes.get("/key", (c) => c.json({ key: webPushConfigured(c.env) ? c.env.VAPID_PUBLIC_KEY : null }));

/** Qual aviso o service worker mostra para um push vazio: o cutucão recente de um amigo ou o
 *  lembrete do dia. Só o tipo; nada de nome nem de conteúdo. */
pushRoutes.get("/notice", async (c) => {
  const nudge = await c.env.DB.prepare(
    "SELECT 1 FROM friend_nudges WHERE to_user=?1 AND created_at >= datetime('now','-30 minutes') LIMIT 1",
  )
    .bind(c.var.userId)
    .first();
  return c.json({ kind: nudge ? "nudge" : "daily" });
});

/** Grava a inscrição deste aparelho e o horário do lembrete da conta. */
pushRoutes.post("/subscribe", zValidator("json", reminder.extend({ endpoint })), async (c) => {
  if (!webPushConfigured(c.env)) return c.json({ error: "push_unavailable" }, 503);
  const { endpoint, remind_at, dow } = c.req.valid("json"),
    userId = c.var.userId;
  await c.env.DB.batch([
    // Um endereço pertence a um aparelho; se outra conta entrou nele, a inscrição passa para esta.
    c.env.DB.prepare(
      "INSERT INTO push_subscriptions(endpoint,user_id) VALUES (?1,?2) ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id",
    ).bind(endpoint, userId),
    c.env.DB.prepare(
      `INSERT INTO push_daily_reminders(user_id,remind_at,dow_json) VALUES (?1,?2,?3)
      ON CONFLICT(user_id) DO UPDATE SET remind_at=excluded.remind_at, dow_json=excluded.dow_json, updated_at=datetime('now')`,
    ).bind(userId, remind_at, JSON.stringify([...new Set(dow)].sort())),
  ]);
  return c.json({ ok: true });
});

/** Troca o horário ou os dias sem mexer nas inscrições. */
pushRoutes.put("/daily", zValidator("json", reminder), async (c) => {
  const { remind_at, dow } = c.req.valid("json");
  const result = await c.env.DB.prepare(
    "UPDATE push_daily_reminders SET remind_at=?2, dow_json=?3, updated_at=datetime('now') WHERE user_id=?1",
  )
    .bind(c.var.userId, remind_at, JSON.stringify([...new Set(dow)].sort()))
    .run();
  return result.meta.changes ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
});

/** Desliga neste aparelho. Sem nenhum aparelho inscrito, o horário da conta também sai. */
pushRoutes.delete(
  "/subscribe",
  zValidator("json", z.object({ endpoint: z.string().max(1000).optional() })),
  async (c) => {
    const userId = c.var.userId,
      { endpoint } = c.req.valid("json");
    await c.env.DB.batch([
      endpoint
        ? c.env.DB.prepare("DELETE FROM push_subscriptions WHERE user_id=?1 AND endpoint=?2").bind(userId, endpoint)
        : c.env.DB.prepare("DELETE FROM push_subscriptions WHERE user_id=?1").bind(userId),
      c.env.DB.prepare(
        "DELETE FROM push_daily_reminders WHERE user_id=?1 AND NOT EXISTS (SELECT 1 FROM push_subscriptions WHERE user_id=?1)",
      ).bind(userId),
    ]);
    return c.body(null, 204);
  },
);
