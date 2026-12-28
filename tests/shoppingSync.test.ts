import { afterAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { randomUUID } from "node:crypto";
import { sourceKey } from "../shared/keys";

describe("protocolo offline de Compras", () => {
  let h: Harness, user: TestUser;
  it("preserva preço/quantidade, usa conclusão por identidade e é idempotente", async () => {
    h = await makeHarness();
    user = await h.createUser("Shopping sync");
    const source = (
      await h.request(user.token, "POST", "/api/sources", { type: "shopping", title: "Mercado", category_ids: [] })
    ).json.source;
    const headers = { "X-Shopping-Account": user.id };
    expect(
      (await h.request(user.token, "POST", "/api/shopping/sync/pull", { after: 0, limit: 100 }, headers)).status,
    ).toBe(200);
    const itemId = randomUUID();
    const create = {
      type: "item.create",
      operation_id: randomUUID(),
      id: itemId,
      source_id: source.id,
      base_version: null,
      data: { title: "Arroz", kind: "item", payload: { preco: 6.5, qtde: 3 } },
    };
    const created = await h.request(user.token, "POST", "/api/shopping/sync/push", create, headers);
    expect(created.status).toBe(200);
    expect((await h.request(user.token, "POST", "/api/shopping/sync/push", create, headers)).json).toMatchObject({
      duplicate: true,
    });
    const key = sourceKey(source.id, itemId, itemId);
    const completion = await h.request(
      user.token,
      "POST",
      "/api/shopping/sync/push",
      {
        type: "completion.set",
        operation_id: randomUUID(),
        id: key,
        source_id: source.id,
        base_version: null,
        data: { source_key: key, done: true },
      },
      headers,
    );
    expect(completion.status).toBe(200);
    const pulled = await h.request(user.token, "POST", "/api/shopping/sync/pull", { after: 0, limit: 100 }, headers);
    expect(
      pulled.json.documents.find((doc: any) => doc.resource === "item" && doc.id === itemId)?.data.payload,
    ).toEqual({ preco: 6.5, qtde: 3 });
  }, 30_000);
  afterAll(async () => {
    await h?.dispose();
  });
});
