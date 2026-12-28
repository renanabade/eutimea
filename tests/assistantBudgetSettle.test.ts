import { afterAll, beforeAll, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
import { settleDatabaseBudget } from "../worker/assistant/budget";
import type { Env } from "../worker/env";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h?.dispose();
});

it("simultaneous settlements of the same reservation deduct the budget only once", async () => {
  const user = await h.createUser("Orçamento");
  await h.db.batch([
    h.db.prepare("INSERT INTO assistant_budget (period, resource, reserved) VALUES ('2026-10-05', 'neurons', 100)"),
    h.db
      .prepare("INSERT INTO assistant_budget (period, resource, reserved) VALUES ('2026-10-05', ?1, 100)")
      .bind(`user_neurons:${user.id}`),
    h.db.prepare(
      "INSERT INTO assistant_budget_reservations (id, period, resource, amount, created_at) VALUES ('r1', '2026-10-05', 'neurons', 100, '2026-10-05')",
    ),
  ]);
  const env = { DB: h.db } as unknown as Env;
  await Promise.all([
    settleDatabaseBudget(env, "r1", "neurons", 40, user.id),
    settleDatabaseBudget(env, "r1", "neurons", 40, user.id),
  ]);
  const reserved = async (resource: string) =>
    (await h.db
      .prepare("SELECT reserved FROM assistant_budget WHERE period = '2026-10-05' AND resource = ?1")
      .bind(resource)
      .first<{ reserved: number }>())!.reserved;
  expect(await reserved("neurons")).toBe(40);
  expect(await reserved(`user_neurons:${user.id}`)).toBe(40);
});
