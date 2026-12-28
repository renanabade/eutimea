// shared/friendStreak.ts: THE SHARED STREAK (ARCHITECTURE.md §13), like Duolingo's Friend Streak:
// consecutive days on which both counted the day. Pure core.
//
// The rule: count backwards from yesterday (today counts if both already counted; an open today does not
// break it). A day on which either of the two did not count ends the shared streak, even if it is a rest
// day for one of them: the shared streak is a daily agreement, stricter than each person's own.

function shiftDay(day: string, amount: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

export const FRIEND_STREAK_WINDOW = 365;

export function friendStreak(mine: ReadonlySet<string>, theirs: ReadonlySet<string>, today: string): number {
  let count = mine.has(today) && theirs.has(today) ? 1 : 0;
  for (let back = 1; back < FRIEND_STREAK_WINDOW; back++) {
    const day = shiftDay(today, -back);
    if (!mine.has(day) || !theirs.has(day)) break;
    count += 1;
  }
  return count;
}
