// worker/routes/suggestions.ts: beta suggestion channel (writes one row per submission). user_id scope on EVERY
// query (CONTRACTS §9): user_id ALWAYS comes from the session context, NEVER from the body. `text` is user DATA:
// persisted verbatim, never becomes an i18n key (§8).

import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import type { AppBindings } from "../env";
import { createSuggestionSchema } from "../../shared/schemas";
import { LIMITS } from "../../shared/limits";

export const suggestionRoutes = new Hono<AppBindings>();

// POST /: saves the logged in user's suggestion.
suggestionRoutes.post("/", zValidator("json", createSuggestionSchema), async (c) => {
  const userId = c.var.userId;
  const { text } = c.req.valid("json");

  // Calm daily cap (24h window): stops flood or a looping bug without punishing real use. Scoped by user_id (§9):
  // never counts another account's suggestion.
  const recent = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM suggestions WHERE user_id = ?1 AND created_at >= datetime('now', '-1 day')",
  )
    .bind(userId)
    .first<{ n: number }>();
  if ((recent?.n ?? 0) >= LIMITS.suggestionsPerDay) {
    return c.json({ error: "daily_limit", limit: "suggestions" }, 429);
  }

  const id = crypto.randomUUID();
  await c.env.DB.prepare("INSERT INTO suggestions (id, user_id, text) VALUES (?1, ?2, ?3)")
    .bind(id, userId, text)
    .run();

  return c.json({ ok: true }, 201);
});
