// shared/routinePause.ts: pausing ONE routine (Home, Workout, College) for a while.
//
// The pause lives in the source config (`pause`), so it travels with sync and needs no migration; an old client
// ignores the key and keeps showing the routine. It is applied per DATE by the engines: a paused day has nothing
// due, and days before and after it are untouched. It has nothing to do with the streak pause (streak_covers).

import type { Source, SourceType } from "./types";

export interface RoutinePause {
  /** First paused day, 'YYYY-MM-DD'. */
  from: string;
  /** Last paused day; null = until the person resumes. */
  until: string | null;
}

/** The tools grouped under Routine, besides the weekly Rhythm (which pauses each practice on its own). */
export const ROUTINE_TYPES: readonly SourceType[] = ["cycle", "workout", "planner"];

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function readPause(config: Record<string, unknown>): RoutinePause | null {
  const raw = config.pause;
  if (!raw || typeof raw !== "object") return null;
  const { from, until } = raw as Record<string, unknown>;
  if (typeof from !== "string" || !DAY.test(from)) return null;
  if (typeof until === "string" && DAY.test(until)) return until < from ? null : { from, until };
  return { from, until: null };
}

/** Is `day` ('YYYY-MM-DD') inside the pause? */
export function configPausedOn(config: Record<string, unknown>, day: string): boolean {
  const pause = readPause(config);
  return !!pause && day >= pause.from && (pause.until === null || day <= pause.until);
}

export function pausedOn(source: Pick<Source, "type" | "config">, day: string): boolean {
  return ROUTINE_TYPES.includes(source.type) && configPausedOn(source.config, day);
}

/** The same source without the pause: the routine's own page keeps showing its plan while it rests. */
export function withoutPause<T extends { config: Source["config"] }>(source: T): T {
  if (!("pause" in source.config)) return source;
  const { pause: _pause, ...config } = source.config as Record<string, unknown>;
  return { ...source, config: config as Source["config"] };
}
