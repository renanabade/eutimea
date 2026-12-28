import { afterAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { randomUUID } from "node:crypto";

describe("dedicated protocol for the daily List", () => {
  let h: Harness, user: TestUser;
  it("is idempotent, detects conflicts and does not accept a key outside the daily contract", async () => {
    h = await makeHarness();
    user = await h.createUser("Lista sync");
    const source = (
      await h.request(user.token, "POST", "/api/sources", { type: "list", title: "Lista", category_ids: [] })
    ).json.source;
    const headers = { "X-List-Account": user.id };
    const first = await h.request(user.token, "POST", "/api/list/sync/pull", { after: 0, limit: 100 }, headers);
    expect(first.status).toBe(200);
    const itemId = randomUUID();
    const create = {
      type: "item.create",
      operation_id: randomUUID(),
      id: itemId,
      source_id: source.id,
      base_version: null,
      data: { title: "Item compartilhado", kind: "task", payload: {} },
    };
    const created = await h.request(user.token, "POST", "/api/list/sync/push", create, headers);
    expect(created.status).toBe(200);
    const replay = await h.request(user.token, "POST", "/api/list/sync/push", create, headers);
    expect(replay.json).toMatchObject({ status: "applied", duplicate: true, operation_id: create.operation_id });
    const pulled = await h.request(user.token, "POST", "/api/list/sync/pull", { after: 0, limit: 100 }, headers);
    const item = pulled.json.documents.find((doc: any) => doc.resource === "item" && doc.id === itemId);
    expect(item?.version).toBeGreaterThan(0);
    const stale = {
      type: "item.update",
      operation_id: randomUUID(),
      id: itemId,
      source_id: source.id,
      base_version: item.version,
      data: { title: "Primeira edição" },
    };
    expect((await h.request(user.token, "POST", "/api/list/sync/push", stale, headers)).status).toBe(200);
    const conflict = await h.request(
      user.token,
      "POST",
      "/api/list/sync/push",
      { ...stale, operation_id: randomUUID(), data: { title: "Edição concorrente" } },
      headers,
    );
    expect(conflict.json.status).toBe("conflict");
    const badKey = `${source.id}|identity|${itemId}`;
    const invalid = await h.request(
      user.token,
      "POST",
      "/api/list/sync/push",
      {
        type: "completion.set",
        operation_id: randomUUID(),
        id: badKey,
        source_id: source.id,
        base_version: null,
        data: { source_key: badKey, done: true },
      },
      headers,
    );
    expect(invalid.status).toBe(400);
  }, 30_000);
  afterAll(async () => {
    await h?.dispose();
  });
});
