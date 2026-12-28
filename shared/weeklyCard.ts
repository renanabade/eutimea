// shared/weeklyCard.ts — O CARTÃO DA SEMANA (ARCHITECTURE.md §13), no formato dos cartões do
// Microsoft Rewards: uma meta de vários dias com um prêmio maior no fim. Núcleo puro.
//
// A regra, inteira:
//
//   • A semana vai de segunda a domingo, no fuso da conta.
//   • Um dia conta para o cartão quando pelo menos 2 das 3 missões do dia foram feitas.
//   • Com 5 dias assim, o cartão se completa uma vez naquela semana e rende 1 congelamento (dentro
//     do limite guardado) e 50 XP. O cartão completo fica gravado e não volta atrás.

export const CARD_DAYS = 5;
export const CARD_MISSIONS_PER_DAY = 2;
export const CARD_REWARD_XP = 50;

/** Dias da semana (segunda a domingo) que já contam para o cartão. */
export function cardDays(missionsDoneByDay: ReadonlyMap<string, number>, weekDays: readonly string[]): number {
  return weekDays.filter((day) => (missionsDoneByDay.get(day) ?? 0) >= CARD_MISSIONS_PER_DAY).length;
}

export function cardComplete(days: number): boolean {
  return days >= CARD_DAYS;
}
