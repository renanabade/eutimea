import { afterAll, beforeAll, expect, it } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

// Uma fonte nova só entra em Áreas da própria conta. Um id de Área alheia (descoberto, adivinhado
// ou vindo de uma réplica antiga) não pode pendurar a fonte na Área de outra pessoa.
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

it("criar fonte ignora Área de outra conta e mantém a própria", async () => {
  const created = await h.request(owner.token, "POST", "/api/sources", {
    type: "list",
    title: "Lista",
    category_ids: [foreignArea, ownArea],
  });
  expect(created.status).toBe(201);
  expect(await linked(created.json.source.id)).toEqual([ownArea]);
});

it("criar fonte a partir de modelo também ignora Área de outra conta", async () => {
  const created = await h.request(owner.token, "POST", "/api/sources/from-template", {
    template_id: "home-cycle",
    title: "Casa",
    category_ids: [foreignArea, ownArea],
  });
  expect(created.status).toBe(201);
  expect(await linked(created.json.source.id)).toEqual([ownArea]);
});
