// shared/xp.ts: ACCOUNT XP AND LEVEL (ARCHITECTURE.md §13). Pure core: receives the streak credits (streak_marks,
// one row per check) and the days with the Rhythm complete, returns XP and level.
//
// The whole rule:
//
//   • XP comes from the same credits as the streak: what was planned is worth more.
//       Rhythm practice 10 · workout session 15 · workout set 2 · planned task, Routine item,
//       Studies activity, list item or book 5.
//   • What was created and checked on the same day is worth 1, up to 5 per day: creating and checking does not
//     become a shortcut.
//   • Each day with the whole Rhythm checked adds 20.
//   • Reading: each day with reading recorded adds 5 (and sustains the streak, as a habit).
//   • Finance: each day with some entry recorded adds 3 (XP only: organizing is not a habit).
//   • Notebook: each day on which the person wrote in the body of a page adds 3 (XP only: a comma fix cannot hold
//     the streak).
//   • Unchecking removes XP only while the day is open (the credit of a closed day stays).
//   • Level comes from accumulated XP and never drops: the highest level reached is stored by the caller.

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
/** How much XP balance a freeze costs (one exchange per day, within the holding limit). */
export const FREEZE_PRICE_XP = 100;

export interface XpMark {
  localDate: string;
  planned: boolean;
  /** Source type; null when the source no longer exists. */
  type: SourceType | null;
  sourceKey: string;
}

/** Workout set: the key ends in a composite item `session:exercise:set`. */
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
  /** Days with reading recorded, with some Finance entry and with writing in the Notebook. */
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

/** Accumulated XP to reach the level (level 1 starts at 0): 100, 300, 600, 1000… */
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
  /** XP within the current level and the level size, for the bar. */
  into: number;
  span: number;
}

/** Progress to draw; `floor` is the highest level already stored (the level never drops). */
export function levelProgress(xp: number, floor = 1): LevelProgress {
  const level = Math.max(levelForXp(xp), floor);
  const start = xpForLevel(level);
  const span = xpForLevel(level + 1) - start;
  return { level, xp, into: Math.min(span, Math.max(0, xp - start)), span };
}
