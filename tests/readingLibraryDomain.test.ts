import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
import { capability } from "../worker/assistant/catalog";
import type { Env } from "../worker/env";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});
const operation = (type: string, id: string, data?: unknown, version: number | null = null) => ({
  type,
  id,
  data,
  base_version: version,
  operation_id: crypto.randomUUID(),
});
describe("Leitura is an independent domain", () => {
  it("uses the same independent operations in the Assistant and reads deletion receipts", async () => {
    const user = await h.createUser("Assistente do acervo sintético"),
      id = crypto.randomUUID();
    const context = {
      env: { DB: h.db, APP_ENV: "test" } as Env,
      userId: user.id,
      effectId: crypto.randomUUID(),
      timezone: "America/Bahia",
    };
    expect(capability("create_reading_list")).toBeUndefined();
    expect(
      await capability("reading_book_create")!.execute(
        { type: "book.create", id, base_version: null, data: { title: "Livro via Assistente" } },
        context,
      ),
    ).toMatchObject({ status: "applied", id, resource: "book" });
    const snapshot = (await capability("reading_read")!.execute({}, context)) as any;
    expect(snapshot.documents).toEqual(
      expect.arrayContaining([expect.objectContaining({ resource: "book", id, deleted: false })]),
    );
    expect((await h.request(user.token, "GET", "/api/sources")).json.sources).toEqual([]);
    expect(
      await capability("reading_book_delete")!.execute(
        { type: "book.delete", id, base_version: 1 },
        { ...context, effectId: crypto.randomUUID() },
      ),
    ).toMatchObject({ status: "applied" });
    const deleted = (await capability("reading_read")!.execute({}, context)) as any;
    expect(deleted.books).toEqual([]);
    expect(deleted.documents).toEqual(
      expect.arrayContaining([expect.objectContaining({ resource: "book", id, deleted: true })]),
    );
  });
  it("applies concurrent copies of the same receipt only once", async () => {
    const user = await h.createUser("Concorrência sintética"),
      id = crypto.randomUUID();
    const create = operation("book.create", id, { title: "Um único livro" });
    const results = await Promise.all([
      h.request(user.token, "POST", "/api/reading/library/operations", create),
      h.request(user.token, "POST", "/api/reading/library/operations", create),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(results.map((r) => r.json.status)).toEqual(["applied", "applied"]);
    expect((await h.request(user.token, "GET", "/api/reading/library")).json.books).toHaveLength(1);
    expect(
      (
        await h.db
          .prepare("SELECT count(*) AS n FROM reading_library_receipts WHERE user_id=?1")
          .bind(user.id)
          .first<{ n: number }>()
      )?.n,
    ).toBe(1);
  });
  it("creates books, shelves and personal activity without creating a source", async () => {
    const user = await h.createUser("Acervo independente sintético");
    const before = (await h.request(user.token, "GET", "/api/sources?include_retired=1")).json.sources.length;
    const id = crypto.randomUUID();
    const create = operation("book.create", id, {
      title: "Livro independente",
      payload: { author: "Autoria sintética", reading_tags: ["Literatura", "Faculdade"] },
      shelf_ids: [],
    });
    expect((await h.request(user.token, "POST", "/api/reading/library/operations", create)).status).toBe(200);
    expect((await h.request(user.token, "POST", "/api/reading/library/operations", create)).json.duplicate).toBe(true);
    const snapshot = (await h.request(user.token, "GET", "/api/reading/library")).json;
    expect(snapshot.books).toMatchObject([{ id, title: "Livro independente", shelf_ids: [] }]);
    expect((await h.request(user.token, "GET", "/api/sources?include_retired=1")).json.sources).toHaveLength(before);
    const shelf = crypto.randomUUID();
    expect(
      (
        await h.request(
          user.token,
          "POST",
          "/api/reading/library/operations",
          operation("shelf.create", shelf, { title: "Faculdade", area_ids: [] }),
        )
      ).status,
    ).toBe(200);
    const book = snapshot.books[0];
    expect(
      (
        await h.request(
          user.token,
          "POST",
          "/api/reading/library/operations",
          operation("book.update", id, { shelf_ids: [shelf] }, book.version),
        )
      ).status,
    ).toBe(200);
    let result = await h.request(
      user.token,
      "POST",
      "/api/reading/library/operations",
      operation("activity.start", id, { track_id: crypto.randomUUID() }),
    );
    expect(result.status).toBe(200);
    result = await h.request(
      user.token,
      "POST",
      "/api/reading/library/operations",
      operation("activity.today", id, { local_date: "2026-10-03" }, result.json.version),
    );
    expect(result.status).toBe(200);
    expect(
      (
        await h.request(
          user.token,
          "POST",
          "/api/reading/library/operations",
          operation("activity.finish", id, {}, result.json.version),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await h.request(
          user.token,
          "POST",
          "/api/reading/library/operations",
          operation("shelf.delete", shelf, undefined, 1),
        )
      ).status,
    ).toBe(200);
    const final = (await h.request(user.token, "GET", "/api/reading/library")).json;
    expect(final.books).toMatchObject([{ id, shelf_ids: [] }]);
    expect(final.activities[0].tracks[0]).toMatchObject({ status: "finished", days: [{ local_date: "2026-10-03" }] });
    expect((await h.request(user.token, "GET", "/api/sources?include_retired=1")).json.sources).toHaveLength(before);
  });
  it("preserves old book identity, payload and progress while old clients remain writable", async () => {
    const user = await h.createUser("Migração sintética");
    const source = (
      await h.request(user.token, "POST", "/api/sources", {
        type: "reading_list",
        title: "Livros 2026",
        config: { shelves: [{ id: "lit", label: "Literatura" }] },
      })
    ).json.source;
    const item = (
      await h.request(user.token, "POST", `/api/sources/${source.id}/items`, {
        title: "Livro antigo",
        payload: { shelves: ["lit"], author: "Autoria", module: "Semestre" },
      })
    ).json.item;
    const track = (
      await h.request(user.token, "POST", `/api/reading/items/${item.id}/tracks`, {
        source_id: source.id,
        status: "reading",
      })
    ).json.track;
    await h.request(user.token, "PATCH", `/api/reading/tracks/${track.id}`, { page: 50 });
    const snapshot = (await h.request(user.token, "GET", "/api/reading/library")).json;
    expect(snapshot.books).toMatchObject([
      {
        id: item.id,
        title: "Livro antigo",
        payload: { author: "Autoria", module: "Semestre", reading_tags: ["Literatura"] },
      },
    ]);
    expect(snapshot.activities[0].tracks[0]).toMatchObject({ id: track.id, progress_page: 50 });
    await h.request(
      user.token,
      "POST",
      "/api/reading/library/operations",
      operation("book.update", item.id, { title: "Título atualizado" }, snapshot.books[0].version),
    );
    const old = (await h.request(user.token, "GET", "/api/sources?include_retired=1")).json.sources.find(
      (s: any) => s.id === source.id,
    );
    expect(old.items[0].title).toBe("Título atualizado");
    await h.request(user.token, "PATCH", `/api/sources/${source.id}/items/${item.id}`, {
      title: "Edição cliente antigo",
    });
    expect((await h.request(user.token, "GET", "/api/reading/library")).json.books[0].title).toBe(
      "Edição cliente antigo",
    );
  });
  it("keeps personal histories isolated and refuses a stale overwrite", async () => {
    const owner = await h.createUser("Dona sintética"),
      stranger = await h.createUser("Outra sintética");
    const id = crypto.randomUUID();
    await h.request(
      owner.token,
      "POST",
      "/api/reading/library/operations",
      operation("book.create", id, { title: "Privado" }),
    );
    expect((await h.request(stranger.token, "GET", "/api/reading/library")).json.books).toEqual([]);
    expect(
      (
        await h.request(
          stranger.token,
          "POST",
          "/api/reading/library/operations",
          operation("activity.start", id, { track_id: crypto.randomUUID() }),
        )
      ).status,
    ).toBe(404);
    await h.request(
      owner.token,
      "POST",
      "/api/reading/library/operations",
      operation("book.update", id, { title: "Novo" }, 1),
    );
    const stale = await h.request(
      owner.token,
      "POST",
      "/api/reading/library/operations",
      operation("book.update", id, { title: "Velho" }, 1),
    );
    expect(stale.json.status).toBe("conflict");
    expect((await h.request(owner.token, "GET", "/api/reading/library")).json.books[0].title).toBe("Novo");
  });
});
