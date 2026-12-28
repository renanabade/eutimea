// shared/missions.ts: DAILY MISSIONS (ARCHITECTURE.md §13), in the format of Duolingo's daily
// missions. Pure core: the caller says what day it is today and what the account has.
//
// The whole rule:
//
//   • Three missions per day. The first is always "earn 30 XP today"; the other two come from the
//     tools the person uses, drawn in a fixed way per account and day (same day, same
//     missions on any device).
//   • The day's missions are persisted on the first read: changing tools does not swap them.
//   • A completed mission stays completed once the day passes. On the same day, unchecking what
//     fulfilled it undoes it (otherwise checking and unchecking would yield XP for doing nothing).
//   • Each mission is worth 10 XP; all three on the same day, 20 more.

export type MissionKind = "xp" | "rhythm_count" | "rhythm_full" | "task" | "reading" | "workout" | "early";

export const MISSIONS_PER_DAY = 3;
export const MISSION_XP_TARGET = 30;
export const MISSION_REWARD_XP = 10;
export const MISSION_ALL_BONUS_XP = 20;
/** Local hour (exclusive) up to which the "early" mission counts. */
export const MISSION_EARLY_HOUR = 12;

export interface MissionContext {
  /** Rhythm practices scheduled for today (0 without a Rhythm). */
  rhythmToday: number;
  hasTasks: boolean;
  hasReading: boolean;
  hasWorkout: boolean;
}

export interface Mission {
  kind: MissionKind;
  target: number;
}

/** Small stable hash (FNV-1a) for the day's draw. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/** The possible missions for this account today, excluding the XP one. */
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

/** The day's three missions: XP first, then two from the possible set, in a fixed order per day. */
export function pickMissions(userId: string, day: string, context: MissionContext): Mission[] {
  const pool = eligibleMissions(context)
    .map((mission) => ({ mission, order: hash(`${userId}|${day}|${mission.kind}`) }))
    .sort((a, b) => a.order - b.order)
    .map((entry) => entry.mission);
  return [{ kind: "xp", target: MISSION_XP_TARGET }, ...pool.slice(0, MISSIONS_PER_DAY - 1)];
}

/** What has already happened today, to measure each mission's progress. */
export interface MissionProgressInput {
  xpToday: number;
  rhythmDoneToday: number;
  rhythmCompleteToday: boolean;
  tasksDoneToday: number;
  readToday: boolean;
  workoutToday: boolean;
  /** At least one planned check before MISSION_EARLY_HOUR (local time). */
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

/** XP that completed missions yield: 10 each, plus 20 on days with all three. */
export function missionsXp(doneByDay: ReadonlyMap<string, number>): number {
  let total = 0;
  for (const done of doneByDay.values()) {
    total += done * MISSION_REWARD_XP + (done >= MISSIONS_PER_DAY ? MISSION_ALL_BONUS_XP : 0);
  }
  return total;
}
