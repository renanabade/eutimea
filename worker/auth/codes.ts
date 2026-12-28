// worker/auth/codes.ts — six-digit codes sent by e-mail (signup, unlock, password reset) and the
// attempt counters around them. Shared by worker/routes/auth.ts and worker/routes/authReset.ts.

import type { Context } from "hono";
import type { AppBindings, Env } from "../env";
import { hashToken } from "./session";
import { sendEmail, type LocalizedEmail } from "../lib/email";
import { AUTH_CODE_RESEND_MS, AUTH_CODE_TTL_MS } from "../../shared/authCodes";

/**
 * Adds one attempt in the database itself and returns the window total. Atomic: parallel requests do not read the
 * same value and write the same +1. An expired window restarts at 1.
 */
export async function recordAttempt(db: Env["DB"], key: string, now: number, ttlMs: number): Promise<number> {
  const row = await db
    .prepare(
      `INSERT INTO auth_login_risk (risk_key, attempts, expires_at) VALUES (?1, 1, ?3)
     ON CONFLICT(risk_key) DO UPDATE SET
       attempts = CASE WHEN expires_at <= ?2 THEN 1 ELSE attempts + 1 END,
       expires_at = CASE WHEN expires_at <= ?2 THEN ?3 ELSE expires_at END
     RETURNING attempts`,
    )
    .bind(key, now, now + ttlMs)
    .first<{ attempts: number }>();
  return row?.attempts ?? 1;
}

export const accountLockKey = (email: string) => hashToken(`account-lock\n${email}`);

function sixDigitCode(): string {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  return String((bytes[0]! % 900_000) + 100_000);
}

export type AuthCodePurpose = "verify_signup" | "login_unlock" | "reset_code";

/**
 * The code hash carries the purpose and the account with it. With only the code, two accounts with the same pending
 * code collided on the UNIQUE of auth_tokens.token_hash and sign-up failed with 500; and the lookup is always by
 * user_id + purpose + hash, never by the hash alone.
 */
export const hashAuthCode = (purpose: AuthCodePurpose, userId: string, code: string) =>
  hashToken(`${purpose}\n${userId}\n${code}`);

/**
 * Issues a six-digit code and sends it by email. A code issued less than AUTH_CODE_RESEND_MS ago stays valid and no
 * other goes out (the public route does not become an email cannon).
 */
export async function issueAuthCode(
  env: Env,
  purpose: AuthCodePurpose,
  userId: string,
  email: string,
  template: (code: string) => LocalizedEmail,
  keepValid = false,
): Promise<void> {
  const now = Date.now();
  // keepValid: a code still within validity remains the current one (does not swap the code the person may be
  // typing). Without it, only the wait between resends holds.
  const recent = await env.DB.prepare(
    `SELECT 1 FROM auth_tokens WHERE user_id = ?1 AND purpose = ?2 AND used_at IS NULL
       AND (created_at > ?3 OR (?4 = 1 AND expires_at > ?5))`,
  )
    .bind(userId, purpose, now - AUTH_CODE_RESEND_MS, keepValid ? 1 : 0, now)
    .first();
  if (recent) return;
  const code = sixDigitCode();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM auth_tokens WHERE user_id = ?1 AND purpose = ?2").bind(userId, purpose),
    env.DB.prepare(
      `INSERT INTO auth_tokens (id, user_id, purpose, token_hash, expires_at, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
    ).bind(
      crypto.randomUUID(),
      userId,
      purpose,
      await hashAuthCode(purpose, userId, code),
      now + AUTH_CODE_TTL_MS,
      now,
    ),
  ]);
  await sendEmail(env, { to: email, ...template(code) });
}

/**
 * Runs after the response when there is an execution context: an email that exists and one that does not respond in
 * the same time.
 */
export function afterResponse(c: Context<AppBindings>, work: Promise<unknown>) {
  const guarded = work.catch(() => console.error("auth_code_issue_failed"));
  try {
    c.executionCtx.waitUntil(guarded);
  } catch {
    /* no context: the promise runs on its own */
  }
}
