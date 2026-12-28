import { afterAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { randomUUID } from "node:crypto";
import { sourceKey } from "../shared/keys";

describe("Workout offline protocol", () => {
  let h: Harness, user: TestUser;
  it("preserves session, completion by date, per-set flags and idempotent retry", async () => {
    h = await makeHarness();
    user = await h.createUser("Workout sync");
    const source = (
      await h.request(user.token, "POST", "/api/sources", {
        type: "workout",
        title: "Treino",
        config: { mode: "sequence", modality: "gym" },
        category_ids: [],
      })
    ).json.source;
    const headers = { "X-Workout-Account": user.id };
    expect(
      (await h.request(user.token, "POST", "/api/workout/sync/pull", { after: 0, limit: 100 }, headers)).status,
    ).toBe(200);
    const itemId = randomUUID();
    const create = {
      type: "item.create",
      operation_id: randomUUID(),
      id: itemId,
      source_id: source.id,
      base_version: null,
      data: {
        title: "Força",
        kind: "workout",
        payload: { entries: [{ id: "supino", name: "Supino", sets: 3, load: 20 }] },
      },
    };
    expect((await h.request(user.token, "POST", "/api/workout/sync/push", create, headers)).status).toBe(200);
    expect((await h.request(user.token, "POST", "/api/workout/sync/push", create, headers)).json).toMatchObject({
      duplicate: true,
    });
    const key = sourceKey(source.id, "2026-09-13", "A:supino:s0");
    const completion = {
      type: "completion.set",
      operation_id: randomUUID(),
      id: key,
      source_id: source.id,
      base_version: null,
      data: { source_key: key, done: true },
    };
    expect((await h.request(user.token, "POST", "/api/workout/sync/push", completion, headers)).status).toBe(200);
    const flag = {
      type: "flag.set",
      operation_id: randomUUID(),
      id: `${key}|load`,
      source_id: source.id,
      base_version: null,
      data: { source_key: key, flag: "load", value: "42" },
    };
    expect((await h.request(user.token, "POST", "/api/workout/sync/push", flag, headers)).status).toBe(200);
    const pulled = await h.request(user.token, "POST", "/api/workout/sync/pull", { after: 0, limit: 100 }, headers);
    expect(
      pulled.json.documents.find((doc: any) => doc.resource === "item" && doc.id === itemId)?.data.payload,
    ).toEqual({ entries: [{ id: "supino", name: "Supino", sets: 3, load: 20 }] });
    expect(
      pulled.json.documents.some((doc: any) => doc.resource === "completion" && doc.id === key && !doc.deleted),
    ).toBe(true);
    expect(
      pulled.json.documents.some(
        (doc: any) => doc.resource === "flag" && doc.id === `${key}|load` && doc.data.value === "42",
      ),
    ).toBe(true);
  }, 30_000);
  it("flag.set does not write over the key of another account's source", async () => {
    const victim = await h.createUser("Workout vítima"),
      attacker = await h.createUser("Workout atacante");
    const create = (u: TestUser) =>
      h.request(u.token, "POST", "/api/sources", {
        type: "workout",
        title: "Treino",
        config: { mode: "sequence", modality: "gym" },
        category_ids: [],
      });
    const victimSource = (await create(victim)).json.source,
      attackerSource = (await create(attacker)).json.source;
    const victimKey = sourceKey(victimSource.id, "2026-09-13", "A:supino:s0");
    const own = {
      type: "flag.set",
      operation_id: randomUUID(),
      id: `${victimKey}|load`,
      source_id: victimSource.id,
      base_version: null,
      data: { source_key: victimKey, flag: "load", value: "42" },
    };
    expect(
      (await h.request(victim.token, "POST", "/api/workout/sync/push", own, { "X-Workout-Account": victim.id })).status,
    ).toBe(200);
    const attackerKey = sourceKey(attackerSource.id, "2026-09-13", "A:supino:s0");
    const forged = [
      { id: `${victimKey}|load`, data: { source_key: victimKey, flag: "load", value: "999" } },
      { id: `${attackerKey}|load`, data: { source_key: victimKey, flag: "load", value: "999" } },
    ];
    for (const { id, data } of forged) {
      const push = {
        type: "flag.set",
        operation_id: randomUUID(),
        id,
        source_id: attackerSource.id,
        base_version: null,
        data,
      };
      expect(
        (await h.request(attacker.token, "POST", "/api/workout/sync/push", push, { "X-Workout-Account": attacker.id }))
          .status,
      ).toBe(400);
    }
    const row = await h.db
      .prepare("SELECT user_id, source_id, value FROM item_flags WHERE source_key=?1 AND flag='load'")
      .bind(victimKey)
      .first<{ user_id: string; source_id: string; value: string }>();
    expect(row).toEqual({ user_id: victim.id, source_id: victimSource.id, value: "42" });
  }, 30_000);
  afterAll(async () => {
    await h?.dispose();
  });
});
