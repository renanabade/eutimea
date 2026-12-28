import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { applyMigrations, makeHarness, type Harness, type TestUser } from "./helpers/worker";

let h: Harness, user: TestUser, chargeId: string;

beforeAll(async () => {
  h = await makeHarness({}, { migrationThrough: 72 });
  user = await h.createUser("Conta financeira anterior à 0073");
  chargeId = randomUUID();
  await h.db
    .prepare(
      "INSERT INTO finance_subscriptions(id,user_id,name,amount_cents,currency,period,next_charge,active) VALUES(?1,?2,'Energia',30000,'BRL','monthly','2026-09-20',1)",
    )
    .bind(chargeId, user.id)
    .run();
  await applyMigrations(h.db, { after: 72, through: 73 });
});

afterAll(async () => h?.dispose());

describe("0073 over existing charges", () => {
  it("preserves the charge and classifies the legacy one as a subscription", async () => {
    const row = await h.db
      .prepare(
        "SELECT id,user_id,name,amount_cents,currency,period,next_charge,active,charge_kind FROM finance_subscriptions WHERE id=?1",
      )
      .bind(chargeId)
      .first<Record<string, unknown>>();
    expect(row).toEqual({
      id: chargeId,
      user_id: user.id,
      name: "Energia",
      amount_cents: 30000,
      currency: "BRL",
      period: "monthly",
      next_charge: "2026-09-20",
      active: 1,
      charge_kind: "subscription",
    });
  });
});
