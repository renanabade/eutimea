// shared/weeklyCard.ts: THE WEEKLY CARD (ARCHITECTURE.md §13), in the format of Microsoft Rewards cards: a
// multi-day goal with a bigger prize at the end. Pure core.
//
// The whole rule:
//
//   • The week runs Monday to Sunday, in the account time zone.
//   • A day counts toward the card when at least 2 of the day's 3 missions were done.
//   • With 5 such days, the card completes once that week and earns 1 freeze (within the holding limit) and 50 XP.
//     A completed card is recorded and does not go back.

export const CARD_DAYS = 5;
export const CARD_MISSIONS_PER_DAY = 2;
export const CARD_REWARD_XP = 50;

/** Weekdays (Monday to Sunday) that already count toward the card. */
export function cardDays(missionsDoneByDay: ReadonlyMap<string, number>, weekDays: readonly string[]): number {
  return weekDays.filter((day) => (missionsDoneByDay.get(day) ?? 0) >= CARD_MISSIONS_PER_DAY).length;
}

export function cardComplete(days: number): boolean {
  return days >= CARD_DAYS;
}
