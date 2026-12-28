// tests/financeBudget.test.ts: monthly budget per category (shared/finance/budget.ts).
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
import { PLAN_KEY } from "../worker/lib/entitlements";
import { budgetLines, parseBudgets } from "../shared/finance/budget";

describe("budget per category", () => {
  it("says how much was spent, how much is left and how much was exceeded, only in categories with a limit", () => {
    const lines = budgetLines(
      [
        { category: "food", cents: 30_000 },
        { category: "leisure", cents: 12_000 },
        { category: "card_unsorted", cents: 5_000 },
      ],
      { food: 50_000, leisure: 10_000, health: 20_000 },
    );
    expect(lines).toEqual([
      { category: "food", spent: 30_000, limit: 50_000, left: 20_000, over: 0, share: 0.6 },
      { category: "leisure", spent: 12_000, limit: 10_000, left: 0, over: 2_000, share: 1 },
      { category: "health", spent: 0, limit: 20_000, left: 20_000, over: 0, share: 0 },
    ]);
    expect(parseBudgets('{"food":100,"salary":5,"leisure":-1,"x":3}')).toEqual({ food: 100 });
    expect(parseBudgets("lixo")).toEqual({});
  });

  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness({ CONTENT_KEK: randomBytes(32).toString("base64") });
  });
  afterAll(async () => {
    await h?.dispose();
  });

  it("the limit is stored on the book, outside the synced document, and does not show for another account", async () => {
    const user = await h.createUser("Orçamento sintético");
    const other = await h.createUser("Outra conta sintética");
    for (const owner of [user, other])
      await h.db
        .prepare("INSERT INTO entitlements(id,user_id,key,source) VALUES(?1,?2,?3,'test')")
        .bind(randomUUID(), owner.id, PLAN_KEY)
        .run();
    const book = (await h.request(user.token, "GET", "/api/finance/books")).json.books[0];
    const path = `/api/finance/books/${book.id}/budgets`;
    expect((await h.request(user.token, "GET", path)).json).toEqual({ budgets: {} });
    expect((await h.request(user.token, "PUT", path, { budgets: { food: 80_000, leisure: 20_000 } })).json).toEqual({
      budgets: { food: 80_000, leisure: 20_000 },
    });
    expect((await h.request(user.token, "GET", path)).json.budgets).toEqual({ food: 80_000, leisure: 20_000 });
    expect((await h.request(user.token, "PUT", path, { budgets: { food: -5 } })).status).toBe(400);
    expect((await h.request(other.token, "GET", path)).status).toBe(404);
    expect((await h.request(other.token, "PUT", path, { budgets: { food: 1 } })).status).toBe(404);
    // Old clients validate the book with a strict schema: the synced document does not change.
    const pulled = (await h.request(user.token, "POST", "/api/finance/sync/pull", { limit: 100 })).json;
    const doc = pulled.documents.find(
      (d: { resource: string; id: string }) => d.resource === "book" && d.id === book.id,
    );
    expect(Object.keys(doc.data).sort()).toEqual(["created_at", "currency", "id", "is_default", "name", "position"]);
    expect((await h.request(user.token, "PUT", path, { budgets: {} })).json).toEqual({ budgets: {} });
  });
});
