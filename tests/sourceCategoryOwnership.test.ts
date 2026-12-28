import { afterAll, beforeAll, expect, it } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

// A new source only goes into the account's own Areas. Someone else's Area id (discovered, guessed or coming from
// an old replica) cannot hang the source on another person's Area.
let h: Harness, owner: TestUser, other: TestUser, foreignArea: string, ownArea: string;
beforeAll(async () => {
  h = await makeHarness();
  owner = await h.createUser("Dono");
  other = await h.createUser("Outra");
  ownArea = (await h.request(owner.token, "POST", "/api/categories", { name: "Minha" })).json.category.id;
  foreignArea = (await h.request(other.token, "POST", "/api/categories", { name: "Dela" })).json.category.id;
});
afterAll(async () => {
  await h?.dispose();
});

const linked = async (sourceId: string) =>
  (
    await h.db
      .prepare("SELECT category_id FROM source_categories WHERE source_id = ?1 ORDER BY position")
      .bind(sourceId)
      .all<{ category_id: string }>()
  ).results.map((row) => row.category_id);

it("creating a source ignores another account's Area and keeps one's own", async () => {
  const created = await h.request(owner.token, "POST", "/api/sources", {
    type: "list",
    title: "Lista",
    category_ids: [foreignArea, ownArea],
  });
  expect(created.status).toBe(201);
  expect(await linked(created.json.source.id)).toEqual([ownArea]);
});

it("creating a source from a template also ignores another account's Area", async () => {
  const created = await h.request(owner.token, "POST", "/api/sources/from-template", {
    template_id: "home-cycle",
    title: "Casa",
    category_ids: [foreignArea, ownArea],
  });
  expect(created.status).toBe(201);
  expect(await linked(created.json.source.id)).toEqual([ownArea]);
});
