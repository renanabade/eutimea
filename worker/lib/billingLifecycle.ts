import type { Env } from "../env";

export class BillingConflict extends Error {}

/** D1 owns the lock, not an isolate-local Map. Network calls have shorter timeouts than the lease. */
export async function acquireBillingLock(db: D1Database, userId: string): Promise<() => Promise<void>> {
  const token = crypto.randomUUID(),
    now = Date.now();
  const result = await db
    .prepare(
      `INSERT INTO billing_lifecycle (user_id, lock_token, lock_until)
    VALUES (?1, ?2, ?3) ON CONFLICT(user_id) DO UPDATE SET lock_token=?2, lock_until=?3
    WHERE billing_lifecycle.lock_until < ?4`,
    )
    .bind(userId, token, now + 120_000, now)
    .run();
  if (!result.meta.changes) throw new BillingConflict("billing_busy");
  return async () => {
    await db
      .prepare("UPDATE billing_lifecycle SET lock_token=NULL,lock_until=0 WHERE user_id=?1 AND lock_token=?2")
      .bind(userId, token)
      .run();
  };
}

/** Deleting this app's Stripe customer cancels ALL its subscriptions and prevents new purchases,
 * including open/legacy checkouts. Keep the local account when Stripe cannot confirm deletion. */
export async function closeBillingAccount(env: Env, userId: string): Promise<void> {
  await env.DB.prepare("UPDATE billing_lifecycle SET deleting=1 WHERE user_id=?1").bind(userId).run();
  const billing = await env.DB.prepare("SELECT stripe_customer_id FROM billing_subscriptions WHERE user_id=?1")
    .bind(userId)
    .first<{ stripe_customer_id: string }>();
  if (!billing) return;
  if (!env.STRIPE_SECRET_KEY) throw new Error("stripe_not_configured");
  const response = await fetch(
    `https://api.stripe.com/v1/customers/${encodeURIComponent(billing.stripe_customer_id)}`,
    {
      method: "DELETE",
      headers: { authorization: `Bearer ${env.STRIPE_SECRET_KEY}` },
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (response.status === 404) return;
  if (!response.ok || !(await response.json<{ deleted?: boolean }>()).deleted)
    throw new Error("billing_cancellation_failed");
}
