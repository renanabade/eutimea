import { afterEach, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness;
afterEach(async () => h?.dispose());

it("records only enumerated onboarding stages for the session owner, deduplicating retries", async () => {
  h = await makeHarness();
  const a = await h.createUser(),
    b = await h.createUser();
  for (let i = 0; i < 2; i++) {
    expect((await h.request(a.token, "POST", "/api/metrics/onboarding", { event: "started" })).status).toBe(200);
  }
  expect((await h.request(b.token, "POST", "/api/metrics/onboarding", { event: "started" })).status).toBe(200);
  const rows = (await h.db.prepare("SELECT user_id,event FROM onboarding_metric_events ORDER BY user_id").all())
    .results;
  expect(rows).toHaveLength(2);
  expect(new Set(rows.map((row) => row.user_id))).toEqual(new Set([a.id, b.id]));
  for (const body of [
    { event: "typed_text" },
    { event: "started", title: "Private text" },
    { event: "started", user_id: b.id },
  ]) {
    expect((await h.request(a.token, "POST", "/api/metrics/onboarding", body)).status).toBe(400);
  }
});

it("honors opt-out and erases prior onboarding events without affecting another account", async () => {
  h = await makeHarness();
  const a = await h.createUser(),
    b = await h.createUser();
  for (const user of [a, b])
    expect((await h.request(user.token, "POST", "/api/metrics/onboarding", { event: "offer_viewed" })).status).toBe(
      200,
    );
  expect((await h.request(a.token, "PATCH", "/api/auth/me", { product_metrics_enabled: false })).status).toBe(200);
  expect((await h.request(a.token, "POST", "/api/metrics/onboarding", { event: "finished" })).status).toBe(200);
  const rows = (await h.db.prepare("SELECT user_id,event FROM onboarding_metric_events").all()).results;
  expect(rows).toEqual([{ user_id: b.id, event: "offer_viewed" }]);
});

it("requires authentication and preserves the existing product-metrics contract", async () => {
  h = await makeHarness();
  const user = await h.createUser();
  expect((await h.request("", "POST", "/api/metrics/onboarding", { event: "started" })).status).toBe(401);
  expect((await h.request(user.token, "POST", "/api/metrics/event", { event: "first_value" })).status).toBe(200);
  expect((await h.request(user.token, "POST", "/api/metrics/event", { event: "started" })).status).toBe(400);
});

it("exports only the account's stages and removes them with the account", async () => {
  h = await makeHarness();
  const a = await h.createUser(),
    b = await h.createUser();
  await h.request(a.token, "POST", "/api/metrics/onboarding", { event: "setup_completed" });
  await h.request(b.token, "POST", "/api/metrics/onboarding", { event: "skipped" });
  const exported = await h.request(a.token, "GET", "/api/auth/export");
  expect(exported.status).toBe(200);
  expect(exported.json.onboarding_metrics).toEqual([{ event: "setup_completed", created_at: expect.any(String) }]);
  expect((await h.request(a.token, "DELETE", "/api/auth/me", {})).status).toBe(200);
  expect((await h.db.prepare("SELECT user_id,event FROM onboarding_metric_events").all()).results).toEqual([
    { user_id: b.id, event: "skipped" },
  ]);
});
