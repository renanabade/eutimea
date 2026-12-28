import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import { z } from "zod";
import type { AppBindings } from "../env";
import { resolveUserId, hashToken, startSession } from "../auth/session";

export const nativeAuthRoutes = new Hono<AppBindings>();
const hex = z.string().regex(/^[a-f0-9]{64}$/);
nativeAuthRoutes.post(
  "/authorize",
  zValidator("json", z.object({ challenge: hex, state: z.string().uuid() })),
  async (c) => {
    const userId = await resolveUserId(c);
    if (!userId) return c.json({ error: "unauthorized" }, 401);
    const user = await c.env.DB.prepare("SELECT email_verified_at FROM users WHERE id=?1")
      .bind(userId)
      .first<{ email_verified_at: string | null }>();
    if (!user?.email_verified_at) return c.json({ error: "email_not_verified" }, 403);
    const { challenge, state } = c.req.valid("json");
    const code = (crypto.randomUUID() + crypto.randomUUID()).replaceAll("-", "");
    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM native_auth_codes WHERE expires_at < ?1 OR user_id=?2").bind(Date.now(), userId),
      c.env.DB.prepare(
        "INSERT INTO native_auth_codes (code_hash,user_id,challenge,expires_at) VALUES (?1,?2,?3,?4)",
      ).bind(await hashToken(code), userId, challenge, Date.now() + 300000),
    ]);
    // Fixed callback: neither an arbitrary redirect nor a session token is ever returned.
    return c.json({ url: `com.eutimea.app://auth?code=${code}&state=${state}` });
  },
);
// `platform`: the iOS app sends it; it is accepted and not used.
nativeAuthRoutes.post(
  "/exchange",
  zValidator("json", z.object({ code: hex, verifier: hex, platform: z.enum(["android", "ios"]).optional() })),
  async (c) => {
    const { code, verifier } = c.req.valid("json");
    const row = await c.env.DB.prepare(
      "DELETE FROM native_auth_codes WHERE code_hash=?1 AND challenge=?2 AND expires_at>?3 RETURNING user_id",
    )
      .bind(await hashToken(code), await hashToken(verifier), Date.now())
      .first<{ user_id: string }>();
    if (!row) return c.json({ error: "invalid_token" }, 400);
    await startSession(c, row.user_id);
    return c.json({ ok: true });
  },
);
