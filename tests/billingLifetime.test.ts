import { afterEach, expect, it, vi } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
import { applyStripeEvent } from "../worker/lib/billing";

let h: Harness;
afterEach(async () => {
  vi.unstubAllGlobals();
  await h?.dispose();
});
const config = { STRIPE_SECRET_KEY: "sk_test" };
const plan = (userId: string) =>
  h.db
    .prepare("SELECT source, expires_at FROM entitlements WHERE user_id=?1 AND key='ai:assistant'")
    .bind(userId)
    .first<{ source: string; expires_at: string | null }>();
const paid = (userId: string, status = "paid") => ({
  id: `evt_${crypto.randomUUID()}`,
  type: "checkout.session.completed",
  data: {
    object: {
      customer: "cus_test",
      payment_status: status,
      client_reference_id: userId,
      metadata: { eutimea_user_id: userId, eutimea_lifetime: "1" },
    },
  },
});

it("never offers nor opens the old three-annual lifetime, whatever the founder flag", async () => {
  h = await makeHarness(config);
  const user = await h.createUser();
  const stripe = vi.fn(async () => Response.json({ id: "cus_test" }));
  vi.stubGlobal("fetch", stripe);
  for (const flag of [undefined, "", "0", "preview", "1"]) {
    const status = await h.requestWithEnv({ FOUNDER_BATCH_ACTIVE: flag }, user.token, "GET", "/api/billing/status");
    expect(status.json, String(flag)).toMatchObject({ lifetime_until: null, lifetime: false, status: "free" });
    const checkout = await h.requestWithEnv(
      { FOUNDER_BATCH_ACTIVE: flag, ...config },
      user.token,
      "POST",
      "/api/billing/checkout",
      { cycle: "lifetime" },
      { origin: "http://test" },
    );
    expect(checkout.status, String(flag)).toBe(409);
    expect(checkout.json).toEqual({ error: "lifetime_ended" });
  }
  expect(stripe).not.toHaveBeenCalled();
});

it("a founder lifetime outranks a canceled Stripe subscription", async () => {
  h = await makeHarness({});
  const user = await h.createUser();
  await h.db
    .prepare(
      "INSERT INTO billing_subscriptions (user_id, stripe_customer_id, stripe_subscription_id, status, cancel_at_period_end, current_period_end) VALUES (?1, 'cus_x', 'sub_x', 'canceled', 1, '2026-01-01T00:00:00Z')",
    )
    .bind(user.id)
    .run();
  expect((await h.request(user.token, "GET", "/api/billing/status")).json).toMatchObject({
    status: "canceled",
    lifetime: false,
  });
  await h.db
    .prepare(
      "INSERT INTO entitlements (id, user_id, key, source, expires_at) VALUES (?1, ?2, 'ai:assistant', 'billing_lifetime', NULL)",
    )
    .bind(`founder_${"a".repeat(32)}`, user.id)
    .run();
  for (const dead of ["canceled", "unpaid", "incomplete_expired"]) {
    await h.db.prepare("UPDATE billing_subscriptions SET status=?2 WHERE user_id=?1").bind(user.id, dead).run();
    const status = (await h.request(user.token, "GET", "/api/billing/status")).json;
    expect(status, dead).toMatchObject({
      status: "active",
      lifetime: true,
      entitlement: "assistant",
      provider: null,
      cancel_at_period_end: false,
      current_period_end: null,
      cycle: null,
      trial_days: 0,
    });
  }
});

it("grants the plan only when the payment is paid, and a canceled subscription never takes it", async () => {
  h = await makeHarness({});
  const user = await h.createUser();
  await applyStripeEvent({ DB: h.db } as never, paid(user.id, "unpaid"));
  expect(await plan(user.id)).toBeNull();
  await applyStripeEvent({ DB: h.db } as never, paid(user.id));
  expect(await plan(user.id)).toEqual({ source: "billing_lifetime", expires_at: null });
  const subscription = (status: string) => ({
    id: `evt_${crypto.randomUUID()}`,
    type: "customer.subscription.updated",
    data: { object: { id: "sub_old", customer: "cus_test", status, metadata: { eutimea_user_id: user.id } } },
  });
  await applyStripeEvent({ DB: h.db } as never, subscription("active") as never);
  await applyStripeEvent({ DB: h.db } as never, subscription("canceled") as never);
  expect(await plan(user.id)).toEqual({ source: "billing_lifetime", expires_at: null });
  const status = (await h.request(user.token, "GET", "/api/billing/status")).json;
  expect(status).toMatchObject({ lifetime: true, lifetime_until: null });
  expect((await h.request(user.token, "POST", "/api/billing/checkout", { cycle: "lifetime" })).status).toBe(409);
});
