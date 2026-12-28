// tests/premiumReward.test.ts: consistency reward (shared/premiumReward.ts, ARCHITECTURE §13): every 4 cards, 2
// freezes, once every 90 days. The 7 Premium days on Free are turned off (PREMIUM_DAYS_REWARD_ENABLED) since the
// 2026-11 redesign.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
import { cardsToNextReward, premiumRewardUntil, rewardCooldownUntil, rewardDue } from "../shared/premiumReward";

describe("regra", () => {
  it("every 4 cards, with 90 days between rewards", () => {
    expect(cardsToNextReward({ cards: 3, rewards: 0, lastRewardOn: null, today: "2026-11-03" })).toBe(1);
    expect(rewardDue({ cards: 4, rewards: 0, lastRewardOn: null, today: "2026-11-03" })).toBe(true);
    expect(rewardDue({ cards: 8, rewards: 1, lastRewardOn: "2026-10-01", today: "2026-11-03" })).toBe(false);
    expect(rewardCooldownUntil({ cards: 8, rewards: 1, lastRewardOn: "2026-10-01", today: "2026-11-03" })).toBe(
      "2026-12-30",
    );
    expect(rewardDue({ cards: 8, rewards: 1, lastRewardOn: "2026-08-01", today: "2026-11-03" })).toBe(true);
    expect(premiumRewardUntil("2026-11-03")).toBe("2026-11-09");
  });
});

describe("rota", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness();
  });
  afterAll(async () => {
    await h.dispose();
  });

  const seedCards = async (userId: string, n: number) => {
    for (let i = 1; i <= n; i++) {
      const monday = `2026-0${i}-05`;
      await h.db
        .prepare("INSERT INTO weekly_cards(user_id,week_start,completed_on) VALUES (?1,?2,?2)")
        .bind(userId, monday)
        .run();
    }
  };
  const read = async (token: string) => (await h.request(token, "GET", "/api/completion/account-streak")).json;

  // The Premium days are off for the redesign launch (PREMIUM_DAYS_REWARD_ENABLED): the reward for the 4 cards is
  // freezes for everyone, and nobody gets a paid plan.
  it("on Free, 4 cards give freezes and no Premium days, once", async () => {
    const user = await h.createUser("Pessoa sintética", { timeZone: "America/Sao_Paulo" });
    await seedCards(user.id, 4);
    const first = await read(user.token);
    expect(first.reward).toMatchObject({ granted_today: "freezes", premium_until: null, cards_to_next: 4 });
    expect(
      await h.db.prepare("SELECT COUNT(*) AS n FROM entitlements WHERE user_id = ?1").bind(user.id).first("n"),
    ).toBe(0);
    const status = (await h.request(user.token, "GET", "/api/billing/status")).json;
    expect(status.status).toBe("free");
    await read(user.token);
    const rows = (
      await h.db.prepare("SELECT kind FROM premium_rewards WHERE user_id = ?1").bind(user.id).all<{ kind: string }>()
    ).results;
    expect(rows).toEqual([{ kind: "freezes" }]);
  });

  it("whoever is already Premium gets 2 freezes instead", async () => {
    const user = await h.createUser("Pessoa sintética", { timeZone: "America/Sao_Paulo" });
    await h.db
      .prepare("INSERT INTO entitlements(id,user_id,key,source) VALUES (?1,?2,'ai:assistant','manual')")
      .bind(crypto.randomUUID(), user.id)
      .run();
    await seedCards(user.id, 4);
    const result = await read(user.token);
    expect(result.reward).toMatchObject({ granted_today: "freezes", is_premium: true, premium_until: null });
    const row = await h.db
      .prepare("SELECT source FROM entitlements WHERE user_id = ?1")
      .bind(user.id)
      .first<{ source: string }>();
    expect(row?.source).toBe("manual");
    expect(result.freezes.available).toBeGreaterThanOrEqual(4);
  });
});
