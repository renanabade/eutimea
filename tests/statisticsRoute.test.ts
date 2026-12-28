import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { featureKey, PLAN_KEY } from "../worker/lib/entitlements";
import { addDays, localDay } from "../shared/statistics";

let h: Harness, paid: TestUser, other: TestUser;
beforeAll(async () => {
  h = await makeHarness();
  paid = await h.createUser("Stats paid");
  other = await h.createUser("Stats other");
  // The tests check fixed Rhythm weeks in the past: the accounts have existed since before them.
  await h.db
    .prepare("UPDATE users SET created_at = '2020-01-01 00:00:00' WHERE id IN (?1, ?2)")
    .bind(paid.id, other.id)
    .run();
});
afterAll(async () => {
  await h?.dispose();
});
const today = () => localDay(new Date().toISOString(), "America/Sao_Paulo");
async function grant(userId: string, key: string) {
  await h.db
    .prepare("INSERT INTO entitlements(id,user_id,key,source) VALUES(?1,?2,?3,'test')")
    .bind(randomUUID(), userId, key)
    .run();
}
async function get(user: TestUser, date = today(), period = "week") {
  return h.request(user.token, "GET", `/api/statistics?period=${period}&date=${date}`);
}

describe("statistics route and durable coverage", () => {
  it("requires its own premium feature, scopes every count to the session, and bounds requests", async () => {
    // Without Premium: the current week becomes the preview of the last 7 days; the rest is the limit.
    const free = await get(paid);
    expect(free.status).toBe(200);
    expect(free.json).toMatchObject({
      preview: true,
      start: addDays(today(), -6),
      end: today(),
      previous: { completions: 0, planned: null },
    });
    expect((await get(paid, today(), "month")).json).toMatchObject({
      error: "premium_required",
      feature: "statistics",
      limit: "statistics_days",
    });
    expect((await get(paid, today(), "year")).status).toBe(402);
    expect((await get(paid, addDays(today(), -7))).status).toBe(402);
    // Counted for everyone: without Premium, the preview returns only the account's own totals.
    const preview = await h.request(paid.token, "GET", "/api/statistics/preview");
    expect(preview.status).toBe(200);
    expect(preview.json).toEqual({ since: null, completions: 0, active_days: 0, rhythm_done: 0 });
    await grant(paid.id, featureKey("statistics"));
    const response = await get(paid);
    expect(response.status).toBe(200);
    expect(response.json.completions).toBe(0);
    expect(response.json.planned).toBe(0);
    expect(response.json.preview).toBeUndefined();
    expect((await get(other, today(), "month")).status).toBe(402);
    expect((await get(paid, "2026-02-30")).status).toBe(422);
    expect((await get(paid, addDays(today(), 7))).status).toBe(422);
    expect((await get(paid, today(), "decade")).status).toBe(422);
    expect((await get(paid, today(), "year")).status).toBe(200);
    await grant(other.id, PLAN_KEY);
    expect((await get(other)).status).toBe(200);
  });

  it("records schedule edits without storing text, retracts unmarks, and retains removed Rhythm history", async () => {
    const created = await h.request(paid.token, "POST", "/api/sources", { type: "rhythm", title: "Synthetic rhythm" });
    expect(created.status).toBe(201);
    const sourceId = created.json.source.id as string;
    const item = await h.request(paid.token, "POST", `/api/sources/${sourceId}/items`, {
      title: "Synthetic practice",
      payload: { dow: [1, 3] },
    });
    expect(item.status).toBe(201);
    const itemId = item.json.item.id as string;
    const events = await h.db
      .prepare("SELECT dow_json FROM statistics_rhythm_item_events WHERE user_id=?1 AND item_id=?2")
      .bind(paid.id, itemId)
      .all<{ dow_json: string }>();
    expect(events.results).toMatchObject([{ dow_json: "[1,3]" }]);
    expect(JSON.stringify(events.results)).not.toContain("Synthetic practice");
    expect(
      (await h.request(paid.token, "PATCH", `/api/sources/${sourceId}/items/${itemId}`, { payload: { dow: [2, 4] } }))
        .status,
    ).toBe(200);
    const changed = await h.db
      .prepare("SELECT dow_json FROM statistics_rhythm_item_events WHERE user_id=?1 AND item_id=?2 ORDER BY id")
      .bind(paid.id, itemId)
      .all<{ dow_json: string }>();
    expect(changed.results.map((row) => row.dow_json)).toEqual(["[1,3]", "[2,4]"]);
    const key = `${sourceId}|week-2026-09-21-dow-1|${itemId}`;
    const marked = await h.request(paid.token, "POST", "/api/completion/toggle", { source_key: key, done: true });
    expect(marked.status).toBe(200);
    expect(
      await h.db
        .prepare("SELECT active,user_id FROM statistics_completion_state WHERE source_key=?1")
        .bind(key)
        .first(),
    ).toMatchObject({ active: 1, user_id: paid.id });
    expect(
      await h.db.prepare("SELECT source_key FROM statistics_completion_state WHERE user_id=?1").bind(other.id).all(),
    ).toMatchObject({ results: [] });
    expect(
      (await h.request(paid.token, "POST", "/api/completion/toggle", { source_key: key, done: false })).status,
    ).toBe(200);
    expect(
      await h.db.prepare("SELECT active FROM statistics_completion_state WHERE source_key=?1").bind(key).first(),
    ).toMatchObject({ active: 0 });
    expect((await h.request(paid.token, "DELETE", `/api/sources/${sourceId}/items/${itemId}`)).status).toBe(200);
    expect(
      await h.db
        .prepare(
          "SELECT active FROM statistics_rhythm_item_events WHERE user_id=?1 AND item_id=?2 ORDER BY id DESC LIMIT 1",
        )
        .bind(paid.id, itemId)
        .first(),
    ).toMatchObject({ active: 0 });
    const surviving = await h.request(paid.token, "POST", `/api/sources/${sourceId}/items`, {
      title: "Later practice",
      payload: { dow: [5] },
    });
    const survivingKey = `${sourceId}|week-2026-09-21-dow-5|${surviving.json.item.id as string}`;
    expect(
      (await h.request(paid.token, "POST", "/api/completion/toggle", { source_key: survivingKey, done: true })).status,
    ).toBe(200);
    expect((await h.request(paid.token, "DELETE", `/api/sources/${sourceId}`)).status).toBe(200);
    expect(
      await h.db
        .prepare("SELECT active FROM statistics_completion_state WHERE source_key=?1")
        .bind(survivingKey)
        .first(),
    ).toMatchObject({ active: 1 });
    expect(
      await h.db
        .prepare(
          "SELECT active FROM statistics_rhythm_source_events WHERE user_id=?1 AND source_id=?2 ORDER BY id DESC LIMIT 1",
        )
        .bind(paid.id, sourceId)
        .first(),
    ).toMatchObject({ active: 0 });
  });

  it("keeps another account out of counts and export, and purges deleted account snapshots", async () => {
    const date = today();
    const coverage = `${addDays(date, -2)}T12:00:00Z`;
    await h.db
      .prepare("UPDATE statistics_coverage SET started_at=?1 WHERE user_id IN (?2,?3)")
      .bind(coverage, paid.id, other.id)
      .run();
    await h.db
      .prepare(
        "INSERT INTO statistics_completion_state(source_key,user_id,source_id,source_type,scope_key,completed_at,active) VALUES(?1,?2,'synthetic','tasks',NULL,?3,1)",
      )
      .bind(`synthetic-paid-${randomUUID()}`, paid.id, `${date}T12:00:00Z`)
      .run();
    expect((await get(paid)).json.tasks).toBe(1);
    expect((await get(other)).json.tasks).toBe(0);
    // A check before the start of coverage also counts: the count is from the beginning.
    await h.db
      .prepare(
        "INSERT INTO statistics_completion_state(source_key,user_id,source_id,source_type,scope_key,completed_at,active) VALUES(?1,?2,'synthetic','tasks',NULL,?3,1)",
      )
      .bind(`synthetic-early-${randomUUID()}`, paid.id, `${addDays(date, -20)}T12:00:00Z`)
      .run();
    expect((await get(paid, date, "year")).json.history.completions).toBeGreaterThanOrEqual(2);
    expect((await h.request(other.token, "GET", "/api/statistics/preview")).json.completions).toBe(0);
    const paidExport = await h.request(paid.token, "GET", "/api/auth/export");
    const otherExport = await h.request(other.token, "GET", "/api/auth/export");
    expect(paidExport.status).toBe(200);
    expect(paidExport.json.statistics_completion_state).toHaveLength(4);
    expect(otherExport.json.statistics_completion_state).toHaveLength(0);
    expect(otherExport.json.statistics_rhythm_item_events).toHaveLength(0);
    expect(otherExport.json.statistics_coverage).toHaveLength(1);
    expect((await h.request(other.token, "DELETE", "/api/auth/me", {})).status).toBe(200);
    expect(await h.db.prepare("SELECT * FROM statistics_coverage WHERE user_id=?1").bind(other.id).first()).toBeNull();
    expect((await get(paid)).json.tasks).toBe(1);
  });

  it("attributes a shared task to the collaborator who marked it", async () => {
    const owner = await h.createUser("Shared owner");
    const collaborator = await h.createUser("Shared collaborator");
    await h.db
      .prepare("UPDATE users SET created_at = '2020-01-01 00:00:00' WHERE id IN (?1, ?2)")
      .bind(owner.id, collaborator.id)
      .run();
    await grant(owner.id, PLAN_KEY);
    await grant(collaborator.id, PLAN_KEY);
    const coverage = `${addDays(today(), -2)}T12:00:00Z`;
    await h.db
      .prepare("UPDATE statistics_coverage SET started_at=?1 WHERE user_id IN (?2,?3)")
      .bind(coverage, owner.id, collaborator.id)
      .run();
    const source = await h.request(owner.token, "POST", "/api/sources", { type: "tasks", title: "Shared tasks" });
    const sourceId = source.json.source.id as string;
    const item = await h.request(owner.token, "POST", `/api/sources/${sourceId}/items`, {
      title: "Shared item",
      payload: {},
    });
    const itemId = item.json.item.id as string;
    await h.db
      .prepare("INSERT INTO source_members(source_id,user_id) VALUES(?1,?2)")
      .bind(sourceId, collaborator.id)
      .run();
    const key = `${sourceId}|${itemId}|${itemId}`;
    expect(
      (await h.request(collaborator.token, "POST", "/api/completion/toggle", { source_key: key, done: true })).status,
    ).toBe(200);
    expect((await get(owner)).json.tasks).toBe(0);
    expect((await get(collaborator)).json.tasks).toBe(1);
  });
});
