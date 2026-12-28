import { afterEach, expect, it, vi } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
import { applyStripeEvent } from "../worker/lib/billing";

let h: Harness;
afterEach(async () => {
  vi.unstubAllGlobals();
  await h?.dispose();
});
const config = {
  STRIPE_SECRET_KEY: "sk_test",
  STRIPE_ASSISTANT_MONTHLY_PRICE_ID: "price_month",
  STRIPE_ASSISTANT_ANNUAL_PRICE_ID: "price_year",
};
async function subscriber() {
  h = await makeHarness(config);
  const user = await h.createUser();
  await h.db.prepare("UPDATE users SET region='BR' WHERE id=?1").bind(user.id).run();
  await h.db
    .prepare(
      "INSERT INTO billing_subscriptions (user_id,stripe_customer_id,stripe_subscription_id,status) VALUES (?1,'cus_test','sub_test','active')",
    )
    .bind(user.id)
    .run();
  return user;
}

it("cancels the Stripe customer before deleting the account and blocks deletion on failure", async () => {
  const user = await subscriber();
  const stripe = vi.fn(async () => new Response("", { status: 503 }));
  vi.stubGlobal("fetch", stripe);
  expect((await h.request(user.token, "DELETE", "/api/auth/me", {})).status).toBe(503);
  expect(await h.db.prepare("SELECT id FROM users WHERE id=?1").bind(user.id).first()).not.toBeNull();
  stripe.mockImplementation(async (_input?: unknown, init?: RequestInit) => {
    expect(init?.method).toBe("DELETE");
    return Response.json({ id: "cus_test", deleted: true });
  });
  expect((await h.request(user.token, "DELETE", "/api/auth/me", {})).status).toBe(200);
  expect(await h.db.prepare("SELECT id FROM users WHERE id=?1").bind(user.id).first()).toBeNull();
});

it("refuses another checkout for an existing subscription", async () => {
  const user = await subscriber();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ url: "https://checkout.stripe.test/duplicate" })),
  );
  expect((await h.request(user.token, "POST", "/api/billing/checkout", { cycle: "monthly" })).status).toBe(409);
});

it("reuses an open checkout and expires it before switching plans", async () => {
  h = await makeHarness(config);
  const user = await h.createUser();
  await h.db.prepare("UPDATE users SET region='BR' WHERE id=?1").bind(user.id).run();
  const calls: string[] = [];
  const keys: string[] = [];
  let session = { id: "cs_month", status: "open", url: "https://checkout.stripe.test/month" };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
      if (url.pathname === "/v1/customers") return Response.json({ id: "cus_test" });
      if (url.pathname === "/v1/subscriptions") return Response.json({ data: [], has_more: false });
      if (url.pathname.endsWith("/expire")) {
        session = { ...session, status: "expired" };
        return Response.json(session);
      }
      if (url.pathname === "/v1/checkout/sessions" && init?.method === "POST") {
        const expiry = Number(new URLSearchParams(String(init.body)).get("expires_at"));
        // Stripe evaluates its 30-minute minimum after the request reaches it.
        expect(expiry - Math.floor(Date.now() / 1000) - 10).toBeGreaterThanOrEqual(1800);
        keys.push(new Headers(init.headers).get("idempotency-key") ?? "");
        if (new URLSearchParams(String(init.body)).get("line_items[0][price]") === "price_year")
          session = { id: "cs_year", status: "open", url: "https://checkout.stripe.test/year" };
      }
      return Response.json(session);
    }),
  );
  const first = await h.request(user.token, "POST", "/api/billing/checkout", { cycle: "monthly" });
  expect(first.status).toBe(200);
  expect((await h.request(user.token, "POST", "/api/billing/checkout", { cycle: "monthly" })).json).toEqual(first.json);
  expect(keys).toHaveLength(1);
  expect(keys[0]).not.toBe("");
  expect((await h.request(user.token, "POST", "/api/billing/checkout", { cycle: "annual" })).status).toBe(200);
  expect(calls.indexOf("POST /v1/checkout/sessions/cs_month/expire")).toBeLessThan(
    calls.lastIndexOf("POST /v1/checkout/sessions"),
  );
  expect(keys).toHaveLength(2);
  expect(keys[0]).not.toBe(keys[1]);
});

it("acknowledges late subscription webhooks for deleted accounts without resurrecting them", async () => {
  h = await makeHarness();
  expect(
    await applyStripeEvent({ DB: h.db } as never, {
      id: "evt_deleted",
      type: "customer.subscription.deleted",
      data: {
        object: {
          id: "sub_old",
          customer: "cus_old",
          status: "canceled",
          metadata: { eutimea_user_id: "deleted-user" },
        },
      },
    }),
  ).toBe(true);
  expect(
    await h.db.prepare("SELECT user_id FROM billing_subscriptions WHERE stripe_customer_id='cus_old'").first(),
  ).toBeNull();
});
