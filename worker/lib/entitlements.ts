// worker/lib/entitlements.ts: the SINGLE SOURCE of "can this account?" (2026-09-03).
//
// The problem this module solves: the Assistant was the first paid thing in eutimea, so the access check of the
// whole product had literally become `hasEntitlement(db, userId, "ai:assistant")`. While there was only one paid
// feature, it made no difference. Once the SAME plan grants the Assistant, Finance and Premium themes, asking "does
// this account have ai:assistant?" to decide whether it opens Finance couples two things that only happen to go
// together, and that is the kind of coupling nobody undoes later.
//
// The separation is: there is ONE PLAN, and the plan GRANTS features. Nobody outside this file asks for the key.
//
// ABOUT THE KEY NAME. `ai:assistant` is the HISTORICAL name of the row Stripe has been writing since the Assistant
// launched, and it stays. Renaming it would mean a backfill migration plus double writes in the card webhook AND in
// the Pix path: three risk points inside billing, in exchange for looks. The row is the PLAN; its name is a
// documented scar. The `entitlements` table (0001) was already designed for this: the `key` column is free-form and
// the schema comment itself anticipated 'plan:paid' and 'theme:aurora'.
//
// HOW TO SELL A STANDALONE FEATURE in the future, without touching billing: write a `feature:<name>` row for the
// account. `hasFeature` already accepts it: plan OR explicit entitlement.

import type { Env } from "../env";

/** The row that represents THE PLAN. Historical name (see the header), it is not "the Assistant". */
export const PLAN_KEY = "ai:assistant";

/** What Premium grants today. Growing this is additive: no database row changes. */
export const PREMIUM_FEATURES = ["assistant", "finance", "themes", "statistics"] as const;
export type PremiumFeature = (typeof PREMIUM_FEATURES)[number];

/** Explicit per-feature entitlement: the path for standalone sales or courtesy, bypassing the plan. */
export const featureKey = (feature: PremiumFeature): string => `feature:${feature}`;

/**
 * Is there a current entitlement? Null `expires_at` = permanent; in the past = expired (Pix buys days, a card has
 * no date while the subscription is active).
 */
async function temDireito(db: D1Database, userId: string, key: string): Promise<boolean> {
  const row = await db
    .prepare(
      "SELECT 1 FROM entitlements WHERE user_id = ?1 AND key = ?2 AND (expires_at IS NULL OR expires_at > datetime('now'))",
    )
    .bind(userId, key)
    .first();
  return !!row;
}

/**
 * The same test as `hasPlan`, as a SQL expression over a `users` row (given alias): current entitlement or active
 * native subscription. For queries that already read the user and cannot afford another database round trip (/me).
 * The plan key is still known only here.
 */
export function planSql(alias: string): string {
  return `(EXISTS (SELECT 1 FROM entitlements e WHERE e.user_id = ${alias}.id AND e.key = '${PLAN_KEY}'
             AND (e.expires_at IS NULL OR e.expires_at > datetime('now')))
    OR EXISTS (SELECT 1 FROM native_subscriptions n WHERE n.user_id = ${alias}.id AND n.status = 'active'
             AND datetime(n.expires_at) > datetime('now')))`;
}

/** The account has the paid PLAN in force. */
export function hasPlan(db: D1Database, userId: string): Promise<boolean> {
  return (async () => {
    if (await temDireito(db, userId, PLAN_KEY)) return true;
    const native = await db
      .prepare(
        "SELECT 1 FROM native_subscriptions WHERE user_id=?1 AND status='active' AND datetime(expires_at) > datetime('now')",
      )
      .bind(userId)
      .first();
    return !!native;
  })();
}

/**
 * The account can use THIS feature: through the plan, or through an explicit entitlement just for it.
 *
 *  It is the only question routes ask. None of them knows `ai:assistant`.
 */
export async function hasFeature(db: D1Database, userId: string, feature: PremiumFeature): Promise<boolean> {
  if (await hasPlan(db, userId)) return true;
  return temDireito(db, userId, featureKey(feature));
}

export type FeatureMap = Record<PremiumFeature, boolean>;

/**
 * The whole map in a single query: what the client receives to DRAW with (never to decide). Authorization happens
 * on the server, in each route; hiding a button protects nothing.
 */
export async function featureMap(db: D1Database, userId: string): Promise<FeatureMap> {
  const [rows, native] = await Promise.all([
    db
      .prepare(
        "SELECT key FROM entitlements WHERE user_id = ?1 AND (expires_at IS NULL OR expires_at > datetime('now'))",
      )
      .bind(userId)
      .all<{ key: string }>(),
    db
      .prepare(
        "SELECT 1 FROM native_subscriptions WHERE user_id=?1 AND status='active' AND datetime(expires_at) > datetime('now')",
      )
      .bind(userId)
      .first(),
  ]);

  const chaves = new Set((rows.results ?? []).map((r) => r.key));
  const plano = chaves.has(PLAN_KEY) || !!native;
  return Object.fromEntries(PREMIUM_FEATURES.map((f) => [f, plano || chaves.has(featureKey(f))])) as FeatureMap;
}

/**
 * Route guard: returns the refusal response when the account cannot, or null when it can.
 *
 *  402 and not 403: "it exists, and it is paid" differs from "you do not have permission". The client tells the two
 *  apart to show the feature presentation instead of a wall.
 */
export async function requireFeature(
  env: Env,
  userId: string,
  feature: PremiumFeature,
): Promise<{ error: string; feature: PremiumFeature } | null> {
  return (await hasFeature(env.DB, userId, feature)) ? null : { error: "premium_required", feature };
}
