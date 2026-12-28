import "fake-indexeddb/auto";
import { it, expect } from "vitest";
import { makeHarness } from "./helpers/worker";
import { openLibraryStore, type LibraryTransport } from "../src/features/reading/libraryStore";
import { applyLibraryChange, type ReadingLibrary } from "../shared/reading/library";
it("keeps local edits responsive while a network receipt is pending", async () => {
  const userId = crypto.randomUUID(),
    id = crypto.randomUUID();
  let remote: ReadingLibrary = {
    books: [],
    shelves: [],
    activities: [],
    queue: { id: userId, version: null, book_ids: [] },
  };
  let release!: () => void, entered!: () => void;
  const hold = new Promise<void>((r) => {
      release = r;
    }),
    started = new Promise<void>((r) => {
      entered = r;
    });
  let pushes = 0;
  const store = await openLibraryStore({
    userId,
    deviceId: crypto.randomUUID(),
    transport: {
      authenticate: async () => userId,
      read: async () => structuredClone(remote),
      push: async (op) => {
        if (++pushes === 1) {
          entered();
          await hold;
        }
        remote = applyLibraryChange(remote, op, userId, new Date().toISOString());
        remote.books[0].version = pushes;
        return { status: "applied", duplicate: false, version: pushes };
      },
    },
  });
  try {
    await store.sync();
    await store.write({ type: "book.create", id, data: { title: "Cadastro local", payload: {}, shelf_ids: [] } });
    const sync = store.sync();
    await started;
    try {
      await store.write({ type: "book.update", id, data: { title: "Edição durante a espera" } });
      expect((await store.snapshot()).books).toMatchObject([{ title: "Edição durante a espera" }]);
    } finally {
      release();
      await sync;
    }
    expect(await store.status()).toMatchObject({ pending: 0, blocked: 0 });
    expect(remote.books).toMatchObject([{ title: "Edição durante a espera" }]);
  } finally {
    release();
    await store.close();
  }
});
it("persists source-free books and ordered activity offline across reopening, including a lost receipt", async () => {
  const h = await makeHarness();
  try {
    const user = await h.createUser("Acervo offline sintético");
    let lose = false;
    const transport: LibraryTransport = {
      authenticate: async () => user.id,
      read: async () => (await h.request(user.token, "GET", "/api/reading/library")).json,
      push: async (op) => {
        const r = await h.request(user.token, "POST", "/api/reading/library/operations", op);
        expect(r.status).toBe(200);
        if (lose) {
          lose = false;
          throw new Error("lost_receipt");
        }
        return r.json;
      },
    };
    const options = { userId: user.id, deviceId: crypto.randomUUID(), transport };
    let store = await openLibraryStore(options);
    await store.sync();
    const id = crypto.randomUUID();
    await store.write({
      type: "book.create",
      id,
      data: { title: "Livro offline", payload: { reading_tags: ["Literatura"] }, shelf_ids: [] },
    });
    await store.write({ type: "activity.start", id, data: { track_id: crypto.randomUUID() } });
    await store.write({ type: "activity.today", id, data: { local_date: "2026-10-03", page: 44 } });
    await store.write({ type: "activity.finish", id, data: {} });
    expect((await store.snapshot()).activities[0].tracks[0].status).toBe("finished");
    await store.close();
    store = await openLibraryStore(options);
    lose = true;
    await expect(store.sync()).rejects.toThrow("lost_receipt");
    await store.sync();
    expect(await store.status()).toMatchObject({ pending: 0, blocked: 0 });
    const saved = await store.snapshot();
    expect(saved.books).toHaveLength(1);
    expect(saved.activities[0].tracks[0]).toMatchObject({
      status: "finished",
      progress_page: 44,
      days: [{ local_date: "2026-10-03" }],
    });
    expect((await h.request(user.token, "GET", "/api/sources")).json.sources).toEqual([]);
    await store.write({ type: "book.update", id, data: { title: "Minha edição" } });
    await h.request(user.token, "POST", "/api/reading/library/operations", {
      type: "book.update",
      id,
      operation_id: crypto.randomUUID(),
      base_version: saved.books[0].version,
      data: { title: "Outra aba" },
    });
    await store.sync();
    expect(await store.status()).toMatchObject({ blocked: 1 });
    const pending = await store.pending(),
      review = await store.reviewRecovery(pending[0].operationId);
    await store.resolve({ operationId: pending[0].operationId, resolution: { token: review.token, choice: "local" } });
    await store.sync();
    expect((await store.snapshot()).books[0].title).toBe("Minha edição");
    await store.close();
  } finally {
    await h.dispose();
  }
}, 120000);
