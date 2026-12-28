// Access to internal tools: authentication and role are always decided in the Worker. Returning 404 to non-mods
// avoids revealing that the area exists.
import type { Context, Next } from "hono";
import type { AppBindings } from "../env";

export async function requireMod(c: Context<AppBindings>, next: Next) {
  // Without MOD_EMAIL configured, nobody is a moderator.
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
