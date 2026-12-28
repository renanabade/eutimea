// shared/duoWeek.ts — O DESAFIO DA SEMANA EM DUPLA (ARCHITECTURE.md §13). Núcleo puro.
//
// A regra, inteira:
//
//   • A semana vai de segunda a domingo, no fuso de quem olha.
//   • Um dia conta para a dupla quando os dois contaram o dia (a mesma regra da sequência).
//   • Com 5 dias assim com um mesmo amigo, o desafio se completa uma vez naquela semana e rende
//     30 XP para a conta. Vale um por semana, com quantos amigos for; completo, não volta atrás.

export const DUO_DAYS = 5;
export const DUO_REWARD_XP = 30;

/** Dias da semana em que os dois contaram o dia. */
export function duoDays(mine: ReadonlySet<string>, theirs: ReadonlySet<string>, weekDays: readonly string[]): number {
  return weekDays.filter((day) => mine.has(day) && theirs.has(day)).length;
}

export function duoComplete(days: number): boolean {
  return days >= DUO_DAYS;
}
