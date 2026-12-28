// shared/missions.ts — MISSÕES DIÁRIAS (ARCHITECTURE.md §13), no formato das missões diárias do
// Duolingo. Núcleo puro: quem diz que dia é hoje e o que a conta tem é o chamador.
//
// A regra, inteira:
//
//   • Três missões por dia. A primeira é sempre "ganhe 30 XP hoje"; as outras duas saem das
//     ferramentas que a pessoa usa, sorteadas de forma fixa por conta e dia (mesmo dia, mesmas
//     missões em qualquer aparelho).
//   • As missões do dia ficam gravadas na primeira leitura: mexer nas ferramentas não as troca.
//   • Missão concluída fica concluída depois que o dia passa. No mesmo dia, desmarcar o que a
//     cumpriu a desfaz (senão marcar e desmarcar rendia XP sem fazer nada).
//   • Cada missão vale 10 XP; as três no mesmo dia, mais 20.

export type MissionKind = "xp" | "rhythm_count" | "rhythm_full" | "task" | "reading" | "workout" | "early";

export const MISSIONS_PER_DAY = 3;
export const MISSION_XP_TARGET = 30;
export const MISSION_REWARD_XP = 10;
export const MISSION_ALL_BONUS_XP = 20;
/** Hora local (exclusiva) até a qual a missão "cedo" conta. */
export const MISSION_EARLY_HOUR = 12;

export interface MissionContext {
  /** Práticas do Ritmo programadas para hoje (0 sem Ritmo). */
  rhythmToday: number;
  hasTasks: boolean;
  hasReading: boolean;
  hasWorkout: boolean;
}

export interface Mission {
  kind: MissionKind;
  target: number;
}

/** Hash pequeno e estável (FNV-1a) para o sorteio do dia. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/** As missões possíveis para esta conta hoje, sem a de XP. */
export function eligibleMissions(context: MissionContext): Mission[] {
  const pool: Mission[] = [];
  if (context.rhythmToday >= 1) pool.push({ kind: "rhythm_count", target: Math.min(3, context.rhythmToday) });
  if (context.rhythmToday >= 2) pool.push({ kind: "rhythm_full", target: 1 });
  if (context.hasTasks) pool.push({ kind: "task", target: 1 });
  if (context.hasReading) pool.push({ kind: "reading", target: 1 });
  if (context.hasWorkout) pool.push({ kind: "workout", target: 1 });
  pool.push({ kind: "early", target: 1 });
  return pool;
}

/** As três missões do dia: XP primeiro, depois duas do conjunto possível, em ordem fixa por dia. */
export function pickMissions(userId: string, day: string, context: MissionContext): Mission[] {
  const pool = eligibleMissions(context)
    .map((mission) => ({ mission, order: hash(`${userId}|${day}|${mission.kind}`) }))
    .sort((a, b) => a.order - b.order)
    .map((entry) => entry.mission);
  return [{ kind: "xp", target: MISSION_XP_TARGET }, ...pool.slice(0, MISSIONS_PER_DAY - 1)];
}

/** O que já aconteceu hoje, para medir o progresso de cada missão. */
export interface MissionProgressInput {
  xpToday: number;
  rhythmDoneToday: number;
  rhythmCompleteToday: boolean;
  tasksDoneToday: number;
  readToday: boolean;
  workoutToday: boolean;
  /** Pelo menos uma marca planejada antes de MISSION_EARLY_HOUR (hora local). */
  earlyToday: boolean;
}

export function missionProgress(kind: MissionKind, input: MissionProgressInput): number {
  switch (kind) {
    case "xp":
      return input.xpToday;
    case "rhythm_count":
      return input.rhythmDoneToday;
    case "rhythm_full":
      return input.rhythmCompleteToday ? 1 : 0;
    case "task":
      return input.tasksDoneToday;
    case "reading":
      return input.readToday ? 1 : 0;
    case "workout":
      return input.workoutToday ? 1 : 0;
    case "early":
      return input.earlyToday ? 1 : 0;
  }
}

/** XP que as missões concluídas rendem: 10 cada, mais 20 nos dias com as três. */
export function missionsXp(doneByDay: ReadonlyMap<string, number>): number {
  let total = 0;
  for (const done of doneByDay.values()) {
    total += done * MISSION_REWARD_XP + (done >= MISSIONS_PER_DAY ? MISSION_ALL_BONUS_XP : 0);
  }
  return total;
}
