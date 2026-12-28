// worker/auth/codes.ts — six-digit codes sent by e-mail (signup, unlock, password reset) and the
// attempt counters around them. Shared by worker/routes/auth.ts and worker/routes/authReset.ts.

import type { Context } from "hono";
import type { AppBindings, Env } from "../env";
import { hashToken } from "./session";
import { sendEmail, type LocalizedEmail } from "../lib/email";
import { AUTH_CODE_RESEND_MS, AUTH_CODE_TTL_MS } from "../../shared/authCodes";

/** Soma uma tentativa no próprio banco e devolve o total da janela. Atômico: requisições em
 *  paralelo não leem o mesmo valor e gravam o mesmo +1. Janela vencida recomeça em 1. */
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
 * O hash do código leva a finalidade e a conta junto. Com só o código, duas contas com o mesmo
 * código pendente colidiam no UNIQUE de auth_tokens.token_hash e o cadastro caía com 500; e a
 * busca é sempre por user_id + purpose + hash, nunca pelo hash sozinho.
 */
export const hashAuthCode = (purpose: AuthCodePurpose, userId: string, code: string) =>
  hashToken(`${purpose}\n${userId}\n${code}`);

/** Emite um código de seis dígitos e envia por e-mail. Um código emitido há menos de
 *  AUTH_CODE_RESEND_MS continua valendo e não sai outro (a rota pública não vira canhão de e-mail). */
export async function issueAuthCode(
  env: Env,
  purpose: AuthCodePurpose,
  userId: string,
  email: string,
  template: (code: string) => LocalizedEmail,
  keepValid = false,
): Promise<void> {
  const now = Date.now();
  // keepValid: um código ainda dentro da validade continua sendo o da vez (não troca o código
  // que a pessoa talvez esteja digitando). Sem ele, só a espera entre reenvios segura.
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

/** Corre depois da resposta quando há contexto de execução: e-mail que existe e e-mail que não
 *  existe respondem no mesmo tempo. */
export function afterResponse(c: Context<AppBindings>, work: Promise<unknown>) {
  const guarded = work.catch(() => console.error("auth_code_issue_failed"));
  try {
    c.executionCtx.waitUntil(guarded);
  } catch {
    /* sem contexto: a promessa segue sozinha */
  }
}
