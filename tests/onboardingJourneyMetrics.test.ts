import { afterAll, beforeAll, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h?.dispose();
});

it("keeps the v3 funnel separate, bounded to enumerated events and deduplicated per account", async () => {
  const a = await h.createUser("Journey A"),
    b = await h.createUser("Journey B");
  const post = (token: string, body: unknown) => h.request(token, "POST", "/api/metrics/onboarding-journey", body);
  for (const user of [a, a, b]) expect((await post(user.token, { event: "step_known" })).status).toBe(200);
  for (const action_kind of ["task", "note"] as const)
    expect((await post(a.token, { event: "first_action_entered", action_kind })).status).toBe(200);
  expect(
    (
      await h.db
        .prepare("SELECT event,action_kind FROM onboarding_journey_events WHERE user_id=?1 ORDER BY event,action_kind")
        .bind(a.id)
        .all()
    ).results,
  ).toEqual([
    { event: "first_action_entered", action_kind: "note" },
    { event: "first_action_entered", action_kind: "task" },
    { event: "step_known", action_kind: "none" },
  ]);
  expect((await h.db.prepare("SELECT * FROM onboarding_metric_events").all()).results).toHaveLength(0);
  expect((await h.db.prepare("SELECT * FROM onboarding_action_events").all()).results).toHaveLength(0);
  for (const invalid of [
    { event: "first_action_completed" },
    { event: "step_known", action_kind: "task" },
    { event: "first_action_completed", action_kind: "secret" },
    { event: "step_known", user_id: b.id },
    { event: "step_known", text: "private" },
    { event: "legacy_started" },
  ])
    expect((await post(a.token, invalid)).status).toBe(400);
  expect((await post("", { event: "step_known" })).status).toBe(401);
});

it("enforces opt-out in D1, scopes export, and removes records with the account", async () => {
  const a = await h.createUser("Journey export A"),
    b = await h.createUser("Journey export B");
  for (const user of [a, b])
    await h.request(user.token, "POST", "/api/metrics/onboarding-journey", { event: "journey_started" });
  await h.request(a.token, "POST", "/api/metrics/onboarding-journey", {
    event: "first_action_completed",
    action_kind: "calendar_import",
  });
  const exported = await h.request(a.token, "GET", "/api/auth/export");
  expect(exported.json.onboarding_journey).toHaveLength(2);
  expect(exported.json.onboarding_journey).toEqual(
    expect.arrayContaining([
      { event: "first_action_completed", action_kind: "calendar_import", created_at: expect.any(String) },
      { event: "journey_started", action_kind: "none", created_at: expect.any(String) },
    ]),
  );
  expect((await h.request(a.token, "PATCH", "/api/auth/me", { product_metrics_enabled: false })).status).toBe(200);
  await h.request(a.token, "POST", "/api/metrics/onboarding-journey", { event: "step_premium" });
  expect(
    (await h.db.prepare("SELECT user_id FROM onboarding_journey_events WHERE user_id=?1").bind(a.id).all()).results,
  ).toHaveLength(0);
  expect(
    (await h.db.prepare("SELECT user_id FROM onboarding_journey_events WHERE user_id=?1").bind(b.id).all()).results,
  ).toHaveLength(1);
  expect((await h.request(b.token, "DELETE", "/api/auth/me", {})).status).toBe(200);
  expect(
    (await h.db.prepare("SELECT * FROM onboarding_journey_events WHERE user_id=?1").bind(b.id).all()).results,
  ).toHaveLength(0);
});
