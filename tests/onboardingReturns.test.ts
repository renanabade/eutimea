import { afterEach, expect, it, vi } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness;
afterEach(async () => {
  vi.unstubAllGlobals();
  await h?.dispose();
});

const stripeEnv = {
  APP_URL: "https://eutimea.test",
  STRIPE_SECRET_KEY: "sk_test",
  STRIPE_ASSISTANT_MONTHLY_PRICE_ID: "price_month",
};

async function stripeUser() {
  h = await makeHarness(stripeEnv);
  const user = await h.createUser();
  await h.db.prepare("UPDATE users SET region='BR' WHERE id=?1").bind(user.id).run();
  return user;
}

it("sends the legacy onboarding checkout to Settings, reuses the same context, and replaces a session from another context", async () => {
  const user = await stripeUser();
  const bodies: URLSearchParams[] = [];
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
      if (url.pathname === "/v1/customers") return Response.json({ id: "cus_test" });
      if (url.pathname === "/v1/subscriptions") return Response.json({ data: [], has_more: false });
      if (url.pathname === "/v1/checkout/sessions" && init?.method === "POST") {
        bodies.push(new URLSearchParams(String(init.body)));
        return Response.json({
          id: `cs_${bodies.length}`,
          status: "open",
          url: `https://checkout.stripe.test/${bodies.length}`,
        });
      }
      if (url.pathname === "/v1/checkout/sessions/cs_1")
        return Response.json({ id: "cs_1", status: "open", url: "https://checkout.stripe.test/1" });
      if (url.pathname.endsWith("/expire")) return Response.json({ id: "cs_1", status: "expired" });
      throw new Error(`unexpected ${url}`);
    }),
  );

  const bad = await h.request(user.token, "POST", "/api/billing/checkout", {
    cycle: "monthly",
    return_to: "https://evil.test",
  });
  expect(bad.status).toBe(400);
  const first = await h.request(user.token, "POST", "/api/billing/checkout", {
    cycle: "monthly",
    return_to: "onboarding",
  });
  expect(first.json).toEqual({ url: "https://checkout.stripe.test/1" });
  expect(bodies[0]?.get("success_url")).toBe("https://eutimea.test/settings?checkout=success#settings-plan");
  expect(bodies[0]?.get("cancel_url")).toBe("https://eutimea.test/settings?checkout=cancel#settings-plan");
  expect(
    (await h.request(user.token, "POST", "/api/billing/checkout", { cycle: "monthly", return_to: "onboarding" })).json,
  ).toEqual(first.json);
  expect(bodies).toHaveLength(1);

  expect((await h.request(user.token, "POST", "/api/billing/checkout", { cycle: "monthly" })).status).toBe(200);
  expect(calls).toContain("POST /v1/checkout/sessions/cs_1/expire");
  expect(bodies[1]?.get("success_url")).toBe("https://eutimea.test/assistant?checkout=success");
  expect(bodies[1]?.get("cancel_url")).toBe("https://eutimea.test/assistant?checkout=cancel");
});

it("replays the identical Stripe payload and key after an uncertain response", async () => {
  const user = await stripeUser();
  const attempts: Array<{ key: string | null; body: string }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.pathname === "/v1/customers") return Response.json({ id: "cus_test" });
      if (url.pathname === "/v1/subscriptions") return Response.json({ data: [], has_more: false });
      if (url.pathname === "/v1/checkout/sessions" && init?.method === "POST") {
        attempts.push({ key: new Headers(init.headers).get("idempotency-key"), body: String(init.body) });
        if (attempts.length === 1) throw new Error("network_lost_after_create");
        return Response.json({ id: "cs_recovered", status: "open", url: "https://checkout.stripe.test/recovered" });
      }
      throw new Error(`unexpected ${url}`);
    }),
  );

  expect(
    (await h.request(user.token, "POST", "/api/billing/checkout", { cycle: "monthly", return_to: "onboarding" }))
      .status,
  ).toBe(503);
  expect(
    (await h.request(user.token, "POST", "/api/billing/checkout", { cycle: "monthly", return_to: "onboarding" })).json,
  ).toEqual({ url: "https://checkout.stripe.test/recovered" });
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toEqual(attempts[0]);
});

const googleEnv = {
  APP_URL: "https://eutimea.test",
  GOOGLE_CLIENT_ID: "google-client-test",
  GOOGLE_CLIENT_SECRET: "google-secret-test",
  GOOGLE_TOKEN_KEK: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
};

it("binds the Google return to a single-use OAuth state for the same account", async () => {
  h = await makeHarness(googleEnv);
  const user = await h.createUser("Google user", { timeZone: "America/Sao_Paulo" });
  const other = await h.createUser("Other user");
  const source = await h.request(user.token, "POST", "/api/sources", { type: "calendar", title: "Agenda" });
  const sourceId = source.json.source.id as string;
  const bad = await h.request(user.token, "POST", "/api/google-calendar/connect", {
    source_id: sourceId,
    return_to: "/evil",
  });
  expect(bad.status).toBe(400);

  const connect = async (returnTo?: "onboarding") => {
    const response = await h.request(user.token, "POST", "/api/google-calendar/connect", {
      source_id: sourceId,
      ...(returnTo ? { return_to: returnTo } : {}),
    });
    expect(response.status).toBe(200);
    return new URL(response.json.url).searchParams.get("state")!;
  };
  const state = await connect("onboarding");
  const rejected = await h.request(other.token, "GET", `/api/google-calendar/callback?state=${state}&code=valid`);
  expect(rejected.headers.get("location")).toBe("/calendar?google=connection_failed");
  const canceled = await h.request(
    user.token,
    "GET",
    `/api/google-calendar/callback?state=${state}&error=access_denied`,
  );
  expect(canceled.headers.get("location")).toBe("/?onboarding=resume&google=connection_failed");
  expect(
    (await h.request(user.token, "GET", `/api/google-calendar/callback?state=${state}&code=valid`)).headers.get(
      "location",
    ),
  ).toBe("/calendar?google=connection_failed");

  const connectedState = await connect("onboarding");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = String(input);
      if (url === "https://oauth2.googleapis.com/token")
        return Response.json({ refresh_token: "refresh-token", id_token: "id-token" });
      if (url.startsWith("https://oauth2.googleapis.com/tokeninfo"))
        return Response.json({
          aud: googleEnv.GOOGLE_CLIENT_ID,
          iss: "accounts.google.com",
          sub: "google-sub",
          email: "test@example.com",
          email_verified: true,
          exp: String(Math.floor(Date.now() / 1000) + 3600),
        });
      throw new Error("sync unavailable");
    }),
  );
  const connected = await h.request(
    user.token,
    "GET",
    `/api/google-calendar/callback?state=${connectedState}&code=valid`,
  );
  expect(connected.headers.get("location")).toBe("/?onboarding=resume&google=connected");
  expect((await h.request(user.token, "GET", "/api/google-calendar/status")).json.connected).toBe(true);

  const normalState = await connect();
  const normalCanceled = await h.request(
    user.token,
    "GET",
    `/api/google-calendar/callback?state=${normalState}&error=access_denied`,
  );
  expect(normalCanceled.headers.get("location")).toBe("/calendar?google=connection_failed");
});
