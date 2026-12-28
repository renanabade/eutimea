import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations, makeHarness, type Harness, type TestUser } from "./helpers/worker";

let h: Harness, user: TestUser, sourceId: string, itemId: string, key: string;
let beforeSources: unknown[], beforeItems: unknown[], beforeCompletion: unknown[];

beforeAll(async () => {
  h = await makeHarness({}, { migrationThrough: 54 });
  user = await h.createUser("Conta anterior ao offline de tarefas");
  const source = await h.request(user.token, "POST", "/api/sources", {
    type: "tasks",
    title: "Tarefas antigas",
    config: { sections: [{ id: "old", label: "Seção preservada" }] },
    category_ids: [],
  });
  sourceId = source.json.source.id;
  const item = await h.request(user.token, "POST", `/api/sources/${sourceId}/items`, {
    title: "Tarefa preservada",
    kind: "task",
    payload: { section: "old", note: "Nota preservada", state: "active" },
  });
  itemId = item.json.item.id;
  key = `${sourceId}|${itemId}|${itemId}`;
  // Seeded directly: the Today route also writes to tables created after 0054.
  await h.db
    .prepare(
      `INSERT INTO completion_log (source_key, user_id, source_id, scope_key, done, completed_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, 1, datetime('now'), datetime('now'))`,
    )
    .bind(key, user.id, sourceId, itemId)
    .run();
  [beforeSources, beforeItems, beforeCompletion] = await Promise.all([
    h.db
      .prepare("SELECT * FROM sources WHERE id=?1")
      .bind(sourceId)
      .all()
      .then((result) => result.results),
    h.db
      .prepare("SELECT * FROM source_items WHERE id=?1")
      .bind(itemId)
      .all()
      .then((result) => result.results),
    h.db
      .prepare("SELECT * FROM completion_log WHERE source_key=?1")
      .bind(key)
      .all()
      .then((result) => result.results),
  ]);
  await applyMigrations(h.db, { after: 54, through: 55 });
});
afterAll(async () => h?.dispose());

describe("0055 over active users", () => {
  it("does not rewrite existing data and includes it in the first replica", async () => {
    expect((await h.db.prepare("SELECT * FROM sources WHERE id=?1").bind(sourceId).all()).results).toEqual(
      beforeSources,
    );
    expect((await h.db.prepare("SELECT * FROM source_items WHERE id=?1").bind(itemId).all()).results).toEqual(
      beforeItems,
    );
    expect((await h.db.prepare("SELECT * FROM completion_log WHERE source_key=?1").bind(key).all()).results).toEqual(
      beforeCompletion,
    );
    const pull = await h.request(user.token, "POST", "/api/tasks/sync/pull", {});
    expect(pull.status).toBe(200);
    expect(pull.json.documents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          resource: "source",
          id: sourceId,
          data: expect.objectContaining({ title: "Tarefas antigas" }),
        }),
        expect.objectContaining({
          resource: "item",
          id: itemId,
          data: expect.objectContaining({ title: "Tarefa preservada" }),
        }),
        expect.objectContaining({ resource: "completion", id: key, deleted: false }),
      ]),
    );
  });

  it("0056 preserves existing preferences and members and starts versioning the Today choice", async () => {
    const upgraded = await makeHarness({}, { migrationThrough: 55 });
    try {
      const owner = await upgraded.createUser("Dona antes da 0056");
      const member = await upgraded.createUser("Membro antes da 0056");
      const source = (
        await upgraded.request(owner.token, "POST", "/api/sources", { type: "tasks", title: "Fonte anterior" })
      ).json.source;
      await upgraded.db
        .prepare("INSERT INTO source_members(source_id,user_id,role) VALUES(?1,?2,'editor')")
        .bind(source.id, member.id)
        .run();
      await upgraded.db
        .prepare("INSERT INTO user_source_prefs(user_id,source_id,hide_today,updated_at) VALUES(?1,?2,1,?3)")
        .bind(member.id, source.id, "2026-09-09T12:00:00.000Z")
        .run();
      const [membersBefore, prefsBefore] = await Promise.all([
        upgraded.db
          .prepare("SELECT * FROM source_members WHERE source_id=?1")
          .bind(source.id)
          .all()
          .then((result) => result.results),
        upgraded.db
          .prepare("SELECT * FROM user_source_prefs WHERE source_id=?1")
          .bind(source.id)
          .all()
          .then((result) => result.results),
      ]);

      await applyMigrations(upgraded.db, { after: 55, through: 56 });
      expect(
        (await upgraded.db.prepare("SELECT * FROM source_members WHERE source_id=?1").bind(source.id).all()).results,
      ).toEqual(membersBefore);
      expect(
        (await upgraded.db.prepare("SELECT * FROM user_source_prefs WHERE source_id=?1").bind(source.id).all()).results,
      ).toEqual(prefsBefore);
      const initial = await upgraded.request(member.token, "POST", "/api/tasks/sync/pull", {});
      expect(initial.json.documents.find((doc: any) => doc.id === source.id)?.data.hide_today).toBe(true);

      expect(
        (await upgraded.request(member.token, "POST", `/api/sources/${source.id}/today`, { show: true })).status,
      ).toBe(200);
      const changed = await upgraded.request(member.token, "POST", "/api/tasks/sync/pull", {
        after: initial.json.after,
      });
      expect(changed.json.documents.find((doc: any) => doc.id === source.id)?.data.hide_today).not.toBe(true);
    } finally {
      await upgraded.dispose();
    }
  });
});
