// shared/accountMilestones.ts: ACCOUNT STREAK MILESTONES (ARCHITECTURE.md §13). Pure core.
//
//   • Milestones at 7, 14, 30, 50, 100, 200, 365, 500 and 1000 consecutive days, like Duolingo's.
//   • Each milestone is earned once in the life of the account and stays recorded: losing the streak does not
//     remove it.
//   • Each yields 50 XP.
//   • Reached by the current streak, it is announced that day; what the best streak had already
//     reached before this rule existed enters silently (nobody starts from zero).

export const ACCOUNT_MILESTONES = [7, 14, 30, 50, 100, 200, 365, 500, 1000] as const;
export const XP_MILESTONE = 50;

export interface MilestoneGain {
  days: number;
  announce: boolean;
}

/** Milestones the account gains now. `best` is the best streak already recorded. */
export function newMilestones(current: number, best: number, achieved: ReadonlySet<number>): MilestoneGain[] {
  return ACCOUNT_MILESTONES.filter((days) => !achieved.has(days) && days <= Math.max(current, best)).map((days) => ({
    days,
    announce: days <= current,
  }));
}

/** The next milestone after the current streak; null after the last. */
export function nextMilestone(current: number): number | null {
  return ACCOUNT_MILESTONES.find((days) => days > current) ?? null;
}
