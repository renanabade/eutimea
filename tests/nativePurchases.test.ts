import { afterEach, expect, it, vi } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness;
afterEach(async () => {
  vi.unstubAllGlobals();
  await h?.dispose();
});

const config = {
  APP_ENV: "production",
  REVENUECAT_IOS_PUBLIC_KEY: "appl_public",
  REVENUECAT_ANDROID_PUBLIC_KEY: "goog_public",
  REVENUECAT_SECRET_KEY: "secret-server-only",
  REVENUECAT_WEBHOOK_AUTH: "Bearer webhook-secret",
  REVENUECAT_IOS_MONTHLY_PRODUCT_ID: "ios.monthly",
  REVENUECAT_IOS_ANNUAL_PRODUCT_ID: "ios.annual",
  REVENUECAT_ANDROID_MONTHLY_PRODUCT_ID: "premium:monthly",
  REVENUECAT_ANDROID_ANNUAL_PRODUCT_ID: "premium:annual",
};

function customer(
  userId: string,
  changes: {
    product?: string;
    plan?: string;
    store?: string;
    expires?: string;
    original?: string;
    refunded?: string;
    sandbox?: boolean;
  } = {},
) {
  const product = changes.product ?? "ios.monthly";
  const expires = changes.expires ?? new Date(Date.now() + 30 * 86_400_000).toISOString();
  return {
    subscriber: {
      original_app_user_id: changes.original ?? userId,
      entitlements: {
        premium: { product_identifier: product, product_plan_identifier: changes.plan ?? null, expires_date: expires },
      },
      subscriptions: {
        [product]: {
          store: changes.store ?? "app_store",
          expires_date: expires,
          refunded_at: changes.refunded ?? null,
          is_sandbox: changes.sandbox ?? false,
        },
      },
    },
  };
}

it("turns ios purchases off without hiding android", async () => {
  h = await makeHarness({ ...config, REVENUECAT_IOS_PURCHASES: "off" });
  const user = await h.createUser();
  expect((await h.request(user.token, "GET", "/api/native-purchases/config?platform=ios")).json).toEqual({
    available: false,
  });
  expect((await h.request(user.token, "GET", "/api/native-purchases/config?platform=android")).json).toMatchObject({
    available: true,
    api_key: "goog_public",
    monthly_product_id: "premium:monthly",
    annual_product_id: "premium:annual",
  });
});

it("keeps native purchases unavailable until store and server configuration is present", async () => {
  h = await makeHarness();
  const user = await h.createUser();
  expect((await h.request(user.token, "GET", "/api/native-purchases/config?platform=ios")).json).toEqual({
    available: false,
  });
  expect((await h.request(user.token, "POST", "/api/native-purchases/sync", {})).status).toBe(503);
});

it("only grants a server-verified store subscription to its exact account and expires it on recheck", async () => {
  h = await makeHarness({ ...config, PLAY_TEST_PURCHASERS: " Interna@example.com ,outra@example.com" });
  const user = await h.createUser();
  const other = await h.createUser();
  const configured = await h.request(user.token, "GET", "/api/native-purchases/config?platform=ios");
  expect(configured.json).toMatchObject({ available: true, api_key: "appl_public", monthly_product_id: "ios.monthly" });
  expect(JSON.stringify(configured.json)).not.toContain("secret-server-only");
  expect((await h.request(user.token, "GET", "/api/native-purchases/config?platform=https://evil.test")).status).toBe(
    400,
  );

  let response = customer(user.id);
  const revenueCat = vi.fn(async (input: string, init?: RequestInit) => {
    expect(input).toBe(`https://api.revenuecat.com/v1/subscribers/${user.id}`);
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer secret-server-only");
    return Response.json(response);
  });
  vi.stubGlobal("fetch", revenueCat);
  expect((await h.request(user.token, "POST", "/api/native-purchases/sync", { active: true })).json.active).toBe(true);
  expect((await h.request(user.token, "GET", "/api/billing/status")).json).toMatchObject({
    status: "active",
    provider: "app_store",
    features: { assistant: true, finance: true, themes: true, statistics: true },
  });
  expect((await h.request(other.token, "GET", "/api/billing/status")).json.status).toBe("free");

  response = customer(user.id, { original: other.id });
  expect((await h.request(user.token, "POST", "/api/native-purchases/sync", {})).json.active).toBe(false);
  expect((await h.request(user.token, "GET", "/api/billing/status")).json.status).toBe("expired");
  expect((await h.request(other.token, "GET", "/api/billing/status")).json.status).toBe("free");
  response = customer(user.id, { refunded: new Date().toISOString() });
  expect((await h.request(user.token, "POST", "/api/native-purchases/sync", {})).json.active).toBe(false);
  // Google Play: RevenueCat reports the subscription and the base plan apart.
  response = customer(user.id, { product: "premium", plan: "annual", store: "play_store" });
  expect((await h.request(user.token, "POST", "/api/native-purchases/sync", {})).json).toMatchObject({
    active: true,
    store: "play_store",
  });
  expect(
    await h.db
      .prepare("SELECT product_id FROM native_subscriptions WHERE user_id=?1")
      .bind(user.id)
      .first("product_id"),
  ).toBe("premium:annual");
  response = customer(user.id, { product: "premium", plan: "weekly", store: "play_store" });
  expect((await h.request(user.token, "POST", "/api/native-purchases/sync", {})).json.active).toBe(false);
  response = customer(user.id, { product: "premium", plan: "monthly", store: "play_store", sandbox: true });
  expect((await h.request(user.token, "POST", "/api/native-purchases/sync", {})).json.active).toBe(false);
  // #84: a Play test purchase unlocks Premium only for an internal account listed in PLAY_TEST_PURCHASERS.
  await h.db
    .prepare(
      "INSERT INTO auth_identities(user_id,provider,provider_uid,email) VALUES (?1,'google',?2,'interna@example.com')",
    )
    .bind(user.id, `uid-${user.id}`)
    .run();
  expect((await h.request(user.token, "POST", "/api/native-purchases/sync", {})).json.active).toBe(true);
  await h.db.prepare("DELETE FROM auth_identities WHERE user_id=?1 AND provider='google'").bind(user.id).run();
  expect((await h.request(user.token, "POST", "/api/native-purchases/sync", {})).json.active).toBe(false);
  // App Review buys in Apple's sandbox against production.
  response = customer(user.id, { sandbox: true });
  expect((await h.request(user.token, "POST", "/api/native-purchases/sync", {})).json.active).toBe(true);
  response = customer(user.id, { product: "unlisted.product" });
  expect((await h.request(user.token, "POST", "/api/native-purchases/sync", {})).json.active).toBe(false);

  await h.db
    .prepare(
      "INSERT INTO native_subscriptions(user_id,status,store,product_id,expires_at) VALUES (?1,'active','app_store','ios.monthly',?2) ON CONFLICT(user_id) DO UPDATE SET status='active',expires_at=excluded.expires_at",
    )
    .bind(user.id, new Date(Date.now() - 60_000).toISOString())
    .run();
  expect((await h.request(user.token, "GET", "/api/billing/status")).json.status).toBe("expired");
});

it("an expired store subscription reads as expired, keeps its store and date, and grants nothing", async () => {
  h = await makeHarness(config);
  const user = await h.createUser();
  const past = "2026-10-01T00:00:00.000Z";
  await h.db
    .prepare(
      "INSERT INTO native_subscriptions(user_id,status,store,product_id,expires_at) VALUES (?1,'expired','app_store','ios.monthly',?2)",
    )
    .bind(user.id, past)
    .run();
  const status = (await h.request(user.token, "GET", "/api/billing/status")).json;
  expect(status).toMatchObject({
    status: "expired",
    entitlement: null,
    provider: "app_store",
    current_period_end: past,
  });
  expect(Object.values(status.features).every((value) => value === false)).toBe(true);
});

it("a pinned row (the App Review demo account) is never overwritten or reactivated by RevenueCat", async () => {
  h = await makeHarness(config);
  const user = await h.createUser();
  const past = "2026-10-01T00:00:00.000Z";
  await h.db
    .prepare(
      "INSERT INTO native_subscriptions(user_id,status,store,product_id,expires_at,pinned) VALUES (?1,'expired','app_store','ios.monthly',?2,1)",
    )
    .bind(user.id, past)
    .run();
  // RevenueCat would report an active purchase: the pinned row must not even ask.
  const fetcher = vi.fn(async () => Response.json(customer(user.id)));
  vi.stubGlobal("fetch", fetcher);
  expect((await h.request(user.token, "POST", "/api/native-purchases/sync", {})).json).toEqual({
    active: false,
    expires_at: null,
    store: null,
  });
  const event = { event: { id: "event-pinned", app_user_id: user.id, type: "RENEWAL" } };
  expect(
    (
      await h.request(null, "POST", "/api/native-purchases/webhook", event, {
        authorization: config.REVENUECAT_WEBHOOK_AUTH,
      })
    ).status,
  ).toBe(200);
  expect(fetcher).not.toHaveBeenCalled();
  expect(
    await h.db
      .prepare("SELECT status,store,product_id,expires_at,pinned FROM native_subscriptions WHERE user_id=?1")
      .bind(user.id)
      .first(),
  ).toEqual({ status: "expired", store: "app_store", product_id: "ios.monthly", expires_at: past, pinned: 1 });
  expect((await h.request(user.token, "GET", "/api/billing/status")).json).toMatchObject({
    status: "expired",
    entitlement: null,
  });
});

it("webhook authentication rechecks RevenueCat and never grants access from event fields", async () => {
  h = await makeHarness(config);
  const user = await h.createUser();
  const event = {
    event: { id: "event-1", app_user_id: user.id, type: "INITIAL_PURCHASE", entitlement_ids: ["premium"] },
  };
  expect((await h.request(null, "POST", "/api/native-purchases/webhook", event)).status).toBe(401);
  expect(
    (await h.request(null, "POST", "/api/native-purchases/webhook", event, { authorization: "Bearer wrong" })).status,
  ).toBe(401);
  expect((await h.request(user.token, "GET", "/api/billing/status")).json.status).toBe("free");
  let response = customer(user.id);
  const fetcher = vi.fn(async () => Response.json(response));
  vi.stubGlobal("fetch", fetcher);
  const headers = { authorization: config.REVENUECAT_WEBHOOK_AUTH };
  expect((await h.request(null, "POST", "/api/native-purchases/webhook", event, headers)).status).toBe(200);
  expect((await h.request(null, "POST", "/api/native-purchases/webhook", event, headers)).status).toBe(200);
  expect((await h.request(user.token, "GET", "/api/billing/status")).json.status).toBe("active");
  response = customer(user.id, { expires: new Date(Date.now() - 1000).toISOString() });
  expect((await h.request(null, "POST", "/api/native-purchases/webhook", event, headers)).status).toBe(200);
  expect((await h.request(user.token, "GET", "/api/billing/status")).json.status).toBe("expired");
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it("does not grant a transferred alias and rechecks both accounts on a transfer event", async () => {
  h = await makeHarness(config);
  const original = await h.createUser();
  const alias = await h.createUser();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const id = decodeURIComponent(String(input).split("/").at(-1)!);
      return Response.json(customer(id, { original: original.id }));
    }),
  );
  const event = { event: { app_user_id: alias.id, original_app_user_id: original.id, aliases: [alias.id] } };
  expect(
    (
      await h.request(null, "POST", "/api/native-purchases/webhook", event, {
        authorization: config.REVENUECAT_WEBHOOK_AUTH,
      })
    ).status,
  ).toBe(200);
  expect((await h.request(original.token, "GET", "/api/billing/status")).json.status).toBe("active");
  expect((await h.request(alias.token, "GET", "/api/billing/status")).json.status).toBe("free");
});

it("a TRANSFER event moves Premium from the previous account to the new one without waiting for reconciliation", async () => {
  h = await makeHarness(config);
  const from = await h.createUser();
  const to = await h.createUser();
  const headers = { authorization: config.REVENUECAT_WEBHOOK_AUTH };
  let owner = from.id;
  const fetcher = vi.fn(async (input: string) => {
    const id = decodeURIComponent(String(input).split("/").at(-1)!);
    return Response.json(
      id === owner ? customer(id) : { subscriber: { original_app_user_id: id, entitlements: {}, subscriptions: {} } },
    );
  });
  vi.stubGlobal("fetch", fetcher);
  await h.request(
    null,
    "POST",
    "/api/native-purchases/webhook",
    { event: { type: "INITIAL_PURCHASE", app_user_id: from.id } },
    headers,
  );
  expect((await h.request(from.token, "GET", "/api/billing/status")).json.status).toBe("active");
  owner = to.id;
  const transfer = {
    event: {
      type: "TRANSFER",
      transferred_from: [from.id, "$RCAnonymousID:unknown"],
      transferred_to: [to.id, "not-a-user"],
    },
  };
  expect((await h.request(null, "POST", "/api/native-purchases/webhook", transfer, headers)).status).toBe(200);
  expect((await h.request(from.token, "GET", "/api/billing/status")).json.status).toBe("expired");
  expect((await h.request(to.token, "GET", "/api/billing/status")).json.status).toBe("active");
  const asked = fetcher.mock.calls.map(([input]) => decodeURIComponent(String(input).split("/").at(-1)!));
  expect(asked).not.toContain("not-a-user");
  expect(asked).not.toContain("$RCAnonymousID:unknown");
});
