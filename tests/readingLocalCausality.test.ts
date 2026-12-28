import "fake-indexeddb/auto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
import { openReadingLocal } from "../src/features/reading/local/store";
import type { ReadingSyncTransport } from "../src/features/reading/local/transport";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});
async function setup() {
  const user = await h.createUser("Leitura offline sintética");
  const source = (await h.request(user.token, "POST", "/api/sources", { type: "reading_list", title: "Acervo" })).json
    .source;
  const transport: ReadingSyncTransport = {
    authenticate: async () => user.id,
    pull: async (query) => {
      const r = await h.request(user.token, "POST", "/api/reading/sync/pull", query);
      expect(r.status).toBe(200);
      return r.json;
    },
    push: async (change) => {
      const r = await h.request(user.token, "POST", "/api/reading/sync/push", change);
      expect(r.status).toBe(200);
      return r.json;
    },
  };
  const options = { userId: user.id, deviceId: crypto.randomUUID(), transport };
  const store = await openReadingLocal(options);
  await store.sync();
  return { user, source, store, options };
}
describe("reading offline causal operations", () => {
  it("reopens an encrypted outbox and syncs book → start → daily progress → finish without self-conflicts", async () => {
    const { source, store, options } = await setup();
    const itemId = crypto.randomUUID(),
      trackId = crypto.randomUUID();
    await store.write({
      type: "item.create",
      source_id: source.id,
      id: itemId,
      data: { title: "Livro offline", payload: { reading_tags: ["Literatura"] } },
    });
    await store.write({
      type: "track.create",
      source_id: source.id,
      id: trackId,
      data: { item_id: itemId, status: "reading" },
    });
    await store.write({
      type: "daily.set",
      source_id: source.id,
      id: `${trackId}|2026-10-03`,
      data: { track_id: trackId, local_date: "2026-10-03", page: 100 },
    });
    await store.write({ type: "track.update", source_id: source.id, id: trackId, data: { finish: true } });
    await store.close();
    const reopened = await openReadingLocal(options);
    try {
      await reopened.sync();
      expect(await reopened.status()).toMatchObject({ pending: 0, blocked: 0 });
      expect(await reopened.tracks("", "2026-10-03")).toMatchObject([
        { id: trackId, status: "finished", today: true, progress_page: 100, daily_entries: 1 },
      ]);
      expect(await reopened.tracks("", "2026-10-04")).toMatchObject([{ today: false, daily_entries: 1 }]);
      expect((await reopened.sources())[0].items).toMatchObject([
        { id: itemId, payload: { reading_tags: ["Literatura"] } },
      ]);
    } finally {
      await reopened.close();
    }
  });
  it("keeps a genuine remote conflict instead of silently rebasing an unrelated edit", async () => {
    const { user, source, store } = await setup();
    try {
      const item = (await h.request(user.token, "POST", `/api/sources/${source.id}/items`, { title: "Livro" })).json
        .item;
      const track = (
        await h.request(user.token, "POST", `/api/reading/items/${item.id}/tracks`, {
          source_id: source.id,
          status: "reading",
        })
      ).json.track;
      await store.sync();
      await store.write({ type: "track.update", source_id: source.id, id: track.id, data: { page: 20 } });
      await h.request(user.token, "PATCH", `/api/reading/tracks/${track.id}`, { page: 90 });
      await store.sync();
      expect(await store.status()).toMatchObject({ blocked: 1 });
      expect((await h.request(user.token, "GET", "/api/reading/tracks")).json.tracks).toMatchObject([
        { progress_page: 90 },
      ]);
    } finally {
      await store.close();
    }
  });
});
