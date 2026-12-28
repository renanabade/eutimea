// shared/accountMilestones.ts — MARCOS DA SEQUÊNCIA DA CONTA (ARCHITECTURE.md §13). Núcleo puro.
//
//   • Marcos em 7, 14, 30, 50, 100, 200, 365, 500 e 1000 dias seguidos, como os do Duolingo.
//   • Cada marco se ganha uma vez na vida da conta e fica gravado: perder a sequência não o tira.
//   • Cada um rende 50 XP.
//   • Alcançado pela sequência atual, é anunciado no dia; o que a melhor sequência já tinha
//     alcançado antes de existir esta regra entra calado (ninguém começa do zero).

export const ACCOUNT_MILESTONES = [7, 14, 30, 50, 100, 200, 365, 500, 1000] as const;
export const XP_MILESTONE = 50;

export interface MilestoneGain {
  days: number;
  announce: boolean;
}

/** Marcos que a conta passa a ter agora. `best` é a melhor sequência já gravada. */
export function newMilestones(current: number, best: number, achieved: ReadonlySet<number>): MilestoneGain[] {
  return ACCOUNT_MILESTONES.filter((days) => !achieved.has(days) && days <= Math.max(current, best)).map((days) => ({
    days,
    announce: days <= current,
  }));
}

/** O próximo marco depois da sequência atual; null depois do último. */
export function nextMilestone(current: number): number | null {
  return ACCOUNT_MILESTONES.find((days) => days > current) ?? null;
}
