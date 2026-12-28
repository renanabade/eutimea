import { afterAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { randomUUID } from "node:crypto";
import { sourceKey } from "../shared/keys";

describe("Readings offline protocol", () => {
  let h: Harness, user: TestUser;
  it("preserves book, completion and reading-now state with idempotent retry", async () => {
    h = await makeHarness();
    user = await h.createUser("Reading sync");
    const source = (
      await h.request(user.token, "POST", "/api/sources", { type: "reading_list", title: "Estante", category_ids: [] })
    ).json.source;
    const headers = { "X-Reading-Account": user.id };
    expect(
      (await h.request(user.token, "POST", "/api/reading/sync/pull", { after: 0, limit: 100 }, headers)).status,
    ).toBe(200);
    const itemId = randomUUID();
    const create = {
      type: "item.create",
      operation_id: randomUUID(),
      id: itemId,
      source_id: source.id,
      base_version: null,
      data: { title: "Sapiens", kind: "book", payload: { author: "Yuval Harari", module: "História", moduleNum: 1 } },
    };
    const created = await h.request(user.token, "POST", "/api/reading/sync/push", create, headers);
    expect(created.status).toBe(200);
    expect((await h.request(user.token, "POST", "/api/reading/sync/push", create, headers)).json).toMatchObject({
      duplicate: true,
    });
    const key = sourceKey(source.id, itemId, itemId);
    const flag = {
      type: "flag.set",
      operation_id: randomUUID(),
      id: key,
      source_id: source.id,
      base_version: null,
      data: { source_key: key, flag: "highlight", value: "1" },
    };
    expect((await h.request(user.token, "POST", "/api/reading/sync/push", flag, headers)).status).toBe(200);
    const completion = {
      type: "completion.set",
      operation_id: randomUUID(),
      id: key,
      source_id: source.id,
      base_version: null,
      data: { source_key: key, done: true },
    };
    expect((await h.request(user.token, "POST", "/api/reading/sync/push", completion, headers)).status).toBe(200);
    const pulled = await h.request(user.token, "POST", "/api/reading/sync/pull", { after: 0, limit: 100 }, headers);
    expect(
      pulled.json.documents.find((doc: any) => doc.resource === "item" && doc.id === itemId)?.data.payload,
    ).toEqual({ author: "Yuval Harari", module: "História", moduleNum: 1 });
    expect(
      pulled.json.documents.some((doc: any) => doc.resource === "completion" && doc.id === key && !doc.deleted),
    ).toBe(true);
    expect(pulled.json.documents.some((doc: any) => doc.resource === "flag" && doc.id === key && doc.deleted)).toBe(
      true,
    );
  }, 30_000);
  it('track queue, "I read today" and progress with idempotent receipts', async () => {
    const source = (
      await h.request(user.token, "POST", "/api/sources", { type: "reading_list", title: "Offline", category_ids: [] })
    ).json.source;
    const item = (
      await h.request(user.token, "POST", `/api/sources/${source.id}/items`, { title: "Duna", kind: "book" })
    ).json.item;
    const headers = { "X-Reading-Account": user.id },
      trackId = randomUUID();
    const create = {
      type: "track.create",
      operation_id: randomUUID(),
      id: trackId,
      source_id: source.id,
      base_version: null,
      data: { item_id: item.id, status: "reading" },
    };
    const created = await h.request(user.token, "POST", "/api/reading/sync/push", create, headers);
    expect(created.status).toBe(200);
    expect((await h.request(user.token, "POST", "/api/reading/sync/push", create, headers)).json).toMatchObject({
      duplicate: true,
    });
    const today = {
      type: "daily.set",
      operation_id: randomUUID(),
      id: `${trackId}|2026-09-15`,
      source_id: source.id,
      base_version: null,
      data: { track_id: trackId, local_date: "2026-09-15", page: 42, percent: 21 },
    };
    const firstToday = await h.request(user.token, "POST", "/api/reading/sync/push", today, headers);
    expect(firstToday.status).toBe(200);
    const retryWithoutProgress = {
      type: "daily.set",
      operation_id: randomUUID(),
      id: today.id,
      source_id: source.id,
      base_version: firstToday.json.version,
      data: { track_id: trackId, local_date: "2026-09-15" },
    };
    expect((await h.request(user.token, "POST", "/api/reading/sync/push", retryWithoutProgress, headers)).status).toBe(
      200,
    );
    const pulled = await h.request(user.token, "POST", "/api/reading/sync/pull", { after: 0, limit: 100 }, headers);
    expect(pulled.json.documents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          resource: "track",
          id: trackId,
          data: expect.objectContaining({ progress_page: 42, progress_percent: 21 }),
        }),
        expect.objectContaining({
          resource: "daily",
          id: `${trackId}|2026-09-15`,
          data: expect.objectContaining({ page: 42, percent: 21 }),
        }),
      ]),
    );
  }, 30_000);
  it("syncs categories and shelf links without moving the canonical book or its legacy history", async () => {
    const original = (
      await h.request(user.token, "POST", "/api/sources", {
        type: "reading_list",
        title: "Original",
        category_ids: [],
        config: { shelves: [{ id: "literature", label: "Literatura" }] },
      })
    ).json.source;
    const shelf = (
      await h.request(user.token, "POST", "/api/sources", {
        type: "reading_list",
        title: "Outra estante",
        category_ids: [],
      })
    ).json.source;
    const item = (
      await h.request(user.token, "POST", `/api/sources/${original.id}/items`, {
        title: "Livro preservado",
        payload: { author: "Autoria", shelves: ["literature"], module: "Módulo antigo", moduleNum: 7 },
      })
    ).json.item;
    const key = sourceKey(original.id, item.id, item.id);
    await h.request(user.token, "POST", "/api/completion/toggle", { source_key: key, done: true });
    const docs = (await h.request(user.token, "POST", "/api/reading/sync/pull", { after: 0, limit: 100 })).json
      .documents;
    const edit = {
      type: "item.update",
      operation_id: randomUUID(),
      id: item.id,
      source_id: original.id,
      base_version: docs.find((d: any) => d.resource === "item" && d.id === item.id).version,
      data: { payload: { ...item.payload, reading_tags: ["Faculdade", "Literatura"] } },
    };
    expect((await h.request(user.token, "POST", "/api/reading/sync/push", edit)).status).toBe(200);
    const link = {
      type: "source.update",
      operation_id: randomUUID(),
      id: shelf.id,
      source_id: shelf.id,
      base_version: docs.find((d: any) => d.resource === "source" && d.id === shelf.id).version,
      data: { config: { ...shelf.config, reading_refs: [item.id], reading_queue: [item.id] } },
    };
    expect((await h.request(user.token, "POST", "/api/reading/sync/push", link)).status).toBe(200);
    const sources = (await h.request(user.token, "GET", "/api/sources?include_retired=1")).json.sources;
    expect(sources.find((s: any) => s.id === original.id).items).toEqual([
      expect.objectContaining({
        id: item.id,
        source_id: original.id,
        payload: { ...item.payload, reading_tags: ["Faculdade", "Literatura"] },
      }),
    ]);
    expect(sources.find((s: any) => s.id === shelf.id)).toMatchObject({
      items: [],
      config: { reading_refs: [item.id], reading_queue: [item.id] },
    });
    expect((await h.request(user.token, "GET", "/api/completion")).json.done_keys).toContain(key);
    expect((await h.request(user.token, "POST", "/api/reading/sync/push", link)).json).toMatchObject({
      duplicate: true,
    });
  });
  afterAll(async () => {
    await h?.dispose();
  });
});
