// shared/friendStreak.ts — A SEQUÊNCIA JUNTOS (ARCHITECTURE.md §13), como a Friend Streak do
// Duolingo: dias seguidos em que os dois contaram o dia. Núcleo puro.
//
// A regra: conta para trás a partir de ontem (hoje entra se os dois já contaram; hoje aberto não
// quebra). Um dia em que algum dos dois não contou encerra a sequência juntos, mesmo que seja
// descanso de um deles: a sequência juntos é um combinado diário, mais estrita que a de cada um.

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
