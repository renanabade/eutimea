import { afterAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
import { randomUUID } from "node:crypto";

describe("protocolo offline de Nota simples", () => {
  let h: Harness;
  it("preserva texto, retry e conflito recuperável sem compartilhar o Caderno", async () => {
    h = await makeHarness();
    const user = await h.createUser("Note sync");
    const created = await h.request(user.token, "POST", "/api/sources", { type: "note", title: "Nota", config: {} });
    expect(created.status).toBe(201);
    const sourceId = created.json.source.id as string;
    const headers = { "X-Note-Account": user.id };
    const pull = await h.request(user.token, "POST", "/api/note/sync/pull", { after: 0, limit: 100 }, headers);
    expect(pull.status, JSON.stringify(pull.json)).toBe(200);
    const sourceDoc = pull.json.documents.find((doc: any) => doc.resource === "source" && doc.id === sourceId);
    const itemId = randomUUID();
    const create = {
      type: "item.create",
      operation_id: randomUUID(),
      id: itemId,
      source_id: sourceId,
      base_version: null,
      data: { title: "Primeira linha", kind: "note", payload: { body: "Primeira linha\nTexto preservado" } },
    };
    const createdItem = await h.request(user.token, "POST", "/api/note/sync/push", create, headers);
    expect(createdItem.json).toMatchObject({ status: "applied" });
    expect((await h.request(user.token, "POST", "/api/note/sync/push", create, headers)).json).toMatchObject({
      duplicate: true,
    });
    const update = {
      type: "item.update",
      operation_id: randomUUID(),
      id: itemId,
      source_id: sourceId,
      base_version: createdItem.json.version,
      data: { title: "Alterada", payload: { body: "Versão local" } },
    };
    expect((await h.request(user.token, "POST", "/api/note/sync/push", update, headers)).json).toMatchObject({
      status: "applied",
    });
    const stale = await h.request(
      user.token,
      "POST",
      "/api/note/sync/push",
      { ...update, operation_id: randomUUID(), data: { title: "Outra versão", payload: { body: "Conflito" } } },
      headers,
    );
    expect(stale.json).toMatchObject({ status: "conflict", current: { resource: "item", id: itemId } });
    const rename = {
      type: "source.update",
      operation_id: randomUUID(),
      id: sourceId,
      source_id: sourceId,
      base_version: sourceDoc.data.config_version,
      data: { title: "Nota pessoal" },
    };
    expect((await h.request(user.token, "POST", "/api/note/sync/push", rename, headers)).json).toMatchObject({
      status: "applied",
    });
    const final = await h.request(user.token, "POST", "/api/note/sync/pull", { after: 0, limit: 100 }, headers);
    expect(
      final.json.documents.find((doc: any) => doc.resource === "item" && doc.id === itemId)?.data.payload.body,
    ).toBe("Versão local");
  }, 30_000);
  afterAll(async () => {
    await h?.dispose();
  });
});
