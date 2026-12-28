import { afterEach, describe, expect, it, vi } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
import { COUNTRY_PRICES, inferPriceCountry, normalizeCountry, priceForCountry, tablePrice } from "../shared/pricing";

let h: Harness;
afterEach(async () => {
  vi.unstubAllGlobals();
  await h?.dispose();
});

function stripeSignature(body: string, secret: string, timestamp = Math.floor(Date.now() / 1000)): Promise<string> {
  return crypto.subtle
    .importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
    .then((key) => crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${body}`)))
    .then(
      (sig) =>
        `t=${timestamp},v1=${Array.from(new Uint8Array(sig))
          .map((n) => n.toString(16).padStart(2, "0"))
          .join("")}`,
    );
}

const urlOf = (input: string | URL | Request) =>
  typeof input === "string" ? input : input instanceof URL ? input.href : input.url;

function stubCheckout(bodies: URLSearchParams[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = urlOf(input);
      if (url.includes("/subscriptions?")) return Response.json({ data: [], has_more: false });
      if (url.endsWith("/customers")) return Response.json({ id: "cus_country" });
      if (url.endsWith("/checkout/sessions")) {
        bodies.push(new URLSearchParams(String(init?.body ?? "")));
        return Response.json({ id: "cs_country", status: "open", url: "https://checkout.stripe.test/country" });
      }
      throw new Error(`unexpected request: ${url}`);
    }),
  );
}

describe("price table by country", () => {
  it("each row has tier, currency, amounts and the two Price IDs", () => {
    const ids = new Set<string>();
    for (const [country, row] of Object.entries(COUNTRY_PRICES)) {
      expect(normalizeCountry(country)).toBe(country);
      expect(row.tier).toMatch(/^T[1-5]$/);
      expect(row.currency).toMatch(/^[A-Z]{3}$/);
      expect(row.monthly).toBeGreaterThan(0);
      expect(row.annual).toBeGreaterThan(row.monthly);
      expect(row.monthly_price_id).toMatch(/^price_/);
      expect(row.annual_price_id).toMatch(/^price_/);
      expect(tablePrice(row.monthly_price_id)).toEqual({ currency: row.currency, cycle: "monthly" });
      expect(tablePrice(row.annual_price_id)).toEqual({ currency: row.currency, cycle: "annual" });
      ids.add(row.monthly_price_id).add(row.annual_price_id);
    }
    // 45 price pairs in the approved table: countries that share a row share the price.
    expect(ids.size).toBe(90);
  });

  it.each([
    ["US", "T1", "USD", 4.99, 44.99],
    ["CH", "T1", "CHF", 5, 45],
    ["DE", "T2", "EUR", 4.49, 39.99],
    ["MT", "T2", "EUR", 4.49, 39.99],
    ["JP", "T2", "JPY", 700, 6000],
    ["PT", "T3", "EUR", 3.49, 29.99],
    ["HR", "T3", "EUR", 3.49, 29.99],
    ["CR", "T3", "USD", 3.49, 29.99],
    ["BR", "T4", "BRL", 14.9, 129.9],
    ["EC", "T4", "USD", 2.99, 25.99],
    ["PA", "T4", "USD", 2.99, 25.99],
    ["IN", "T5", "INR", 179, 1499],
    ["AD", "T2", "EUR", 4.49, 39.99],
    ["KE", "T1", "USD", 4.99, 44.99],
    ["XX", "T1", "USD", 4.99, 44.99],
    ["419", "T1", "USD", 4.99, 44.99],
  ])("%s → %s %s %s / %s", (country, tier, currency, monthly, annual) => {
    expect(priceForCountry(country)).toMatchObject({ tier, currency, monthly, annual });
  });

  it("the IP decides; without IP, the time zone; without a known time zone, the language", () => {
    expect(inferPriceCountry({ ip: "BR", timeZone: "America/Sao_Paulo", language: "en-US" })).toBe("BR");
    expect(inferPriceCountry({ ip: "XX", timeZone: "America/Sao_Paulo", language: "en-US" })).toBe("BR");
    expect(inferPriceCountry({ ip: "T1", timeZone: "Etc/UTC", language: "pt-PT" })).toBe("PT");
    expect(inferPriceCountry({ language: "es-419" })).toBeUndefined();
    expect(inferPriceCountry({})).toBeUndefined();
  });
});

describe("the account's price country", () => {
  it("GET /api/pricing returns the IP's country; without IP, the default", async () => {
    h = await makeHarness();
    expect((await h.request(null, "GET", "/api/pricing", undefined, { "CF-IPCountry": "BR" })).json).toEqual({
      country: "BR",
      tier: "T4",
      currency: "BRL",
      monthly: 14.9,
      annual: 129.9,
      source: "ip",
    });
    expect((await h.request(null, "GET", "/api/pricing", undefined, { "CF-IPCountry": "XX" })).json).toMatchObject({
      country: null,
      currency: "USD",
      monthly: 4.99,
      source: "default",
    });
  });

  it("the first /me fixes the country by IP, and device, language and currency do not change it", async () => {
    h = await makeHarness();
    const user = await h.createUser();
    await h.db.prepare("UPDATE users SET region='US', locale='en' WHERE id=?1").bind(user.id).run();
    expect(
      (await h.request(user.token, "GET", "/api/auth/me", undefined, { "CF-IPCountry": "BR" })).json.user.price_country,
    ).toBe("BR");
    await h.request(user.token, "PATCH", "/api/auth/device-context", { region: "DE" });
    await h.request(user.token, "PATCH", "/api/auth/me", { currency: "USD" });
    expect(
      (await h.request(user.token, "GET", "/api/auth/me", undefined, { "CF-IPCountry": "US" })).json.user,
    ).toMatchObject({ price_country: "BR", region: "DE" });
  });

  it("Checkout opens at the price of the account's country, not of region or currency", async () => {
    const bodies: URLSearchParams[] = [];
    stubCheckout(bodies);
    h = await makeHarness({ STRIPE_SECRET_KEY: "sk_test" });
    const user = await h.createUser();
    await h.db
      .prepare("UPDATE users SET price_country='BR', region='US', currency='USD' WHERE id=?1")
      .bind(user.id)
      .run();
    expect((await h.request(user.token, "POST", "/api/billing/checkout", { cycle: "monthly" })).status).toBe(200);
    expect(bodies[0].get("line_items[0][price]")).toBe(COUNTRY_PRICES.BR.monthly_price_id);
  });

  it("an account without a country uses the Checkout IP and stores the country", async () => {
    const bodies: URLSearchParams[] = [];
    stubCheckout(bodies);
    h = await makeHarness({ STRIPE_SECRET_KEY: "sk_test" });
    const user = await h.createUser();
    await h.db
      .prepare("UPDATE users SET price_country=NULL, time_zone=NULL, region=NULL WHERE id=?1")
      .bind(user.id)
      .run();
    expect(
      (await h.request(user.token, "POST", "/api/billing/checkout", { cycle: "annual" }, { "CF-IPCountry": "AD" }))
        .status,
    ).toBe(200);
    expect(bodies[0].get("line_items[0][price]")).toBe(COUNTRY_PRICES.DE.annual_price_id);
    expect(
      (await h.db
        .prepare("SELECT price_country FROM users WHERE id=?1")
        .bind(user.id)
        .first<{ price_country: string }>())!.price_country,
    ).toBe("AD");
  });
});

describe("card country on the subscription", () => {
  async function activate(card: string, priceId: string) {
    const secret = "whsec_test";
    const updates: URLSearchParams[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = urlOf(input);
        if (url.includes("/subscriptions/sub_card?expand")) {
          return Response.json({
            id: "sub_card",
            default_payment_method: { card: { country: card } },
            items: { data: [{ id: "si_card", price: { id: priceId } }] },
          });
        }
        if (url.endsWith("/subscriptions/sub_card") && init?.method === "POST") {
          updates.push(new URLSearchParams(String(init.body ?? "")));
          return Response.json({ id: "sub_card" });
        }
        if (url.endsWith("/subscriptions/sub_card")) {
          return Response.json({
            id: "sub_card",
            customer: "cus_card",
            status: "active",
            items: { data: [{ id: "si_card", price: { id: priceId } }] },
          });
        }
        throw new Error(`unexpected request: ${url}`);
      }),
    );
    h = await makeHarness({ STRIPE_WEBHOOK_SECRET: secret, STRIPE_SECRET_KEY: "sk_test" });
    const user = await h.createUser();
    await h.db.batch([
      h.db.prepare("UPDATE users SET price_country='DE' WHERE id=?1").bind(user.id),
      h.db
        .prepare(
          "INSERT INTO billing_subscriptions (user_id, stripe_customer_id, status) VALUES (?1, 'cus_card', 'incomplete')",
        )
        .bind(user.id),
    ]);
    const body = JSON.stringify({
      id: `evt_card_${card}`,
      type: "customer.subscription.created",
      data: { object: { id: "sub_card", customer: "cus_card", status: "active" } },
    });
    expect(
      (
        await h.requestRaw(null, "POST", "/api/billing/webhook", body, {
          "stripe-signature": await stripeSignature(body, secret),
          "content-type": "application/json",
        })
      ).status,
    ).toBe(200);
    return { user, updates };
  }

  it("same currency, other tier: swaps the price on the next charge, without proration", async () => {
    const { user, updates } = await activate("PT", COUNTRY_PRICES.DE.monthly_price_id);
    expect(updates).toHaveLength(1);
    expect(updates[0].get("items[0][price]")).toBe(COUNTRY_PRICES.PT.monthly_price_id);
    expect(updates[0].get("proration_behavior")).toBe("none");
    expect((await h.request(user.token, "GET", "/api/auth/me")).json.user.price_country).toBe("PT");
  });

  it("other currency: changes nothing and records the card's country", async () => {
    const { user, updates } = await activate("BR", COUNTRY_PRICES.DE.monthly_price_id);
    expect(updates).toHaveLength(0);
    expect(
      (await h.db
        .prepare("SELECT card_country FROM billing_subscriptions WHERE user_id=?1")
        .bind(user.id)
        .first<{ card_country: string }>())!.card_country,
    ).toBe("BR");
    expect((await h.request(user.token, "GET", "/api/billing/status")).json).toMatchObject({
      status: "active",
      entitlement: "assistant",
      cycle: "monthly",
    });
  });

  it("the old 5/45 price stays Premium and is not swapped", async () => {
    const { user, updates } = await activate("PT", "price_legacy_eur_annual");
    expect(updates).toHaveLength(0);
    expect((await h.request(user.token, "GET", "/api/billing/status")).json).toMatchObject({
      status: "active",
      entitlement: "assistant",
    });
  });
});
