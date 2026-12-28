import { afterEach, expect, it, vi } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness;
afterEach(async () => {
  vi.unstubAllGlobals();
  await h?.dispose();
});
const config = {
  APP_URL: "https://eutimea.test",
  STRIPE_SECRET_KEY: "sk_test",
  STRIPE_ASSISTANT_MONTHLY_PRICE_ID: "price_month",
  STRIPE_ASSISTANT_ANNUAL_PRICE_ID: "price_year",
};

it("keeps Settings checkout returns fixed and reuses an uncertain attempt without a second purchase", async () => {
  h = await makeHarness(config);
  const user = await h.createUser();
  await h.db.prepare("UPDATE users SET region='BR' WHERE id=?1").bind(user.id).run();
  const attempts: Array<{ key: string | null; body: string }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.pathname === "/v1/customers") return Response.json({ id: "cus_settings" });
      if (url.pathname === "/v1/subscriptions") return Response.json({ data: [], has_more: false });
      if (url.pathname === "/v1/checkout/sessions" && init?.method === "POST") {
        attempts.push({ key: new Headers(init.headers).get("idempotency-key"), body: String(init.body) });
        if (attempts.length === 1) throw new Error("response_lost");
        return Response.json({ id: "cs_settings", status: "open", url: "https://checkout.stripe.test/settings" });
      }
      throw new Error(`unexpected ${url}`);
    }),
  );
  const body = { cycle: "monthly", return_to: "settings" };
  expect((await h.request(user.token, "POST", "/api/billing/checkout", body)).status).toBe(503);
  expect((await h.request(user.token, "POST", "/api/billing/checkout", body)).json).toEqual({
    url: "https://checkout.stripe.test/settings",
  });
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toEqual(attempts[1]);
  const payload = new URLSearchParams(attempts[0]!.body);
  expect(payload.get("success_url")).toBe("https://eutimea.test/settings?checkout=success#settings-plan");
  expect(payload.get("cancel_url")).toBe("https://eutimea.test/settings?checkout=cancel#settings-plan");
  expect(
    (
      await h.request(user.token, "POST", "/api/billing/checkout", {
        ...body,
        return_to: "settings?redirect=https://evil.test",
      })
    ).status,
  ).toBe(400);
});

it("reports the configured subscription cycle without turning an individual feature into a paid plan", async () => {
  h = await makeHarness(config);
  const user = await h.createUser();
  await h.db
    .prepare(
      "INSERT INTO billing_subscriptions (user_id,stripe_customer_id,stripe_subscription_id,stripe_price_id,status,cancel_at_period_end,current_period_end) VALUES (?1,'cus_settings','sub_settings','price_year','active',1,'2027-01-01T00:00:00.000Z')",
    )
    .bind(user.id)
    .run();
  expect((await h.request(user.token, "GET", "/api/billing/status")).json).toMatchObject({
    status: "active",
    cycle: "annual",
    cancel_at_period_end: true,
    provider: "stripe",
  });
  await h.db
    .prepare("UPDATE billing_subscriptions SET stripe_price_id='legacy_unknown' WHERE user_id=?1")
    .bind(user.id)
    .run();
  expect((await h.request(user.token, "GET", "/api/billing/status")).json.cycle).toBeNull();
  const individual = await h.createUser();
  await h.db
    .prepare(
      "INSERT INTO entitlements (id,user_id,key,source) VALUES ('statistics-only',?1,'feature:statistics','admin')",
    )
    .bind(individual.id)
    .run();
  expect((await h.request(individual.token, "GET", "/api/billing/status")).json).toMatchObject({
    status: "free",
    entitlement: null,
    cycle: null,
    features: { statistics: true, finance: false },
  });
});

it("retains overdue, paused and ended Stripe states rather than mislabeling them as free", async () => {
  h = await makeHarness(config);
  const user = await h.createUser();
  await h.db
    .prepare(
      "INSERT INTO billing_subscriptions (user_id,stripe_customer_id,stripe_subscription_id,status) VALUES (?1,'cus_settings','sub_settings','past_due')",
    )
    .bind(user.id)
    .run();
  for (const status of ["past_due", "unpaid", "paused", "incomplete", "incomplete_expired", "canceled"]) {
    await h.db.prepare("UPDATE billing_subscriptions SET status=?2 WHERE user_id=?1").bind(user.id, status).run();
    expect((await h.request(user.token, "GET", "/api/billing/status")).json).toMatchObject({
      status,
      entitlement: null,
      provider: "stripe",
      cycle: null,
    });
  }
});
