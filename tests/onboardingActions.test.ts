import { afterEach, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness;
afterEach(async () => h?.dispose());

it("keeps action onboarding separate from legacy stages and accepts no content or supplied identity", async () => {
  h = await makeHarness();
  const a = await h.createUser(),
    b = await h.createUser();
  for (const user of [a, a, b])
    expect(
      (await h.request(user.token, "POST", "/api/metrics/onboarding-action", { event: "created_task" })).status,
    ).toBe(200);
  expect((await h.db.prepare("SELECT user_id,event FROM onboarding_action_events").all()).results).toHaveLength(2);
  expect((await h.db.prepare("SELECT * FROM onboarding_metric_events").all()).results).toHaveLength(0);
  for (const body of [
    { event: "typed_text" },
    { event: "started", text: "private" },
    { event: "started", user_id: b.id },
  ]) {
    expect((await h.request(a.token, "POST", "/api/metrics/onboarding-action", body)).status).toBe(400);
  }
  expect((await h.request("", "POST", "/api/metrics/onboarding-action", { event: "started" })).status).toBe(401);
});

it("exports only owned action events and honors opt-out and account deletion", async () => {
  h = await makeHarness();
  const a = await h.createUser(),
    b = await h.createUser();
  for (const user of [a, b])
    await h.request(user.token, "POST", "/api/metrics/onboarding-action", { event: "started" });
  const exported = await h.request(a.token, "GET", "/api/auth/export");
  expect(exported.json.onboarding_actions).toEqual([
    { event: "started", occurred_on: expect.any(String), created_at: expect.any(String) },
  ]);
  expect((await h.request(a.token, "PATCH", "/api/auth/me", { product_metrics_enabled: false })).status).toBe(200);
  await h.request(a.token, "POST", "/api/metrics/onboarding-action", { event: "chosen_note" });
  expect((await h.db.prepare("SELECT user_id FROM onboarding_action_events").all()).results).toEqual([
    { user_id: b.id },
  ]);
  expect((await h.request(b.token, "DELETE", "/api/auth/me", {})).status).toBe(200);
  expect((await h.db.prepare("SELECT * FROM onboarding_action_events").all()).results).toHaveLength(0);
});
