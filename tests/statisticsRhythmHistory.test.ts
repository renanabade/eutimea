import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { applyMigrations, makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { addDays, localDay, periodBounds } from "../shared/statistics";
import { sourceKey } from "../shared/keys";
import { prepareOwnershipTransfer } from "../worker/sources/transfer";
import type { Env } from "../worker/env";

let h: Harness, owner: TestUser, other: TestUser;
const CONTENT_KEK = randomBytes(32).toString("base64");
const today = () => localDay(new Date().toISOString(), "America/Sao_Paulo");
beforeAll(async () => {
  // The marks are two days old and the report is for this year: in the first days of January they would belong to
  // the year before.
  const now = new Date();
  if (now.getMonth() === 0 && now.getDate() <= 3) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now.getTime() + 3 * 86_400_000);
  }
  h = await makeHarness({ CONTENT_KEK });
  owner = await h.createUser("History owner");
  other = await h.createUser("History other");
  // The checks are from past days: the account has existed since before them (a day before the account is refused).
  await h.db
    .prepare("UPDATE users SET created_at = '2020-01-01 00:00:00' WHERE id IN (?1, ?2)")
    .bind(owner.id, other.id)
    .run();
  for (const user of [owner, other])
    await h.db
      .prepare("INSERT INTO entitlements(id,user_id,key,source) VALUES(?1,?2,'feature:statistics','test')")
      .bind(randomUUID(), user.id)
      .run();
});
afterAll(async () => {
  vi.useRealTimers();
  await h?.dispose();
});
const stats = async (user = owner) =>
  (await h.request(user.token, "GET", `/api/statistics?period=year&date=${today()}`)).json;
async function fixture() {
  const source = await h.request(owner.token, "POST", "/api/sources", { type: "rhythm", title: "Synthetic history" });
  const sourceId = source.json.source.id as string;
  const item = await h.request(owner.token, "POST", `/api/sources/${sourceId}/items`, {
    title: "Synthetic walking",
    payload: { dow: [0, 1, 2, 3, 4, 5, 6], time: "08:30" },
  });
  const itemId = item.json.item.id as string;
  const past = addDays(today(), -2),
    instant = `${past}T12:00:00Z`;
  await h.db.prepare("UPDATE statistics_coverage SET started_at=?1 WHERE user_id=?2").bind(instant, owner.id).run();
  await h.db
    .prepare("UPDATE statistics_rhythm_item_events SET recorded_at=?1 WHERE item_id=?2")
    .bind(instant, itemId)
    .run();
  await h.db
    .prepare("UPDATE statistics_rhythm_source_events SET recorded_at=?1 WHERE source_id=?2")
    .bind(instant, sourceId)
    .run();
  const dow = new Date(`${past}T12:00:00Z`).getUTCDay();
  const key = sourceKey(sourceId, `week-${periodBounds("week", past).start}-dow-${dow}`, itemId);
  expect((await h.request(owner.token, "POST", "/api/completion/toggle", { source_key: key, done: true })).status).toBe(
    200,
  );
  await h.db.prepare("UPDATE completion_log SET completed_at=?1 WHERE source_key=?2").bind(instant, key).run();
  return { sourceId, itemId, key, path: `/api/sources/${sourceId}/items/${itemId}` };
}
/** The trigger stamps with the database clock; this puts the latest event on the test clock (see beforeAll). */
const stampLatest = (itemId: string) =>
  h.db
    .prepare(
      "UPDATE statistics_rhythm_item_events SET recorded_at=?1 WHERE id=(SELECT MAX(id) FROM statistics_rhythm_item_events WHERE item_id=?2)",
    )
    .bind(new Date().toISOString(), itemId)
    .run();
const habit = (result: any, id: string) => result.habits.find((entry: any) => entry.item_id === id);

describe("private Rhythm names in Statistics", () => {
  it("keeps the latest name after item deletion without changing historical marks or leaking to another account", async () => {
    const f = await fixture();
    await h.request(owner.token, "PATCH", f.path, { title: "Synthetic renamed walking" });
    const before = habit(await stats(), f.itemId);
    expect((await h.request(other.token, "DELETE", f.path)).status).toBe(404);
    expect((await h.request(owner.token, "DELETE", f.path)).status).toBe(200);
    expect(habit(await stats(), f.itemId)).toMatchObject({
      title: "Synthetic renamed walking",
      status: "removed",
      done: before.done,
      performed: before.performed,
    });
    expect(habit(await stats(other), f.itemId)).toBeUndefined();
    const exported = (await h.request(owner.token, "GET", "/api/auth/export")).json;
    expect(exported.statistics_rhythm_item_names.find((row: any) => row.id === f.itemId)).toMatchObject({
      title: "Synthetic renamed walking",
      user_id: owner.id,
      title_enc: null,
    });
    expect((await h.request(other.token, "GET", "/api/auth/export")).json.statistics_rhythm_item_names).toEqual([]);
  });

  it("pauses and restores the same practice while retaining marks and stopping today's prediction", async () => {
    const f = await fixture();
    const active = habit(await stats(), f.itemId);
    expect(active).toMatchObject({ status: "active", done: 1 });
    expect((await h.request(owner.token, "PATCH", f.path, { hidden: true })).status).toBe(200);
    await stampLatest(f.itemId);
    const paused = habit(await stats(), f.itemId);
    expect(paused).toMatchObject({ status: "paused", title: "Synthetic walking", done: 1 });
    expect(paused.planned).toBe(active.planned - 1);
    expect((await h.request(owner.token, "PATCH", f.path, { hidden: false })).status).toBe(200);
    await stampLatest(f.itemId);
    expect(habit(await stats(), f.itemId)).toMatchObject({ status: "active", planned: active.planned, done: 1 });
    expect(
      await h.db.prepare("SELECT source_key,done FROM completion_log WHERE source_key=?1").bind(f.key).first(),
    ).toMatchObject({ source_key: f.key, done: 1 });
  });

  it("captures names through offline delete and source cascade deletion", async () => {
    const synced = await fixture();
    const version = (await h.db
      .prepare("SELECT version FROM rhythm_sync_versions WHERE resource='item' AND id=?1")
      .bind(synced.itemId)
      .first<{ version: number }>())!.version;
    const response = await h.request(
      owner.token,
      "POST",
      "/api/rhythm/sync/push",
      {
        type: "item.delete",
        operation_id: randomUUID(),
        id: synced.itemId,
        source_id: synced.sourceId,
        base_version: version,
      },
      { "X-Rhythm-Account": owner.id },
    );
    expect(response.status).toBe(200);
    expect(habit(await stats(), synced.itemId)).toMatchObject({ title: "Synthetic walking", status: "removed" });
    const cascade = await fixture();
    expect((await h.request(owner.token, "DELETE", `/api/sources/${cascade.sourceId}`)).status).toBe(200);
    expect(habit(await stats(), cascade.itemId)).toMatchObject({
      title: "Synthetic walking",
      status: "removed",
      done: 1,
      performed: 1,
    });
    expect(
      await h.db
        .prepare("SELECT active FROM statistics_completion_state WHERE source_key=?1")
        .bind(cascade.key)
        .first(),
    ).toMatchObject({ active: 1 });
  });

  it("keeps old-owner snapshots on transfer, excludes copies, and purges only the deleted account", async () => {
    const f = await fixture();
    const statements = await prepareOwnershipTransfer(
      h.db,
      { DB: h.db, CONTENT_KEK } as Env,
      f.sourceId,
      owner.id,
      other.id,
      null,
    );
    expect(statements).not.toBeNull();
    await h.db.batch(statements!);
    expect(habit(await stats(), f.itemId)).toMatchObject({ title: "Synthetic walking" });
    await h.request(other.token, "PATCH", f.path, { title: "Synthetic recipient name" });
    await h.request(other.token, "DELETE", f.path);
    const oldExport = (await h.request(owner.token, "GET", "/api/auth/export")).json;
    const newExport = (await h.request(other.token, "GET", "/api/auth/export")).json;
    expect(oldExport.statistics_rhythm_item_names.find((row: any) => row.id === f.itemId).title).toBe(
      "Synthetic walking",
    );
    expect(newExport.statistics_rhythm_item_names.find((row: any) => row.id === f.itemId).title).toBe(
      "Synthetic recipient name",
    );
    const copySource = await fixture();
    await h.request(owner.token, "DELETE", copySource.path);
    const copyRecipient = await h.createUser("History copy recipient");
    await h.db
      .prepare("INSERT INTO source_members(source_id,user_id) VALUES(?1,?2)")
      .bind(copySource.sourceId, copyRecipient.id)
      .run();
    expect((await h.request(copyRecipient.token, "POST", `/api/sources/${copySource.sourceId}/copy`, {})).status).toBe(
      201,
    );
    expect((await h.request(copyRecipient.token, "GET", "/api/auth/export")).json.statistics_rhythm_item_names).toEqual(
      [],
    );
    expect((await h.request(owner.token, "DELETE", "/api/auth/me", {})).status).toBe(200);
    expect(
      await h.db.prepare("SELECT * FROM statistics_rhythm_item_names WHERE user_id=?1").bind(owner.id).all(),
    ).toMatchObject({ results: [] });
    expect((await h.request(other.token, "GET", "/api/auth/export")).json.statistics_rhythm_item_names).toHaveLength(1);
  });

  it("applies additively over existing encrypted items and cannot recover names already removed", async () => {
    const previous = await makeHarness({ CONTENT_KEK }, { migrationThrough: 86 });
    try {
      const user = await previous.createUser("History migration");
      const source = await previous.request(user.token, "POST", "/api/sources", {
        type: "rhythm",
        title: "Synthetic migration",
      });
      const sourceId = source.json.source.id;
      const existing = await previous.request(user.token, "POST", `/api/sources/${sourceId}/items`, {
        title: "Synthetic preserved",
        payload: { dow: [1, 3] },
      });
      const lost = await previous.request(user.token, "POST", `/api/sources/${sourceId}/items`, {
        title: "Synthetic already removed",
        payload: { dow: [2] },
      });
      const saved = await previous.db
        .prepare("SELECT * FROM source_items WHERE id=?1")
        .bind(existing.json.item.id)
        .first();
      const events = await previous.db
        .prepare("SELECT * FROM statistics_rhythm_item_events WHERE source_id=?1 ORDER BY id")
        .bind(sourceId)
        .all();
      await previous.request(user.token, "DELETE", `/api/sources/${sourceId}/items/${lost.json.item.id}`);
      await applyMigrations(previous.db, { after: 86 });
      expect(
        await previous.db.prepare("SELECT * FROM source_items WHERE id=?1").bind(existing.json.item.id).first(),
      ).toEqual(saved);
      const migratedEvents = await previous.db
        .prepare("SELECT * FROM statistics_rhythm_item_events WHERE source_id=?1 ORDER BY id")
        .bind(sourceId)
        .all();
      expect(migratedEvents.results.slice(0, events.results.length)).toEqual(events.results);
      expect(
        await previous.db.prepare("SELECT * FROM statistics_rhythm_item_names WHERE user_id=?1").bind(user.id).all(),
      ).toMatchObject({ results: [] });
      await previous.request(user.token, "DELETE", `/api/sources/${sourceId}/items/${existing.json.item.id}`);
      const exported = (await previous.request(user.token, "GET", "/api/auth/export")).json;
      expect(exported.statistics_rhythm_item_names).toHaveLength(1);
      expect(exported.statistics_rhythm_item_names[0]).toMatchObject({
        id: existing.json.item.id,
        title: "Synthetic preserved",
      });
    } finally {
      await previous.dispose();
    }
  });
});
