// worker/founder/accounts.ts: find the account by email and activate the buyer's lifetime plan.
//
// The account email lives in auth_identities.email (password, Google and Apple). Password accounts from before
// migration 0035 have the email in provider_uid; the condition covers both forms.

/** Condition on auth_identities (alias `ai`) that matches the email ?1, already lowercased. */
export const IDENTITY_EMAIL_MATCH =
  "(lower(ai.email) = ?1 OR (ai.provider = 'password' AND lower(ai.provider_uid) = ?1))";

/** Check before activation (worker/founder, step 1): activate only if exactly 1 account comes back. */
export const FOUNDER_ACCOUNTS_SQL = `SELECT u.id, u.created_at, u.email_verified_at,
       (SELECT group_concat(ai.provider, ',') FROM auth_identities ai WHERE ai.user_id = u.id) AS logins
FROM users u
WHERE u.is_demo = 0 AND u.id IN (
  SELECT ai.user_id FROM auth_identities ai
  WHERE lower(ai.email) = lower(?1) OR (ai.provider = 'password' AND lower(ai.provider_uid) = lower(?1))
)`;

/**
 * Lifetime activation: the same statement as worker/founder, with the email in ?1. `billing_lifetime` is required:
 * the subscription webhook preserves this origin and only deletes 'billing'.
 */
export const FOUNDER_ACTIVATION_SQL = `INSERT INTO entitlements (id, user_id, key, source, expires_at)
SELECT 'founder_' || lower(hex(randomblob(16))), u.id, 'ai:assistant', 'billing_lifetime', NULL
FROM users u
WHERE u.is_demo = 0 AND u.id IN (
  SELECT ai.user_id FROM auth_identities ai
  WHERE lower(ai.email) = lower(?1) OR (ai.provider = 'password' AND lower(ai.provider_uid) = lower(?1))
)
ON CONFLICT(user_id, key) DO UPDATE SET id = excluded.id, source = 'billing_lifetime', expires_at = NULL
RETURNING user_id`;

/** The SQL the Pix alert brings ready to use. The id comes from the database, never from what was typed. */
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

/** All of an account's emails, lowercased and without repetition. */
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
