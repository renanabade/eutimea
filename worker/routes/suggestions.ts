// worker/routes/suggestions.ts — canal de sugestões do beta (grava uma linha por envio).
// Escopo user_id em TODO query (CONTRACTS §9): o user_id vem SEMPRE do contexto da sessão,
// NUNCA do body. `text` é DADO do usuário — persiste verbatim, nunca vira chave i18n (§8).

import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import type { AppBindings } from "../env";
import { createSuggestionSchema } from "../../shared/schemas";
import { LIMITS } from "../../shared/limits";

export const suggestionRoutes = new Hono<AppBindings>();

// POST / — grava a sugestão do usuário logado.
suggestionRoutes.post("/", zValidator("json", createSuggestionSchema), async (c) => {
  const userId = c.var.userId;
  const { text } = c.req.valid("json");

  // Teto calmo por dia (janela de 24h): barra flood/bug em loop sem punir uso real.
  // Escopado por user_id (§9) — nunca conta a sugestão de outra conta.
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
