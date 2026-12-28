import { afterAll, beforeAll, expect, it } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

// The version log is global. A tombstone (deleted item or source) can only reach whoever owns or still accesses the
// source; the others do not even discover that the ids existed. Whoever loses access cleans the replica through the
// list of accessible sources returned at the end of the pull.
let h: Harness, owner: TestUser, stranger: TestUser;
beforeAll(async () => {
  h = await makeHarness();
  owner = await h.createUser("Dono");
  stranger = await h.createUser("Sem relação");
});
afterAll(async () => {
  await h?.dispose();
});

async function createAndDelete(type: string, extra: Record<string, unknown> = {}) {
  const source = (
    await h.request(owner.token, "POST", "/api/sources", { type, title: "Fonte", category_ids: [], ...extra })
  ).json.source;
  const item = (await h.request(owner.token, "POST", `/api/sources/${source.id}/items`, { title: "Item" })).json.item;
  expect((await h.request(owner.token, "DELETE", `/api/sources/${source.id}/items/${item.id}`)).status).toBe(200);
  expect((await h.request(owner.token, "DELETE", `/api/sources/${source.id}`)).status).toBe(200);
  return { sourceId: source.id as string, itemId: item.id as string };
}

it.each([
  ["tasks", "/api/tasks/sync/pull", "X-Tasks-Account", {}],
  ["rhythm", "/api/rhythm/sync/pull", "X-Rhythm-Account", {}],
])(
  "%s tombstones do not reach an unrelated account",
  async (type, path, header, extra) => {
    const { sourceId, itemId } = await createAndDelete(type, extra);
    const pull = (user: TestUser) =>
      h.request(user.token, "POST", path, { after: 0, limit: 100 }, { [header]: user.id });
    const seen = (await pull(stranger)).json.documents
      .map((doc: { id: string; source_id: string }) => [doc.id, doc.source_id])
      .flat();
    expect(seen).not.toContain(sourceId);
    expect(seen).not.toContain(itemId);
    const own = (await pull(owner)).json.documents as Array<{ id: string; deleted: boolean }>;
    expect(
      own.some((doc) => doc.id === itemId && doc.deleted),
      "o dono continua recebendo o próprio tombstone",
    ).toBe(true);
  },
  30_000,
);
