// tests/todayPriorities.test.ts: priorities of the day (shared/todayPriorities.ts, CONTRACTS §18).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { makeHarness, type Harness } from "./helpers/worker";
import { sourceKey } from "../shared/keys";

describe("priorities of the day", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness();
  });
  afterAll(async () => {
    await h.dispose();
  });

  async function task(userId: string) {
    const sourceId = randomUUID(),
      itemId = randomUUID();
    await h.db
      .prepare(
        "INSERT INTO sources (id, user_id, type, title, config_json, position) VALUES (?1, ?2, 'tasks', 'Fonte', '{}', 0)",
      )
      .bind(sourceId, userId)
      .run();
    await h.db
      .prepare(
        "INSERT INTO source_items (id, source_id, user_id, title, payload_json, position) VALUES (?1, ?2, ?3, 'Item', '{}', 0)",
      )
      .bind(itemId, sourceId, userId)
      .run();
    return sourceKey(sourceId, itemId, itemId);
  }
  const put = (token: string, body: unknown) => h.request(token, "PUT", "/api/today-priorities", body);
  const get = async (token: string, date: string) =>
    (await h.request(token, "GET", `/api/today-priorities?date=${date}`)).json;

  it("keeps up to 3 keys per day, completing nothing, and the newest choice wins", async () => {
    const user = await h.createUser("Pessoa sintética");
    const [a, b, c, d] = [await task(user.id), await task(user.id), await task(user.id), await task(user.id)];
    expect(await get(user.token, "2026-11-04")).toEqual({ date: "2026-11-04", keys: [], client_updated_at: 0 });
    expect((await put(user.token, { date: "2026-11-04", keys: [a, b, c], client_updated_at: 200 })).json.keys).toEqual([
      a,
      b,
      c,
    ]);
    expect((await put(user.token, { date: "2026-11-04", keys: [a, b, c, d], client_updated_at: 300 })).status).toBe(
      400,
    );
    expect((await put(user.token, { date: "2026-11-04", keys: [a, a], client_updated_at: 300 })).status).toBe(400);
    // An old choice that arrives later (offline queue from another device) does not undo the new one.
    expect((await put(user.token, { date: "2026-11-04", keys: [d], client_updated_at: 100 })).json).toMatchObject({
      keys: [a, b, c],
      client_updated_at: 200,
    });
    expect((await put(user.token, { date: "2026-11-04", keys: [d], client_updated_at: 400 })).json.keys).toEqual([d]);
    expect(await get(user.token, "2026-11-05")).toMatchObject({ keys: [] });
    expect(
      (await h.db
        .prepare("SELECT COUNT(*) AS n FROM completion_log WHERE user_id = ?1")
        .bind(user.id)
        .first<{ n: number }>())!.n,
    ).toBe(0);
  });

  it("does not accept another account's item and does not show one account's choices to another", async () => {
    const owner = await h.createUser("Pessoa sintética");
    const other = await h.createUser("Outra pessoa");
    const key = await task(owner.id);
    expect((await put(other.token, { date: "2026-11-04", keys: [key], client_updated_at: 1 })).status).toBe(404);
    expect((await put(owner.token, { date: "2026-11-04", keys: [key], client_updated_at: 1 })).status).toBe(200);
    expect(await get(other.token, "2026-11-04")).toMatchObject({ keys: [] });
    expect((await h.request("", "GET", "/api/today-priorities?date=2026-11-04")).status).toBe(401);
  });
});
