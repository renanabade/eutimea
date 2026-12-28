import { afterAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { randomUUID } from "node:crypto";
import { sourceKey } from "../shared/keys";
import { occurrenceKey } from "../shared/occurrence";

describe("Home/Cycle offline protocol", () => {
  let h: Harness, user: TestUser;
  it("preserves recurrence, check by date and accepts the same send without duplicating", async () => {
    h = await makeHarness();
    user = await h.createUser("Cycle sync");
    const source = (
      await h.request(user.token, "POST", "/api/sources", {
        type: "cycle",
        title: "Casa",
        config: { cycle_weeks: 4 },
        category_ids: [],
      })
    ).json.source;
    const headers = { "X-Cycle-Account": user.id };
    expect(
      (await h.request(user.token, "POST", "/api/cycle/sync/pull", { after: 0, limit: 100 }, headers)).status,
    ).toBe(200);
    const itemId = randomUUID();
    const create = {
      type: "item.create",
      operation_id: randomUUID(),
      id: itemId,
      source_id: source.id,
      base_version: null,
      data: { title: "Louça", kind: "item", payload: { freq: "quinzenal", dow: [1, 3], cycle: [1, 3] } },
    };
    expect((await h.request(user.token, "POST", "/api/cycle/sync/push", create, headers)).status).toBe(200);
    expect((await h.request(user.token, "POST", "/api/cycle/sync/push", create, headers)).json).toMatchObject({
      duplicate: true,
    });
    const key = sourceKey(source.id, occurrenceKey("date", { date: new Date(2026, 0, 7) }), itemId);
    const completion = {
      type: "completion.set",
      operation_id: randomUUID(),
      id: key,
      source_id: source.id,
      base_version: null,
      data: { source_key: key, done: true },
    };
    expect((await h.request(user.token, "POST", "/api/cycle/sync/push", completion, headers)).status).toBe(200);
    const pulled = await h.request(user.token, "POST", "/api/cycle/sync/pull", { after: 0, limit: 100 }, headers);
    expect(
      pulled.json.documents.find((doc: any) => doc.resource === "item" && doc.id === itemId)?.data.payload,
    ).toEqual({ freq: "quinzenal", dow: [1, 3], cycle: [1, 3] });
    expect(pulled.json.documents.some((doc: any) => doc.resource === "completion" && doc.id === key)).toBe(true);
  }, 30_000);
  afterAll(async () => {
    await h?.dispose();
  });
});
