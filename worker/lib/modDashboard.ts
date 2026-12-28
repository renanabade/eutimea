import type { Env } from "../env";

type Price = {
  unit_amount: number | null;
  currency?: string;
  recurring?: { interval?: string; interval_count?: number } | null;
};

type PriceInfo = { mrr: number; currency: string; cycle: "monthly" | "annual" | "other" };

async function fetchPrice(env: Env, priceId: string): Promise<PriceInfo | null> {
  if (!env.STRIPE_SECRET_KEY) return null;
  const response = await fetch(`https://api.stripe.com/v1/prices/${encodeURIComponent(priceId)}`, {
    headers: { authorization: `Bearer ${env.STRIPE_SECRET_KEY}` },
  });
  if (!response.ok) return null;
  const price = (await response.json()) as Price;
  if (typeof price.unit_amount !== "number" || !price.recurring?.interval) return null;
  const count = Math.max(1, price.recurring.interval_count ?? 1);
  const months = price.recurring.interval === "year" ? count * 12 : price.recurring.interval === "month" ? count : 0;
  if (!months) return null;
  return {
    mrr: price.unit_amount / 100 / months,
    currency: (price.currency ?? "brl").toUpperCase(),
    cycle: months === 1 ? "monthly" : months === 12 ? "annual" : "other",
  };
}

function numberOf(value: number | null | undefined): number {
  return Number(value ?? 0);
}

export async function getModDashboard(env: Env) {
  const [overview, plans, regions, locales, statuses, subscribers] = await Promise.all([
    env.DB.prepare(
      `SELECT COUNT(*) AS total_users,
              SUM(CASE WHEN created_at >= datetime('now', '-30 days') THEN 1 ELSE 0 END) AS new_users_30d,
              SUM(CASE WHEN EXISTS (SELECT 1 FROM sources s WHERE s.user_id = u.id)
                         OR EXISTS (SELECT 1 FROM agenda_events a WHERE a.user_id = u.id)
                         OR EXISTS (SELECT 1 FROM note_pages n WHERE n.user_id = u.id AND n.kind = 'page')
                         OR EXISTS (SELECT 1 FROM completion_log c WHERE c.user_id = u.id)
                       THEN 1 ELSE 0 END) AS activated_users
       FROM users u
       WHERE u.is_demo = 0`,
    ).first<{ total_users: number; new_users_30d: number; activated_users: number }>(),
    env.DB.prepare(
      `SELECT b.stripe_price_id AS price_id, b.status, COUNT(*) AS subscribers
       FROM billing_subscriptions b
       JOIN users u ON u.id = b.user_id
       WHERE u.is_demo = 0 AND b.status IN ('active', 'trialing')
       GROUP BY b.stripe_price_id, b.status
       ORDER BY subscribers DESC, price_id`,
    ).all<{ price_id: string | null; status: string; subscribers: number }>(),
    env.DB.prepare(
      `SELECT COALESCE(NULLIF(TRIM(region), ''), 'unknown') AS region, COUNT(*) AS users
       FROM users WHERE is_demo = 0 GROUP BY COALESCE(NULLIF(TRIM(region), ''), 'unknown')
       ORDER BY users DESC, region`,
    ).all<{ region: string; users: number }>(),
    env.DB.prepare(
      `SELECT locale, COUNT(*) AS users
       FROM users WHERE is_demo = 0 GROUP BY locale ORDER BY users DESC, locale`,
    ).all<{ locale: string; users: number }>(),
    env.DB.prepare(
      `SELECT b.status, COUNT(*) AS subscribers
       FROM billing_subscriptions b JOIN users u ON u.id = b.user_id
       WHERE u.is_demo = 0 GROUP BY b.status ORDER BY subscribers DESC, b.status`,
    ).all<{ status: string; subscribers: number }>(),
    env.DB.prepare(
      `SELECT b.user_id, u.display_name, u.region, b.status, b.stripe_price_id AS price_id,
              b.current_period_end, b.cancel_at_period_end, u.created_at,
              COALESCE(i.email, i.provider_uid) AS email
       FROM billing_subscriptions b
       JOIN users u ON u.id = b.user_id
       LEFT JOIN auth_identities i ON i.user_id = u.id AND i.provider = 'password'
       WHERE u.is_demo = 0 AND b.status IN ('active', 'trialing')
       ORDER BY b.current_period_end IS NULL, b.current_period_end, u.created_at DESC`,
    ).all<{
      user_id: string;
      display_name: string | null;
      region: string | null;
      status: string;
      price_id: string | null;
      current_period_end: string | null;
      cancel_at_period_end: number;
      created_at: string;
      email: string | null;
    }>(),
  ]);

  const priceIds = [...new Set((plans.results ?? []).map((plan) => plan.price_id).filter((id): id is string => !!id))];
  const priceEntries = await Promise.all(priceIds.map(async (id) => [id, await fetchPrice(env, id)] as const));
  const priceMap = new Map(priceEntries);
  const pricedPlans = (plans.results ?? []).map((plan) => ({
    price_id: plan.price_id,
    status: plan.status,
    subscribers: numberOf(plan.subscribers),
    price: plan.price_id ? (priceMap.get(plan.price_id) ?? null) : null,
  }));
  const pricedSubscriptions = pricedPlans.filter((plan) => plan.price && plan.price_id);
  const mrr =
    pricedSubscriptions.length === pricedPlans.length && pricedPlans.length > 0
      ? pricedPlans.reduce((sum, plan) => sum + (plan.price?.mrr ?? 0) * plan.subscribers, 0)
      : null;

  const totalUsers = numberOf(overview?.total_users);
  const activatedUsers = numberOf(overview?.activated_users);
  return {
    generated_at: new Date().toISOString(),
    overview: {
      total_users: totalUsers,
      new_users_30d: numberOf(overview?.new_users_30d),
      activated_users: activatedUsers,
      activation_rate: totalUsers ? activatedUsers / totalUsers : 0,
      active_subscribers: pricedPlans.reduce((sum, plan) => sum + plan.subscribers, 0),
      mrr,
      mrr_currency: pricedSubscriptions[0]?.price?.currency ?? null,
      mrr_available: mrr !== null,
      churn: null,
      cac: null,
      ltv_cac: null,
    },
    plans: pricedPlans,
    regions: (regions.results ?? []).map((row) => ({ ...row, users: numberOf(row.users) })),
    locales: (locales.results ?? []).map((row) => ({ ...row, users: numberOf(row.users) })),
    statuses: (statuses.results ?? []).map((row) => ({ ...row, subscribers: numberOf(row.subscribers) })),
    subscribers: subscribers.results ?? [],
    unavailable: {
      churn: "Sem histórico de cancelamentos no banco ainda.",
      cac: "Sem dados de aquisição no produto.",
      ltv_cac: "Sem dados de aquisição e histórico de receita.",
    },
  };
}
