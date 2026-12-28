// worker/founder/accounts.ts — achar a conta pelo e-mail e ativar o vitalício do comprador.
//
// O e-mail da conta mora em auth_identities.email (senha, Google e Apple). Contas por senha de
// antes da migration 0035 têm o e-mail em provider_uid; a condição cobre as duas formas.

/** Condição sobre auth_identities (alias `ai`) que casa o e-mail ?1 já em minúsculas. */
export const IDENTITY_EMAIL_MATCH =
  "(lower(ai.email) = ?1 OR (ai.provider = 'password' AND lower(ai.provider_uid) = ?1))";

/** Conferência antes da ativação (worker/founder, passo 1): só ativar se voltar exatamente 1 conta. */
export const FOUNDER_ACCOUNTS_SQL = `SELECT u.id, u.created_at, u.email_verified_at,
       (SELECT group_concat(ai.provider, ',') FROM auth_identities ai WHERE ai.user_id = u.id) AS logins
FROM users u
WHERE u.is_demo = 0 AND u.id IN (
  SELECT ai.user_id FROM auth_identities ai
  WHERE lower(ai.email) = lower(?1) OR (ai.provider = 'password' AND lower(ai.provider_uid) = lower(?1))
)`;

/** Ativação do vitalício: a mesma instrução do worker/founder, com o e-mail em ?1.
 *  `billing_lifetime` é obrigatório: o webhook de assinatura preserva essa origem e só apaga 'billing'. */
export const FOUNDER_ACTIVATION_SQL = `INSERT INTO entitlements (id, user_id, key, source, expires_at)
SELECT 'founder_' || lower(hex(randomblob(16))), u.id, 'ai:assistant', 'billing_lifetime', NULL
FROM users u
WHERE u.is_demo = 0 AND u.id IN (
  SELECT ai.user_id FROM auth_identities ai
  WHERE lower(ai.email) = lower(?1) OR (ai.provider = 'password' AND lower(ai.provider_uid) = lower(?1))
)
ON CONFLICT(user_id, key) DO UPDATE SET id = excluded.id, source = 'billing_lifetime', expires_at = NULL
RETURNING user_id`;

/** O SQL que o alerta do Pix traz pronto. O id vem do banco, nunca do que foi digitado. */
export function activationSqlForUser(userId: string): string | null {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(userId)) return null;
  return `INSERT INTO entitlements (id, user_id, key, source, expires_at)
VALUES ('founder_' || lower(hex(randomblob(16))), '${userId}', 'ai:assistant', 'billing_lifetime', NULL)
ON CONFLICT(user_id, key) DO UPDATE SET id = excluded.id, source = 'billing_lifetime', expires_at = NULL
RETURNING user_id;`;
}

export async function findAccountByEmail(db: D1Database, email: string): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT u.id FROM users u
     WHERE u.is_demo = 0 AND u.id IN (SELECT ai.user_id FROM auth_identities ai WHERE ${IDENTITY_EMAIL_MATCH})
     LIMIT 1`,
    )
    .bind(email.trim().toLowerCase())
    .first<{ id: string }>();
  return row?.id ?? null;
}

/** Todos os e-mails de uma conta, em minúsculas e sem repetição. */
export async function accountEmails(db: D1Database, userId: string): Promise<string[]> {
  const rows = await db
    .prepare(
      `SELECT lower(email) AS email FROM auth_identities WHERE user_id = ?1 AND email IS NOT NULL AND email <> ''
     UNION SELECT lower(provider_uid) FROM auth_identities WHERE user_id = ?1 AND provider = 'password'`,
    )
    .bind(userId)
    .all<{ email: string }>();
  return [...new Set((rows.results ?? []).map((r) => r.email).filter((e) => e.includes("@")))];
}

export async function founderSold(db: D1Database): Promise<number> {
  const row = await db
    .prepare("SELECT COUNT(*) AS n FROM entitlements WHERE id GLOB 'founder_*'")
    .first<{ n: number }>();
  return row?.n ?? 0;
}
