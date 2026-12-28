// tests/accountMilestones.test.ts — marcos da sequência da conta (shared/accountMilestones.ts, ARCHITECTURE §13).
import { describe, expect, it } from "vitest";
import { newMilestones, nextMilestone } from "../shared/accountMilestones";

describe("marcos da sequência", () => {
  it("a sequência atual anuncia o marco; o que só a melhor sequência alcançou entra calado", () => {
    expect(newMilestones(7, 7, new Set())).toEqual([{ days: 7, announce: true }]);
    expect(newMilestones(3, 40, new Set())).toEqual([
      { days: 7, announce: false },
      { days: 14, announce: false },
      { days: 30, announce: false },
    ]);
  });

  it("um marco se ganha uma vez e não volta depois da quebra", () => {
    expect(newMilestones(7, 30, new Set([7, 14, 30]))).toEqual([]);
    expect(newMilestones(6, 6, new Set())).toEqual([]);
  });

  it("o próximo marco vem depois da sequência atual e acaba em 1000", () => {
    expect(nextMilestone(0)).toBe(7);
    expect(nextMilestone(7)).toBe(14);
    expect(nextMilestone(364)).toBe(365);
    expect(nextMilestone(1000)).toBeNull();
  });
});
