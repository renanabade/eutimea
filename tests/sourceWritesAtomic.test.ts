import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness;
let owner: Awaited<ReturnType<Harness["createUser"]>>;
beforeAll(async () => {
  h = await makeHarness({ CONTENT_KEK: randomBytes(32).toString("base64") });
  owner = await h.createUser("Atomic source owner");
});
afterAll(async () => {
  await h?.dispose();
});

async function categories() {
  const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  await h.db.batch(
    ids.map((id, i) =>
      h.db
        .prepare("INSERT INTO categories(id,user_id,name,position) VALUES(?1,?2,?3,?4)")
        .bind(id, owner.id, `Area ${i}`, i),
    ),
  );
  return ids;
}
const sourceRow = (id: string) => h.db.prepare("SELECT * FROM sources WHERE id=?1").bind(id).first();
const links = async (id: string) =>
  (
    await h.db
      .prepare("SELECT category_id,position FROM source_categories WHERE source_id=?1 ORDER BY position")
      .bind(id)
      .all()
  ).results;
async function failCategory(id: string) {
  // UUID generated in this test; no application data is interpolated into SQL.
  await h.db
    .prepare(
      `CREATE TRIGGER fail_source_category BEFORE INSERT ON source_categories WHEN NEW.category_id='${id}' BEGIN SELECT RAISE(ABORT, 'synthetic category failure'); END`,
    )
    .run();
}

describe("source writes are atomic", () => {
  it("rolls back encrypted metadata, sections and all category changes when the last insert fails", async () => {
    const [old, first, last] = await categories();
    const created = await h.request(owner.token, "POST", "/api/sources", {
      type: "list",
      title: "Original",
      category_ids: [old],
      config: { sections: [{ id: "one", label: "Original section" }] },
    });
    expect(created.status).toBe(201);
    const id = created.json.source.id as string;
    const before = await sourceRow(id),
      beforeLinks = await links(id);
    await failCategory(last!);
    try {
      const failed = await h.request(owner.token, "PATCH", `/api/sources/${id}`, {
        title: "Changed",
        color: "#123456",
        hidden: true,
        position: 12,
        config: { sections: [{ id: "one", label: "Changed section" }] },
        category_ids: [first, last],
      });
      expect(failed.status).toBe(500);
      expect(await sourceRow(id)).toEqual(before);
      expect(await links(id)).toEqual(beforeLinks);
    } finally {
      await h.db.prepare("DROP TRIGGER fail_source_category").run();
    }
  });

  it("creates no orphan on category failure and can retry the same creation", async () => {
    const [first, last] = await categories();
    const before = await h.db.prepare("SELECT id FROM sources WHERE user_id=?1 ORDER BY id").bind(owner.id).all();
    const body = { type: "list", title: "New source", category_ids: [first, last] };
    await failCategory(last!);
    try {
      expect((await h.request(owner.token, "POST", "/api/sources", body)).status).toBe(500);
      expect(
        await h.db
          .prepare("SELECT id FROM sources WHERE user_id=?1 ORDER BY id")
          .bind(owner.id)
          .all()
          .then((r) => r.results),
      ).toEqual(before.results);
    } finally {
      await h.db.prepare("DROP TRIGGER fail_source_category").run();
    }
    const retried = await h.request(owner.token, "POST", "/api/sources", body);
    expect(retried.status).toBe(201);
    expect(await links(retried.json.source.id)).toEqual([
      { category_id: first, position: 0 },
      { category_id: last, position: 1 },
    ]);
  });

  it("preserves omitted categories, replaces with stable order, and clears an explicit empty list", async () => {
    const [one, two] = await categories();
    const created = await h.request(owner.token, "POST", "/api/sources", {
      type: "list",
      title: "Before",
      category_ids: [one],
    });
    const id = created.json.source.id as string,
      path = `/api/sources/${id}`;
    expect((await h.request(owner.token, "PATCH", path, { title: "After" })).json.source.title).toBe("After");
    expect(await links(id)).toEqual([{ category_id: one, position: 0 }]);
    const changed = await h.request(owner.token, "PATCH", path, {
      category_ids: [two, one, two],
      config: { sections: [{ id: "stable", label: "Private section" }] },
    });
    expect(changed.status).toBe(200);
    expect(changed.json.source.config.sections).toEqual([{ id: "stable", label: "Private section" }]);
    expect(await links(id)).toEqual([
      { category_id: two, position: 0 },
      { category_id: one, position: 1 },
    ]);
    const raw = await sourceRow(id);
    expect(raw).toMatchObject({ title: "", enc: 1, sections_enc: 1 });
    expect(JSON.stringify(raw)).not.toContain("Private section");
    expect((await h.request(owner.token, "PATCH", path, { category_ids: [] })).status).toBe(200);
    expect(await links(id)).toEqual([]);
  });

  it("rejects member edits and an invalid scenario without changing the source or categories", async () => {
    const [one, two] = await categories();
    const created = await h.request(owner.token, "POST", "/api/sources", {
      type: "list",
      title: "Protected",
      category_ids: [one],
    });
    const id = created.json.source.id as string;
    const member = await h.createUser("Source member");
    await h.db
      .prepare("INSERT INTO source_members(source_id,user_id,role) VALUES(?1,?2,'editor')")
      .bind(id, member.id)
      .run();
    const before = await sourceRow(id),
      beforeLinks = await links(id);
    expect(
      (await h.request(member.token, "PATCH", `/api/sources/${id}`, { title: "Denied", category_ids: [two] })).status,
    ).toBe(404);
    expect(
      (
        await h.request(owner.token, "PATCH", `/api/sources/${id}`, {
          title: "Denied",
          category_ids: [two],
          scenario_id: "missing-scenario",
        })
      ).status,
    ).toBe(422);
    expect(await sourceRow(id)).toEqual(before);
    expect(await links(id)).toEqual(beforeLinks);
  });

  it("keeps planner HTTP errors and versioned writes when using the shared command", async () => {
    const created = await h.request(owner.token, "POST", "/api/sources", { type: "planner", title: "Studies" });
    const id = created.json.source.id as string,
      path = `/api/sources/${id}/planner-config`;
    const mutation = { op: "add_discipline", discipline: { key: "bio", label: "Biology", color: "#123456" } };
    const changed = await h.request(owner.token, "PATCH", path, mutation);
    expect(changed.status).toBe(200);
    expect(changed.json.config_version).toBe(1);
    const before = await sourceRow(id);
    const duplicate = await h.request(owner.token, "PATCH", path, {
      ...mutation,
      discipline: { ...mutation.discipline, label: "Other" },
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.json.error).toBe("duplicate_id");
    const invalid = await h.request(owner.token, "PATCH", path, {
      op: "add_class",
      slot: { id: "missing", discipline: "unknown", weekday: 1, start: "08:00", end: "09:00", room: "" },
    });
    expect(invalid.status).toBe(422);
    expect(await sourceRow(id)).toEqual(before);
    const stranger = await h.createUser("Planner outsider");
    expect((await h.request(stranger.token, "PATCH", path, mutation)).status).toBe(404);
    // Suppress the UPDATE to exhaust all retries in real D1 without changing the row.
    await h.db
      .prepare(
        `CREATE TRIGGER block_planner_write BEFORE UPDATE ON sources WHEN OLD.id='${id}' BEGIN SELECT RAISE(IGNORE); END`,
      )
      .run();
    try {
      const conflict = await h.request(owner.token, "PATCH", path, {
        ...mutation,
        discipline: { ...mutation.discipline, key: "art" },
      });
      expect(conflict.status).toBe(409);
      expect(conflict.json.error).toBe("config_conflict");
      expect(await sourceRow(id)).toEqual(before);
    } finally {
      await h.db.prepare("DROP TRIGGER block_planner_write").run();
    }
  });

  it("returns an existing singleton without committing an empty prepared batch", async () => {
    const body = { type: "rhythm", title: "One rhythm" };
    const first = await h.request(owner.token, "POST", "/api/sources", body);
    expect(first.status).toBe(201);
    const before = await sourceRow(first.json.source.id);
    const repeated = await h.request(owner.token, "POST", "/api/sources", body);
    expect(repeated.status).toBe(200);
    expect(repeated.json.source.id).toBe(first.json.source.id);
    expect(await sourceRow(first.json.source.id)).toEqual(before);
  });
});
