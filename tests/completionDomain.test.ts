import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { setCompletion } from "../worker/sources/completion";
import { sourceKey } from "../shared/keys";

let h: Harness, owner: TestUser, member: TestUser, outsider: TestUser;
beforeAll(async () => {
  h = await makeHarness();
  owner = await h.createUser("Completion owner");
  member = await h.createUser("Completion member");
  outsider = await h.createUser("Completion outsider");
  // Os testes marcam semanas fixas do Ritmo no passado: a conta precisa existir desde antes delas.
  await h.db
    .prepare("UPDATE users SET created_at = '2020-01-01 00:00:00' WHERE id IN (?1, ?2, ?3)")
    .bind(owner.id, member.id, outsider.id)
    .run();
});
afterAll(async () => {
  await h?.dispose();
});

async function source(type: "tasks" | "reading_list" | "rhythm") {
  const result = await h.request(owner.token, "POST", "/api/sources", { type, title: "Synthetic completion" });
  expect(result.status).toBe(201);
  const id = result.json.source.id as string;
  const item = await h.request(owner.token, "POST", `/api/sources/${id}/items`, {
    title: "Synthetic item",
    payload: {},
  });
  expect(item.status).toBe(201);
  return { id, itemId: item.json.item.id as string };
}
const mark = (who: TestUser, key: string, done: boolean) => setCompletion(h.db, who.id, { source_key: key, done });
const row = (key: string) => h.db.prepare("SELECT * FROM completion_log WHERE source_key=?1").bind(key).first();

describe("shared completion operation", () => {
  it("shares one mark between API, owner and member, retaining access errors", async () => {
    const { id, itemId } = await source("tasks"),
      key = sourceKey(id, itemId, itemId);
    await h.db.prepare("INSERT INTO source_members(source_id,user_id) VALUES(?1,?2)").bind(id, member.id).run();
    expect(
      (await h.request(owner.token, "POST", "/api/completion/toggle", { source_key: key, done: true })).json,
    ).toEqual({ source_key: key, done: true });
    expect(await mark(member, key, false)).toEqual({ ok: true, data: { source_key: key, done: false } });
    expect(await row(key)).toBeNull();
    expect(await mark(member, key, true)).toEqual({ ok: true, data: { source_key: key, done: true } });
    expect(await row(key)).toMatchObject({ user_id: member.id, scope_key: itemId, done: 1 });
    const read = await h.request(owner.token, "GET", "/api/completion");
    expect(read.json.done_keys).toContain(key);
    expect(read.json.authors[key]).toBe(member.id);
    for (const done of [false, true])
      expect(await mark(outsider, key, done)).toEqual({ ok: false, error: "not_found" });
    expect(await mark(owner, "malformed", true)).toEqual({ ok: false, error: "unknown_source" });
    expect(
      (await h.request(owner.token, "POST", "/api/completion/toggle", { source_key: "malformed", done: true })).status,
    ).toBe(422);
    expect(
      (await h.request(outsider.token, "POST", "/api/completion/toggle", { source_key: key, done: false })).status,
    ).toBe(404);
    expect(await row(key)).toMatchObject({ user_id: member.id, done: 1 });
  });

  it("rolls back the mark if clearing a reading highlight fails", async () => {
    const { id, itemId } = await source("reading_list"),
      key = sourceKey(id, itemId, itemId);
    expect(
      (await h.request(owner.token, "POST", "/api/completion/flag", { source_key: key, flag: "highlight", value: "1" }))
        .status,
    ).toBe(200);
    await h.db
      .prepare(
        "CREATE TRIGGER completion_test_failure BEFORE DELETE ON item_flags BEGIN SELECT RAISE(ABORT, 'completion_test_failure'); END",
      )
      .run();
    try {
      await expect(mark(owner, key, true)).rejects.toThrow(/completion_test_failure/);
      expect(await row(key)).toBeNull();
      expect(await h.db.prepare("SELECT value FROM item_flags WHERE source_key=?1").bind(key).first()).toEqual({
        value: "1",
      });
    } finally {
      await h.db.prepare("DROP TRIGGER completion_test_failure").run();
    }
    expect((await mark(owner, key, true)).ok).toBe(true);
    expect(await row(key)).toMatchObject({ done: 1 });
    expect(await h.db.prepare("SELECT value FROM item_flags WHERE source_key=?1").bind(key).first()).toBeNull();
  });

  it("keeps separate weeks and leaves non-reading flags and past marks intact", async () => {
    const { id, itemId } = await source("rhythm");
    const first = sourceKey(id, "week-2026-08-31-dow-1", itemId),
      second = sourceKey(id, "week-2026-09-07-dow-1", itemId);
    expect(
      (
        await h.request(owner.token, "POST", "/api/completion/flag", {
          source_key: second,
          flag: "highlight",
          value: "1",
        })
      ).status,
    ).toBe(200);
    await mark(owner, first, true);
    await mark(owner, second, true);
    await mark(owner, second, false);
    expect(await row(first)).toMatchObject({ done: 1, scope_key: "week-2026-08-31-dow-1" });
    expect(await row(second)).toBeNull();
    expect(await h.db.prepare("SELECT value FROM item_flags WHERE source_key=?1").bind(second).first()).toEqual({
      value: "1",
    });
  });
});
