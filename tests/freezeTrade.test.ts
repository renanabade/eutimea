// Trading XP for a freeze (ARCHITECTURE §13): the balance comes only from what the person did, the trade respects
// the stored limit, happens at most once a day and never lowers the level.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FREEZE_PRICE_XP } from "../shared/xp";
import { makeHarness, type Harness } from "./helpers/worker";

describe("trading XP for a freeze", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness();
  });
  afterAll(async () => {
    await h.dispose();
  });

  const read = async (token: string) => (await h.request(token, "GET", "/api/completion/account-streak")).json;
  const buy = (token: string) => h.request(token, "POST", "/api/completion/account-streak/freeze", {});
  /** Synthetic XP: recorded milestones are worth 50 XP each, without touching the streak. */
  const giveXp = async (userId: string, milestones: number[]) => {
    for (const days of milestones) {
      await h.db
        .prepare(
          "INSERT INTO account_milestones(user_id,days,achieved_on,announced_on) VALUES (?1,?2,'2026-01-01',NULL)",
        )
        .bind(userId, days)
        .run();
    }
  };
  /** Spends the initial freezes: one scheduled day without a check, already frozen. */
  const useFreezes = async (userId: string, n: number) => {
    await h.db
      .prepare("UPDATE account_streak_state SET processed_through = '2020-01-01' WHERE user_id = ?1")
      .bind(userId)
      .run();
    for (let i = 1; i <= n; i++) {
      await h.db
        .prepare("INSERT INTO streak_freezes(user_id,local_date,kind) VALUES (?1,?2,'freeze')")
        .bind(userId, `2026-01-0${i}`)
        .run();
    }
  };

  it("no trade without balance, and the response states the price", async () => {
    const user = await h.createUser("Pessoa sintética", { timeZone: "America/Sao_Paulo" });
    const before = await read(user.token);
    expect(before.freeze).toEqual({ price: FREEZE_PRICE_XP, bought_today: false });
    expect(before.xp_balance).toBe(0);
    expect(before.credited_days).toBe(0);
    await useFreezes(user.id, 1);
    const denied = await buy(user.token);
    expect(denied.status).toBe(409);
    expect(denied.json.error).toBe("xp_short");
    expect(await h.db.prepare("SELECT COUNT(*) AS n FROM xp_spends WHERE user_id = ?1").bind(user.id).first("n")).toBe(
      0,
    );
  });

  it("no trade with stored freezes at the limit", async () => {
    const user = await h.createUser("Pessoa sintética", { timeZone: "America/Sao_Paulo" });
    await read(user.token);
    await giveXp(user.id, [7, 14, 30]);
    const full = await read(user.token);
    expect(full.freezes.available).toBe(full.freezes.cap);
    const denied = await buy(user.token);
    expect(denied.status).toBe(409);
    expect(denied.json.error).toBe("freezes_full");
  });

  it("trades once a day: spends the balance, adds a stored freeze and keeps the level", async () => {
    const user = await h.createUser("Pessoa sintética", { timeZone: "America/Sao_Paulo" });
    await read(user.token);
    await giveXp(user.id, [7, 14, 30, 50, 100]);
    await useFreezes(user.id, 2);
    const before = await read(user.token);
    expect(before.xp_balance).toBe(250);
    expect(before.freezes.available).toBe(0);

    const done = await buy(user.token);
    expect(done.status).toBe(200);
    expect(done.json.freezes.available).toBe(1);
    expect(done.json.xp_balance).toBe(250 - FREEZE_PRICE_XP);
    expect(done.json.level).toMatchObject({ xp: before.level.xp, level: before.level.level });
    expect(done.json.freeze.bought_today).toBe(true);

    const again = await buy(user.token);
    expect(again.status).toBe(409);
    expect(again.json.error).toBe("already_today");
    expect(await h.db.prepare("SELECT COUNT(*) AS n FROM xp_spends WHERE user_id = ?1").bind(user.id).first("n")).toBe(
      1,
    );
  });

  it("the trade belongs to the session's account: another account does not see or spend the balance", async () => {
    const owner = await h.createUser("Pessoa sintética", { timeZone: "America/Sao_Paulo" });
    const other = await h.createUser("Outra pessoa sintética", { timeZone: "America/Sao_Paulo" });
    await read(owner.token);
    await read(other.token);
    await giveXp(owner.id, [7, 14]);
    await useFreezes(other.id, 1);
    expect((await buy(other.token)).json.error).toBe("xp_short");
    expect((await read(owner.token)).xp_balance).toBe(100);
  });
});
