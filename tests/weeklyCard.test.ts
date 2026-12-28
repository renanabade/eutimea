// tests/weeklyCard.test.ts — o cartão da semana (shared/weeklyCard.ts) e o congelamento que ele rende.
import { describe, expect, it } from "vitest";
import { cardComplete, cardDays } from "../shared/weeklyCard";
import { computeAccountStreak, programmedOn } from "../shared/accountStreak";

const week = ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-07", "2026-11-08"];

describe("cartão da semana", () => {
  it("conta os dias com 2 ou mais missões e completa com 5", () => {
    const done = new Map([
      ["2026-11-02", 3],
      ["2026-11-03", 2],
      ["2026-11-04", 1],
      ["2026-11-05", 2],
      ["2026-11-06", 2],
      ["2026-10-30", 3],
    ]);
    expect(cardDays(done, week)).toBe(4); // a quarta (1 missão) e a sexta da semana anterior não contam
    expect(cardComplete(4)).toBe(false);
    expect(cardComplete(cardDays(new Map([...done, ["2026-11-07", 2]]), week))).toBe(true);
  });

  it("o congelamento do cartão entra no estoque no dia em que foi ganho, dentro do limite", () => {
    const credited = new Set(["2026-11-02", "2026-11-03"]);
    const base = { credited, programmed: programmedOn([]), today: "2026-11-04", windowDays: 10, freezeCap: 5 };
    expect(computeAccountStreak(base).freezesAvailable).toBe(2);
    expect(computeAccountStreak({ ...base, bonusFreezes: ["2026-11-03"] }).freezesAvailable).toBe(3);
    expect(computeAccountStreak({ ...base, freezeCap: 2, bonusFreezes: ["2026-11-03"] }).freezesAvailable).toBe(2);
  });
});
