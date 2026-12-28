import { it, expect } from "vitest";
import { randomBytes } from "node:crypto";
import { makeHarness, applyMigrations } from "./helpers/worker";
import { sourceKey } from "../shared/keys";
it("0088 preserves ciphertext, IDs, category links, daily history and old clients without retaining a source dependency", async () => {
  const h = await makeHarness({ CONTENT_KEK: randomBytes(32).toString("base64") }, { migrationThrough: 87 });
  try {
    const owner = await h.createUser("Dona migrada sintética"),
      member = await h.createUser("Convidada sintética");
    const area = (await h.request(owner.token, "POST", "/api/categories", { name: "Faculdade sintética" })).json
      .category;
    const source = (
      await h.request(owner.token, "POST", "/api/sources", {
        type: "reading_list",
        title: "Livros 2026",
        category_ids: [area.id],
      })
    ).json.source;
    const book = (
      await h.request(owner.token, "POST", `/api/sources/${source.id}/items`, {
        title: "Livro cifrado sintético",
        payload: { author: "Autoria sintética", reading_tags: ["Filosofia"], module: "Módulo antigo" },
      })
    ).json.item;
    await h.request(owner.token, "POST", "/api/completion/toggle", {
      source_key: sourceKey(source.id, book.id, book.id),
      done: true,
    });
    const track = (
      await h.request(owner.token, "POST", `/api/reading/items/${book.id}/tracks`, {
        source_id: source.id,
        status: "reading",
      })
    ).json.track;
    await h.request(owner.token, "POST", `/api/reading/tracks/${track.id}/today`, { page: 37 });
    const invite = (await h.request(owner.token, "POST", `/api/sources/${source.id}/invite`)).json.token;
    await h.request(member.token, "POST", `/api/invites/${invite}/accept`);
    const raw = await h.db.prepare("SELECT * FROM source_items WHERE id=?1").bind(book.id).first<any>();
    await applyMigrations(h.db, { after: 87, through: 88 });
    const migrated = await h.db.prepare("SELECT * FROM reading_books WHERE id=?1").bind(book.id).first<any>();
    expect(migrated).toMatchObject({
      id: raw.id,
      user_id: raw.user_id,
      title_enc: raw.title_enc,
      payload_enc: raw.payload_enc,
      payload_json: raw.payload_json,
      crypto_table: "source_items",
    });
    let library = (await h.request(owner.token, "GET", "/api/reading/library")).json;
    expect(library.books[0]).toMatchObject({
      id: book.id,
      title: "Livro cifrado sintético",
      payload: { module: "Módulo antigo" },
    });
    expect(library.shelves[0]).toMatchObject({ id: source.id, title: "Livros 2026", area_ids: [area.id] });
    expect(library.activities[0].tracks[0]).toMatchObject({ id: track.id, progress_page: 37, days: [{ page: 37 }] });
    expect((await h.request(member.token, "GET", "/api/reading/library")).json.books).toHaveLength(1);
    expect((await h.request(member.token, "GET", "/api/reading/library")).json.activities).toEqual([]);
    // The export reads the account with the current schema: the rest of the chain goes in first, as in a deploy.
    await applyMigrations(h.db, { after: 88 });
    const exported = (await h.request(owner.token, "GET", "/api/auth/export")).json;
    expect(exported.reading_books[0].title).toBe("Livro cifrado sintético");
    expect(JSON.parse(exported.reading_books[0].payload_json).reading_tags).toEqual(["Filosofia"]);
    // The original source may disappear; the independent book and reading history survive.
    expect((await h.request(owner.token, "DELETE", `/api/sources/${source.id}`)).status).toBe(200);
    library = (await h.request(owner.token, "GET", "/api/reading/library")).json;
    expect(library.books[0].title).toBe("Livro cifrado sintético");
    expect(library.activities[0].tracks[0].progress_page).toBe(37);
    expect((await h.request(member.token, "GET", "/api/reading/library")).json.books).toEqual([]);
  } finally {
    await h.dispose();
  }
});
