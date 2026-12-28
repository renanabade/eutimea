// worker/auth/session.ts — sessão por cookie HttpOnly no D1 (remember 180 dias, herdado do firelink).
//
// O D1 guarda apenas o HASH SHA-256 do token; o token cru vive só no cookie do dono.
// Um vazamento do banco não entrega sessões reutilizáveis (CONTRACTS §9, hardening).

import type { Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { AppBindings } from "../env";

const REMEMBER_DAYS = 180;

const isHttps = (c: Context<AppBindings>) => new URL(c.req.url).protocol === "https:";

/** Nome do cookie de sessão. Em https usamos o prefixo __Host- (exige Secure + Path=/ +
 *  sem Domain): blinda contra injeção de cookie por subdomínio. Em http (dev local) o
 *  browser rejeitaria __Host-, então caímos no nome simples. */
export function sessionCookieName(c: Context<AppBindings>): string {
  return isHttps(c) ? "__Host-eut_session" : "eut_session";
}

/** SHA-256 hex do token opaco — é o que persiste no D1. */
export async function hashToken(raw: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Cria a linha de sessão (guardando o hash) e grava o cookie com o token cru. */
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
    // Secure só em https (em http://localhost o cookie Secure não seria enviado).
    secure: isHttps(c),
    maxAge: REMEMBER_DAYS * 86_400,
    expires,
  });
  return token;
}

/** Resolve o userId da sessão a partir do cookie (hash + checagem de expiração), ou null.
 *  Ponto único usado pelo middleware e pelas rotas de /me — impossível esquecer o hash. */
export async function resolveUserId(c: Context<AppBindings>): Promise<string | null> {
  const raw = getCookie(c, sessionCookieName(c));
  if (!raw) return null;

  const row = await c.env.DB.prepare("SELECT user_id, expires_at FROM sessions WHERE id = ?1")
    .bind(await hashToken(raw))
    .first<{ user_id: string; expires_at: string }>();

  if (!row || row.expires_at <= new Date().toISOString()) return null;
  return row.user_id;
}

/** Hash (id no D1) da sessão ATUAL, a partir do cookie — ou null se não há cookie. Usado pela
 *  troca de senha logada pra derrubar as OUTRAS sessões mantendo a deste dispositivo viva. */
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
