// shared/xp.ts — XP E NÍVEL DA CONTA (ARCHITECTURE.md §13). Núcleo puro: recebe os créditos da
// sequência (streak_marks, uma linha por marca) e os dias com o Ritmo completo, devolve XP e nível.
//
// A regra, inteira:
//
//   • O XP vem dos mesmos créditos da sequência: o que estava planejado vale mais.
//       prática do Ritmo 10 · sessão de treino 15 · série de treino 2 · tarefa, item da Rotina,
//       atividade de Estudos, item de lista ou livro planejados 5.
//   • O que nasceu e foi marcado no mesmo dia vale 1, até 5 por dia: criar e marcar não vira atalho.
//   • Cada dia com o Ritmo inteiro marcado soma 20.
//   • Leitura: cada dia com leitura registrada soma 5 (e sustenta a sequência, como hábito).
//   • Financeiro: cada dia com algum lançamento registrado soma 3 (só XP: organizar não é hábito).
//   • Caderno: cada dia em que a pessoa escreveu no corpo de uma página soma 3 (só XP: uma correção
//     de vírgula não pode segurar a sequência).
//   • Desmarcar retira o XP só enquanto o dia está aberto (o crédito do dia fechado fica).
//   • O nível vem do XP acumulado e nunca cai: o maior nível alcançado fica gravado pelo chamador.

import type { SourceType } from "./types";

export const XP_RHYTHM = 10;
export const XP_WORKOUT_SESSION = 15;
export const XP_WORKOUT_SET = 2;
export const XP_PLANNED = 5;
export const XP_UNPLANNED = 1;
export const XP_UNPLANNED_DAILY_CAP = 5;
export const XP_COMPLETE_DAY = 20;
export const XP_READING_DAY = 5;
export const XP_FINANCE_DAY = 3;
export const XP_WRITING_DAY = 3;
/** Quanto do saldo de XP um congelamento custa (uma troca por dia, dentro do limite de guardados). */
export const FREEZE_PRICE_XP = 100;

export interface XpMark {
  localDate: string;
  planned: boolean;
  /** Tipo da fonte; null quando a fonte não existe mais. */
  type: SourceType | null;
  sourceKey: string;
}

/** Série de treino: a chave termina num item composto `sessão:exercício:série`. */
function isWorkoutSet(sourceKey: string): boolean {
  return (sourceKey.split("|")[2] ?? "").includes(":");
}

export function markXp(mark: XpMark): number {
  if (!mark.planned) return XP_UNPLANNED;
  if (mark.type === "rhythm") return XP_RHYTHM;
  if (mark.type === "workout") return isWorkoutSet(mark.sourceKey) ? XP_WORKOUT_SET : XP_WORKOUT_SESSION;
  return XP_PLANNED;
}

export interface XpExtras {
  /** Dias com leitura registrada, com algum lançamento no Financeiro e com escrita no Caderno. */
  readingDays?: number;
  financeDays?: number;
  writingDays?: number;
}

export function totalXp(marks: readonly XpMark[], completeDays: number, extras: XpExtras = {}): number {
  let total =
    completeDays * XP_COMPLETE_DAY +
    (extras.readingDays ?? 0) * XP_READING_DAY +
    (extras.financeDays ?? 0) * XP_FINANCE_DAY +
    (extras.writingDays ?? 0) * XP_WRITING_DAY;
  const unplannedByDay = new Map<string, number>();
  for (const mark of marks) {
    if (mark.planned) {
      total += markXp(mark);
      continue;
    }
    unplannedByDay.set(mark.localDate, (unplannedByDay.get(mark.localDate) ?? 0) + XP_UNPLANNED);
  }
  for (const value of unplannedByDay.values()) total += Math.min(XP_UNPLANNED_DAILY_CAP, value);
  return total;
}

/** XP acumulado para chegar ao nível (o nível 1 começa em 0): 100, 300, 600, 1000… */
export function xpForLevel(level: number): number {
  const n = Math.max(1, Math.floor(level));
  return 50 * (n - 1) * n;
}

export function levelForXp(xp: number): number {
  let level = 1;
  while (xpForLevel(level + 1) <= xp) level += 1;
  return level;
}

export interface LevelProgress {
  level: number;
  xp: number;
  /** XP dentro do nível atual e o tamanho do nível, para a barra. */
  into: number;
  span: number;
}

/** Progresso para desenhar; `floor` é o maior nível já gravado (o nível nunca cai). */
export function levelProgress(xp: number, floor = 1): LevelProgress {
  const level = Math.max(levelForXp(xp), floor);
  const start = xpForLevel(level);
  const span = xpForLevel(level + 1) - start;
  return { level, xp, into: Math.min(span, Math.max(0, xp - start)), span };
}
