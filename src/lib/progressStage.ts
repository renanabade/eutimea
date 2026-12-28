// src/lib/progressStage.ts: PROGRESS STAGE IN THE FIRST WEEK (R2-09). Instead of hiding level, missions and
// statistics for 7 days, Progress opens gradually, counted by the days the account counted (consecutive or not):
//
// • day1: up to 1 counted day. Level and XP already show; one welcome mission.
// • day2: 2 days. One daily mission and the day bar in Today's Rhythm.
// • day3: 3 to 6 days. The 3 missions, the weekly card, the milestones and the friend invitation.
// • graduated: 7 counted days, or 7 days of account with at least 3 counted (the old rule, so no already-open
//   account goes backwards).
import { useAuth } from "./auth";
import type { AccountStreakResponse } from "./completion";

export type ProgressStage = "day1" | "day2" | "day3" | "graduated";

const GRADUATE_DAYS = 7;
const GRADUATE_ACCOUNT_DAYS = 7;
const GRADUATE_ACCOUNT_MARKS = 3;

export function progressStage(countedDays: number, accountAgeDays: number): ProgressStage {
  if (
    countedDays >= GRADUATE_DAYS ||
    (accountAgeDays >= GRADUATE_ACCOUNT_DAYS && countedDays >= GRADUATE_ACCOUNT_MARKS)
  )
    return "graduated";
  if (countedDays >= 3) return "day3";
  if (countedDays === 2) return "day2";
  return "day1";
}

/** Calendar days since account creation; 0 when the date is missing or invalid. */
export function accountAgeDays(createdAt: string | undefined | null, now = Date.now()): number {
  if (!createdAt) return 0;
  const created = new Date(
    /[zZ]|[+-]\d{2}:\d{2}$/.test(createdAt) ? createdAt : `${createdAt.replace(" ", "T")}Z`,
  ).getTime();
  return Number.isNaN(created) ? 0 : Math.max(0, (now - created) / 86_400_000);
}

/**
 * The account stage from the streak response. Old server without `credited_days`: the best streak counts; whoever
 * already did 7 in a row is graduated.
 */
export function stageFromStreak(
  data: AccountStreakResponse,
  createdAt: string | undefined | null,
  now = Date.now(),
): ProgressStage {
  if (data.best >= GRADUATE_DAYS) return "graduated";
  return progressStage(data.credited_days ?? data.best, accountAgeDays(createdAt, now));
}

export function useProgressStage(data: AccountStreakResponse | undefined): ProgressStage | null {
  const { data: user } = useAuth();
  return data ? stageFromStreak(data, user?.created_at) : null;
}

/**
 * Who sees the planned pause card: Premium (full), whoever has an active pause inherited from when they were
 * Premium (only to end it, R2-34) and, as a preview, a graduated free account or one with 5 days in a row.
 * Otherwise the card does not show.
 */
export function pauseCardMode(
  pause: AccountStreakResponse["pause"],
  stage: ProgressStage,
  current: number,
): "full" | "active" | "preview" | null {
  if (!pause) return null;
  if (pause.allowed) return "full";
  if (pause.days.length > 0) return "active";
  return stage === "graduated" || current >= 5 ? "preview" : null;
}
