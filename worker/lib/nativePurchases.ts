import type { Env } from "../env";

export type NativePlatform = "ios" | "android";
type NativeStore = "app_store" | "play_store";
type NativePlan = { store: NativeStore; productId: string; expiresAt: string };

type RevenueCatCustomer = {
  subscriber?: {
    original_app_user_id?: string;
    entitlements?: Record<
      string,
      {
        product_identifier?: string;
        product_plan_identifier?: string | null;
        expires_date?: string | null;
        grace_period_expires_date?: string | null;
      }
    >;
    subscriptions?: Record<
      string,
      {
        store?: string;
        expires_date?: string | null;
        grace_period_expires_date?: string | null;
        refunded_at?: string | null;
        is_sandbox?: boolean;
      }
    >;
  };
};

export function nativePurchaseConfig(env: Env, platform: NativePlatform) {
  if (platform === "ios" && env.REVENUECAT_IOS_PURCHASES === "off") return { available: false as const };
  const apiKey = platform === "ios" ? env.REVENUECAT_IOS_PUBLIC_KEY : env.REVENUECAT_ANDROID_PUBLIC_KEY;
  const monthlyProductId =
    platform === "ios" ? env.REVENUECAT_IOS_MONTHLY_PRODUCT_ID : env.REVENUECAT_ANDROID_MONTHLY_PRODUCT_ID;
  const annualProductId =
    platform === "ios" ? env.REVENUECAT_IOS_ANNUAL_PRODUCT_ID : env.REVENUECAT_ANDROID_ANNUAL_PRODUCT_ID;
  if (!apiKey || !env.REVENUECAT_SECRET_KEY || !env.REVENUECAT_WEBHOOK_AUTH || !monthlyProductId || !annualProductId)
    return { available: false as const };
  return {
    available: true as const,
    api_key: apiKey,
    monthly_product_id: monthlyProductId,
    annual_product_id: annualProductId,
  };
}

function allowedProducts(env: Env): Map<string, NativeStore> {
  return new Map(
    [
      [env.REVENUECAT_IOS_MONTHLY_PRODUCT_ID, "app_store"],
      [env.REVENUECAT_IOS_ANNUAL_PRODUCT_ID, "app_store"],
      [env.REVENUECAT_ANDROID_MONTHLY_PRODUCT_ID, "play_store"],
      [env.REVENUECAT_ANDROID_ANNUAL_PRODUCT_ID, "play_store"],
    ].filter((entry): entry is [string, NativeStore] => !!entry[0]),
  );
}

function validFutureDate(value: string | null | undefined, now: number): string | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && ms > now ? new Date(ms).toISOString() : null;
}

/** Entitlement and product must agree with an active store subscription. Client CustomerInfo is never trusted. */
export function verifiedNativePlan(
  env: Env,
  userId: string,
  customer: RevenueCatCustomer,
  now = Date.now(),
  internalTester = false,
): NativePlan | null {
  if (customer.subscriber?.original_app_user_id !== userId) return null;
  const entitlement = customer.subscriber.entitlements?.premium;
  const storeProductId = entitlement?.product_identifier;
  if (!storeProductId) return null;
  // Google Play reports the subscription and its base plan apart ("premium" + "monthly"); the SDK and
  // the configured IDs join them as "premium:monthly". The subscription is keyed by the first part.
  const productId = entitlement.product_plan_identifier
    ? `${storeProductId}:${entitlement.product_plan_identifier}`
    : storeProductId;
  const store = allowedProducts(env).get(productId);
  const subscriptions = customer.subscriber.subscriptions;
  const subscription = subscriptions?.[storeProductId] ?? subscriptions?.[productId];
  if (!store || !subscription || subscription.store !== store || subscription.refunded_at) return null;
  // App Review and TestFlight buy in Apple's sandbox against the production server, and Apple requires
  // that purchase to unlock the app. Only the developer's testers can buy there, and it lapses on its own.
  // A Play test purchase counts in production only for the internal accounts (#84).
  if (env.APP_ENV === "production" && subscription.is_sandbox && store !== "app_store" && !internalTester) {
    console.warn("native_purchase_test_refused", store);
    return null;
  }
  const expiry =
    validFutureDate(entitlement.expires_date, now) ?? validFutureDate(entitlement.grace_period_expires_date, now);
  const subscriptionExpiry =
    validFutureDate(subscription.expires_date, now) ?? validFutureDate(subscription.grace_period_expires_date, now);
  if (!expiry || !subscriptionExpiry) return null;
  return { store, productId, expiresAt: expiry < subscriptionExpiry ? expiry : subscriptionExpiry };
}

async function revenueCatCustomer(env: Env, userId: string): Promise<RevenueCatCustomer> {
  if (!env.REVENUECAT_SECRET_KEY) throw new Error("native_purchases_unavailable");
  const response = await fetch(`https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(userId)}`, {
    headers: { authorization: `Bearer ${env.REVENUECAT_SECRET_KEY}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`revenuecat_${response.status}`);
  return response.json() as Promise<RevenueCatCustomer>;
}

/** Internal accounts come from PLAY_TEST_PURCHASERS and match any e-mail of the account's identities. */
async function isInternalTester(env: Env, userId: string): Promise<boolean> {
  const allowed = (env.PLAY_TEST_PURCHASERS ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
  if (!allowed.length) return false;
  const rows = await env.DB.prepare("SELECT email FROM auth_identities WHERE user_id=?1 AND email IS NOT NULL")
    .bind(userId)
    .all<{ email: string }>();
  return (rows.results ?? []).some((row) => allowed.includes(row.email.trim().toLowerCase()));
}

/** A read from RevenueCat is the only path that can grant or revoke native access. */
export async function syncNativePurchase(env: Env, userId: string) {
  // Locked row (migration 0122, review demo account): RevenueCat neither overwrites nor reactivates it.
  const pinned = await env.DB.prepare("SELECT 1 FROM native_subscriptions WHERE user_id=?1 AND pinned=1")
    .bind(userId)
    .first();
  if (pinned) return { active: false, expires_at: null, store: null };
  let customer: RevenueCatCustomer;
  try {
    customer = await revenueCatCustomer(env, userId);
  } catch (error) {
    await env.DB.prepare("UPDATE native_subscriptions SET last_checked_at=datetime('now') WHERE user_id=?1")
      .bind(userId)
      .run();
    throw error;
  }
  const plan = verifiedNativePlan(env, userId, customer, Date.now(), await isInternalTester(env, userId));
  if (plan) {
    await env.DB.prepare(
      `INSERT INTO native_subscriptions (user_id,status,store,product_id,expires_at)
      VALUES (?1,'active',?2,?3,?4)
      ON CONFLICT(user_id) DO UPDATE SET status='active',store=excluded.store,
        product_id=excluded.product_id,expires_at=excluded.expires_at,verified_at=datetime('now'),last_checked_at=datetime('now')
      WHERE native_subscriptions.pinned=0`,
    )
      .bind(userId, plan.store, plan.productId, plan.expiresAt)
      .run();
  } else {
    // Store, product and date stay: that is what the plan shows as "expirada" (billingStatus).
    await env.DB.prepare(
      `UPDATE native_subscriptions SET status='expired',
      verified_at=datetime('now'),last_checked_at=datetime('now') WHERE user_id=?1 AND pinned=0`,
    )
      .bind(userId)
      .run();
  }
  return { active: !!plan, expires_at: plan?.expiresAt ?? null, store: plan?.store ?? null };
}

/** Reconciles missed webhooks and renewals in bounded batches using the same verified path. */
export async function reconcileNativePurchases(env: Env): Promise<void> {
  if (!env.REVENUECAT_SECRET_KEY) return;
  const users = await env.DB.prepare(
    "SELECT user_id FROM native_subscriptions WHERE pinned=0 AND last_checked_at <= datetime('now','-6 hours') ORDER BY last_checked_at LIMIT 20",
  ).all<{ user_id: string }>();
  for (const { user_id: userId } of users.results ?? []) {
    try {
      await syncNativePurchase(env, userId);
    } catch (error) {
      console.error("native_purchase_reconcile_failed", error instanceof Error ? error.message : "unknown");
    }
  }
}
