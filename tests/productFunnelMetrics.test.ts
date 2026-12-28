import { afterEach, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

// #74: retention by app open, internal accounts by rule and funnel milestones, with no personal data.
let h: Harness;
afterEach(async () => {
  await h?.dispose();
});

const events = (userId: string, event: string) =>
  h.db
    .prepare("SELECT COUNT(*) AS n FROM product_metric_events WHERE user_id=?1 AND event=?2")
    .bind(userId, event)
    .first<{ n: number }>("n");
// Opening the app is the boot's GET /me; PATCH /device-context only goes out when region or time zone is missing.
const open = (token: string) => h.request(token, "GET", "/api/auth/me");

it("opening the app writes last_seen_on and one app_open per day, and marks the internal account by domain", async () => {
  h = await makeHarness({ INTERNAL_EMAIL_DOMAINS: "eutimea.com,interno.test" });
  const user = await h.createUser("Equipe sintética");
  await h.db
    .prepare(
      "INSERT INTO auth_identities(id,user_id,provider,provider_uid,email) VALUES (?1,?2,'google',?3,'qa@gmail.eutimea.com')",
    )
    .bind(crypto.randomUUID(), user.id, `uid-${user.id}`)
    .run();
  expect((await open(user.token)).status).toBe(200);
  expect((await open(user.token)).status).toBe(200);
  const row = await h.db
    .prepare("SELECT last_seen_on, is_internal FROM users WHERE id=?1")
    .bind(user.id)
    .first<{ last_seen_on: string; is_internal: number }>();
  expect(row).toEqual({ last_seen_on: new Date().toISOString().slice(0, 10), is_internal: 1 });
  expect(await events(user.id, "app_open")).toBe(1);

  const outside = await h.createUser("Pessoa sintética");
  await open(outside.token);
  expect(await h.db.prepare("SELECT is_internal FROM users WHERE id=?1").bind(outside.id).first("is_internal")).toBe(0);
});

it("the first item generates first_item_created once, and nothing is written with collection off", async () => {
  h = await makeHarness();
  const user = await h.createUser("Pessoa sintética");
  const source = (
    await h.request(user.token, "POST", "/api/sources", { type: "list", title: "Lista", category_ids: [] })
  ).json.source;
  for (const title of ["Primeiro", "Segundo"]) {
    expect(
      (await h.request(user.token, "POST", `/api/sources/${source.id}/items`, { title, kind: "task", payload: {} }))
        .status,
    ).toBeLessThan(300);
  }
  expect(await events(user.id, "first_item_created")).toBe(1);
  expect((await h.request(user.token, "POST", "/api/metrics/event", { event: "paywall_view" })).status).toBe(200);
  expect(await events(user.id, "paywall_view")).toBe(1);

  const quiet = await h.createUser("Coleta desligada");
  await h.db.prepare("UPDATE users SET product_metrics_enabled=0 WHERE id=?1").bind(quiet.id).run();
  const own = (await h.request(quiet.token, "POST", "/api/sources", { type: "list", title: "Lista", category_ids: [] }))
    .json.source;
  await h.request(quiet.token, "POST", `/api/sources/${own.id}/items`, { title: "Item", kind: "task", payload: {} });
  await open(quiet.token);
  await h.request(quiet.token, "POST", "/api/metrics/event", { event: "checkout_start" });
  expect(
    await h.db.prepare("SELECT COUNT(*) AS n FROM product_metric_events WHERE user_id=?1").bind(quiet.id).first("n"),
  ).toBe(0);
});

it("only the mod turns the internal account flag on and off by user_id", async () => {
  h = await makeHarness();
  const mod = await h.createUser("Mod sintético"),
    target = await h.createUser("Alvo sintético");
  await h.db.prepare("UPDATE users SET role='mod' WHERE id=?1").bind(mod.id).run();
  await h.db
    .prepare(
      "INSERT INTO auth_identities(id,user_id,provider,provider_uid,email) VALUES (?1,?2,'password','dono@interno.test','dono@interno.test')",
    )
    .bind(crypto.randomUUID(), mod.id)
    .run();
  expect(
    (await h.request(target.token, "PUT", `/api/mod/users/${target.id}/internal`, { internal: true })).status,
  ).toBe(404);
  expect((await h.request(mod.token, "PUT", `/api/mod/users/${target.id}/internal`, { internal: true })).json).toEqual({
    id: target.id,
    internal: true,
  });
  expect(await h.db.prepare("SELECT is_internal FROM users WHERE id=?1").bind(target.id).first("is_internal")).toBe(1);
  await h.request(mod.token, "PUT", `/api/mod/users/${target.id}/internal`, { internal: false });
  expect(await h.db.prepare("SELECT is_internal FROM users WHERE id=?1").bind(target.id).first("is_internal")).toBe(0);
});
