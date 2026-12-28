// Acesso às ferramentas internas: autenticação e papel são sempre decididos no Worker.
// Retornar 404 para quem não é mod evita revelar que a área existe.
import type { Context, Next } from "hono";
import type { AppBindings } from "../env";

export async function requireMod(c: Context<AppBindings>, next: Next) {
  // Sem MOD_EMAIL configurado, ninguém é moderador.
  const modEmail = c.env.MOD_EMAIL?.trim();
  if (!modEmail) return c.json({ error: "not_found" }, 404);
  const row = await c.env.DB.prepare(
    `SELECT 1
       FROM users u
       JOIN auth_identities i ON i.user_id = u.id
       WHERE u.id = ?1
         AND u.role = 'mod'
         AND LOWER(COALESCE(i.email, i.provider_uid)) = LOWER(?2)
       LIMIT 1`,
  )
    .bind(c.var.userId, modEmail)
    .first();

  if (!row) return c.json({ error: "not_found" }, 404);
  await next();
}
