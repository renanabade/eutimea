// tests/accountMilestones.test.ts: account streak milestones (shared/accountMilestones.ts, ARCHITECTURE §13).
import { describe, expect, it } from "vitest";
import { newMilestones, nextMilestone } from "../shared/accountMilestones";

describe("streak milestones", () => {
  it("the current streak announces the milestone; what only the best streak reached enters silently", () => {
    expect(newMilestones(7, 7, new Set())).toEqual([{ days: 7, announce: true }]);
    expect(newMilestones(3, 40, new Set())).toEqual([
      { days: 7, announce: false },
      { days: 14, announce: false },
      { days: 30, announce: false },
    ]);
  });

  it("a milestone is earned once and does not come back after a break", () => {
    expect(newMilestones(7, 30, new Set([7, 14, 30]))).toEqual([]);
    expect(newMilestones(6, 6, new Set())).toEqual([]);
  });

  it("the next milestone is after the current streak and ends at 1000", () => {
    expect(nextMilestone(0)).toBe(7);
    expect(nextMilestone(7)).toBe(14);
    expect(nextMilestone(364)).toBe(365);
    expect(nextMilestone(1000)).toBeNull();
  });
});
