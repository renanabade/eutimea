// shared/duoWeek.ts: THE WEEKLY DUO CHALLENGE (ARCHITECTURE.md §13). Pure core.
//
// The whole rule:
//
//   • The week runs Monday to Sunday, in the viewer's time zone.
//   • A day counts for the duo when both counted the day (same rule as the streak).
//   • With 5 such days with the same friend, the challenge completes once that week and yields
//     30 XP to the account. Only one per week, however many friends; once complete, it does not revert.

export const DUO_DAYS = 5;
export const DUO_REWARD_XP = 30;

/** Weekdays on which both counted the day. */
export function duoDays(mine: ReadonlySet<string>, theirs: ReadonlySet<string>, weekDays: readonly string[]): number {
  return weekDays.filter((day) => mine.has(day) && theirs.has(day)).length;
}

export function duoComplete(days: number): boolean {
  return days >= DUO_DAYS;
}
