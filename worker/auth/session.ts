// worker/auth/session.ts: session via HttpOnly cookie in D1 (remember 180 days, inherited from firelink).
//
// D1 stores only the SHA-256 HASH of the token; the raw token lives only in the owner's cookie. A database leak
// does not hand out reusable sessions (CONTRACTS §9, hardening).

import type { Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { AppBindings } from "../env";

const REMEMBER_DAYS = 180;

const isHttps = (c: Context<AppBindings>) => new URL(c.req.url).protocol === "https:";

/**
 * Session cookie name. On https we use the __Host- prefix (requires Secure + Path=/ + no Domain): shields against
 * cookie injection by a subdomain. On http (local dev) the browser would reject __Host-, so we fall back to the
 * plain name.
 */
export function sessionCookieName(c: Context<AppBindings>): string {
  return isHttps(c) ? "__Host-eut_session" : "eut_session";
}

/** SHA-256 hex of the opaque token: this is what persists in D1. */
export async function hashToken(raw: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Creates the session row (storing the hash) and sets the cookie with the raw token. */
export async function startSession(c: Context<AppBindings>, userId: string): Promise<string> {
  const token = crypto.randomUUID() + crypto.randomUUID().replace(/-/g, "");
  const expires = new Date(Date.now() + REMEMBER_DAYS * 86_400_000);

  await c.env.DB.prepare("INSERT INTO sessions (id, user_id, expires_at, user_agent) VALUES (?1, ?2, ?3, ?4)")
    .bind(await hashToken(token), userId, expires.toISOString(), c.req.header("user-agent") ?? null)
    .run();

  setCookie(c, sessionCookieName(c), token, {
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
    // Secure only on https (on http://localhost a Secure cookie would not be sent).
    secure: isHttps(c),
    maxAge: REMEMBER_DAYS * 86_400,
    expires,
  });
  return token;
}

/**
 * Resolves the session's userId from the cookie (hash + expiry check), or null. Single point used by the middleware
 * and the /me routes: impossible to forget the hash.
 */
export async function resolveUserId(c: Context<AppBindings>): Promise<string | null> {
  const raw = getCookie(c, sessionCookieName(c));
  if (!raw) return null;

  const row = await c.env.DB.prepare("SELECT user_id, expires_at FROM sessions WHERE id = ?1")
    .bind(await hashToken(raw))
    .first<{ user_id: string; expires_at: string }>();

  if (!row || row.expires_at <= new Date().toISOString()) return null;
  return row.user_id;
}

/**
 * Hash (id in D1) of the CURRENT session, from the cookie, or null if there is no cookie. Used by the logged-in
 * password change to drop the OTHER sessions while keeping this device's alive.
 */
export async function currentSessionId(c: Context<AppBindings>): Promise<string | null> {
  const raw = getCookie(c, sessionCookieName(c));
  return raw ? hashToken(raw) : null;
}

/** Revoke the request's session. Guarded clients retain the now-invalid cookie:
 * a late Set-Cookie expiration could otherwise erase a newer login's cookie. */
export async function endSession(
  c: Context<AppBindings>,
  { clearCookie = true }: { clearCookie?: boolean } = {},
): Promise<void> {
  const name = sessionCookieName(c);
  const raw = getCookie(c, name);
  if (raw) {
    try {
      await c.env.DB.prepare("DELETE FROM sessions WHERE id = ?1")
        .bind(await hashToken(raw))
        .run();
    } catch (err) {
      // Without cookie expiration, successful revocation is required for success.
      if (!clearCookie) throw err;
      console.error("end_session_db_error", err);
    }
  }
  if (clearCookie) deleteCookie(c, name, { path: "/", secure: isHttps(c) });
}
