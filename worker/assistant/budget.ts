import type { Env } from "../env";
import { coordinator } from "./bindings";
import { hasPlan } from "../lib/entitlements";

export class AssistantBudgetExhausted extends Error {
  constructor(readonly resource: string) {
    super("assistant_budget_exhausted");
  }
}
/** Pessimistic reservation. D1 serializes the conditional insert and trigger-free batch. */
export async function reserveBudget(
  env: Env,
  id: string,
  resource: "neurons" | "search" | "steps",
  amount: number,
  userId?: string,
) {
  if (env.ASSISTANT_AI_REMOTE === "1") {
    if (!env.ASSISTANT_REMOTE_BUDGET) throw new AssistantBudgetExhausted("shared_budget_unavailable");
    const response = await env.ASSISTANT_REMOTE_BUDGET.fetch("https://budget.internal/reserve", {
      method: "POST",
      body: JSON.stringify({ id, resource, amount }),
    });
    if (!response.ok) throw new AssistantBudgetExhausted(resource);
    return;
  }
  if (env.ASSISTANT_ACCOUNT_BUDGET) {
    const namespace = env.ASSISTANT_ACCOUNT_BUDGET;
    const response = await (
      await coordinator(namespace, "account-budget")
    ).fetch("https://coordinator.internal/budget", {
      method: "POST",
      body: JSON.stringify({ id, resource, amount, userId }),
    });
    if (!response.ok) throw new AssistantBudgetExhausted(resource);
    return;
  }
  return reserveDatabaseBudget(env, id, resource, amount, userId);
}
export async function settleBudget(
  env: Env,
  id: string,
  resource: "neurons" | "search" | "steps",
  amount: number,
  userId?: string,
) {
  if (env.ASSISTANT_AI_REMOTE === "1") {
    if (!env.ASSISTANT_REMOTE_BUDGET) throw new AssistantBudgetExhausted("shared_budget_unavailable");
    const response = await env.ASSISTANT_REMOTE_BUDGET.fetch("https://budget.internal/settle", {
      method: "POST",
      body: JSON.stringify({ id, resource, amount }),
    });
    if (!response.ok) throw new AssistantBudgetExhausted(resource);
    return;
  }
  if (env.ASSISTANT_ACCOUNT_BUDGET) {
    const response = await (
      await coordinator(env.ASSISTANT_ACCOUNT_BUDGET, "account-budget")
    ).fetch("https://coordinator.internal/budget/settle", {
      method: "POST",
      body: JSON.stringify({ id, resource, amount, userId }),
    });
    if (!response.ok) throw new AssistantBudgetExhausted(resource);
    return;
  }
  return settleDatabaseBudget(env, id, resource, amount, userId);
}
export async function reserveDatabaseBudget(
  env: Env,
  id: string,
  resource: "neurons" | "search" | "steps",
  amount: number,
  userId?: string,
) {
  const day = new Date().toISOString().slice(0, 10);
  const period = resource === "neurons" ? day : day.slice(0, 7);
  // Zero until an operator allocates a budget. Neurons are billed past the free tier on Workers
  // Paid, so the configured value is a circuit breaker, not the free quota.
  const limits = {
    neurons: Number(env.ASSISTANT_DAILY_NEURONS ?? 0),
    search: Number(env.ASSISTANT_MONTHLY_SEARCHES ?? 0),
    steps: Number(env.ASSISTANT_MONTHLY_STEPS ?? 0),
  };
  const ceiling = { neurons: 50_000_000, search: 1000, steps: 5_000_000 }[resource];
  const limit = Math.max(0, Math.min(ceiling, limits[resource]));
  const userResource = userId && resource === "neurons" ? `user_neurons:${userId}` : null;
  // Free has a lower daily cap (#68); subscribers keep the usual one.
  const perUser = Number(env.ASSISTANT_USER_DAILY_NEURONS ?? limit);
  const free =
    userResource && !(await hasPlan(env.DB, userId!))
      ? Number(env.ASSISTANT_FREE_USER_DAILY_NEURONS ?? 20_000)
      : perUser;
  const userLimit = Math.max(0, Math.min(limit, perUser, free));
  if (!Number.isSafeInteger(amount) || amount <= 0 || !Number.isFinite(limit))
    throw new AssistantBudgetExhausted(resource);
  const existing = await env.DB.prepare("SELECT * FROM assistant_budget_reservations WHERE id=?1")
    .bind(id)
    .first<{ period: string; resource: string; amount: number }>();
  if (existing) {
    if (existing.period !== period || existing.resource !== resource || existing.amount !== amount)
      throw new AssistantBudgetExhausted(resource);
    // A retry might repeat a charged provider request; never reuse its reservation.
    throw new AssistantBudgetExhausted("uncertain_call");
  }
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO assistant_budget(period,resource,reserved) VALUES (?1,?2,0)").bind(
      period,
      resource,
    ),
    ...(userResource
      ? [
          env.DB.prepare("INSERT OR IGNORE INTO assistant_budget(period,resource,reserved) VALUES (?1,?2,0)").bind(
            period,
            userResource,
          ),
        ]
      : []),
    env.DB.prepare(
      "INSERT INTO assistant_budget_reservations(id,period,resource,amount,created_at) SELECT ?1,?2,?3,?4,?5 WHERE (SELECT reserved FROM assistant_budget WHERE period=?2 AND resource=?3)+?4<=?6 AND (?7 IS NULL OR (SELECT reserved FROM assistant_budget WHERE period=?2 AND resource=?7)+?4<=?8)",
    ).bind(id, period, resource, amount, new Date().toISOString(), limit, userResource, userLimit),
    env.DB.prepare(
      "UPDATE assistant_budget SET reserved=reserved+?3 WHERE period=?1 AND resource=?2 AND EXISTS(SELECT 1 FROM assistant_budget_reservations WHERE id=?4)",
    ).bind(period, resource, amount, id),
    ...(userResource
      ? [
          env.DB.prepare(
            "UPDATE assistant_budget SET reserved=reserved+?3 WHERE period=?1 AND resource=?2 AND EXISTS(SELECT 1 FROM assistant_budget_reservations WHERE id=?4)",
          ).bind(period, userResource, amount, id),
        ]
      : []),
  ]);
  if (!(await env.DB.prepare("SELECT id FROM assistant_budget_reservations WHERE id=?1").bind(id).first())) {
    if (
      userResource &&
      Number(
        await env.DB.prepare("SELECT reserved FROM assistant_budget WHERE period=?1 AND resource=?2")
          .bind(period, userResource)
          .first("reserved"),
      ) +
        amount >
        userLimit
    )
      throw new AssistantBudgetExhausted("user_neurons");
    throw new AssistantBudgetExhausted(resource);
  }
}
/** Replaces an estimated reservation only after the provider returned final usage. */
export async function settleDatabaseBudget(
  env: Env,
  id: string,
  resource: "neurons" | "search" | "steps",
  amount: number,
  userId?: string,
) {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new AssistantBudgetExhausted(resource);
  const row = await env.DB.prepare("SELECT period,resource,amount FROM assistant_budget_reservations WHERE id=?1")
    .bind(id)
    .first<{ period: string; resource: string; amount: number }>();
  if (!row || row.resource !== resource) throw new AssistantBudgetExhausted(resource);
  if (amount === row.amount) return;
  const delta = row.amount - amount;
  // Conditional swap first: two simultaneous settlements read the same value, and only the one that actually
  // swapped the reservation deducts the budget. If it fails between the two steps, the budget ends up higher
  // (conservative), never lower.
  const swapped = await env.DB.prepare(
    "UPDATE assistant_budget_reservations SET amount=?1 WHERE id=?2 AND resource=?3 AND amount=?4",
  )
    .bind(amount, id, resource, row.amount)
    .run();
  if (swapped.meta.changes !== 1) return;
  await env.DB.batch([
    env.DB.prepare("UPDATE assistant_budget SET reserved=reserved-?1 WHERE period=?2 AND resource=?3").bind(
      delta,
      row.period,
      resource,
    ),
    ...(userId && resource === "neurons"
      ? [
          env.DB.prepare("UPDATE assistant_budget SET reserved=reserved-?1 WHERE period=?2 AND resource=?3").bind(
            delta,
            row.period,
            `user_neurons:${userId}`,
          ),
        ]
      : []),
  ]);
}
