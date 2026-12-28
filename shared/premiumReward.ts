// shared/premiumReward.ts — DIAS DE PREMIUM COMO RECOMPENSA (ARCHITECTURE.md §13), no padrão do
// "teste reverso" e do Microsoft Rewards: a pessoa experimenta o pago por constância. Núcleo puro.
//
// A regra, inteira (decisão do autor de 2026-11-03):
//
//   • A cada 4 cartões da semana completos, uma recompensa.
//   • Quem está no Free ganha 7 dias de Premium; quem já tem Premium ganha 2 congelamentos.
//   • No máximo uma recompensa a cada 90 dias. Nada é vendido, e ao fim dos 7 dias nada se perde:
//     só a prévia do Premium volta a ser limitada.
//   • A medição (quem assinou até 30 dias depois) sai de premium_rewards.

/** Desligado no lançamento da reforma (decisão de produto de 2026-11-10): Premium que expira é
 *  sentido como perda e fica perto demais do teste reverso. Com a chave desligada, a recompensa
 *  dos 4 cartões é a de congelamentos para todo mundo. Quem já ganhou dias de Premium mantém até a
 *  validade; a tabela e a regra ficam, para reavaliar com 30 dias de produção. */
export const PREMIUM_DAYS_REWARD_ENABLED = false;

export const CARDS_PER_REWARD = 4;
export const REWARD_PREMIUM_DAYS = 7;
export const REWARD_FREEZES = 2;
export const REWARD_COOLDOWN_DAYS = 90;

function shiftDay(day: string, amount: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

export interface RewardState {
  /** Cartões da semana completos, no total. */
  cards: number;
  /** Recompensas já dadas (de qualquer tipo) e o dia da última. */
  rewards: number;
  lastRewardOn: string | null;
  today: string;
}

/** Cartões que ainda faltam para a próxima recompensa (0 = ela já está liberada pelos cartões). */
export function cardsToNextReward(state: RewardState): number {
  return Math.max(0, (state.rewards + 1) * CARDS_PER_REWARD - state.cards);
}

/** Dia a partir do qual a próxima recompensa pode sair (null = sem espera). */
export function rewardCooldownUntil(state: RewardState): string | null {
  if (!state.lastRewardOn) return null;
  const until = shiftDay(state.lastRewardOn, REWARD_COOLDOWN_DAYS);
  return until > state.today ? until : null;
}

export function rewardDue(state: RewardState): boolean {
  return cardsToNextReward(state) === 0 && rewardCooldownUntil(state) === null;
}

/** Último dia (inclusive) dos dias de Premium dados hoje. */
export function premiumRewardUntil(today: string): string {
  return shiftDay(today, REWARD_PREMIUM_DAYS - 1);
}
