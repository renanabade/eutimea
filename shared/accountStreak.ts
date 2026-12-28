// shared/accountStreak.ts: THE ACCOUNT STREAK (ARCHITECTURE.md §13). Pure core: no D1 and no
// clock; the caller says what day is today, in the account's time zone.
//
// The whole rule:
//
//   • Each check credits ONE day, only once (recorded by key). Unchecking removes the
//     credit only while the day is still open; a closed day does not lose what it earned.
//   • The credited day is that of the OCCURRENCE when the key has a date (list, cycle, plan, workout,
//     Rhythm) and it is today or yesterday: a check made offline and synced later counts on the day it
//     was made. An older, future or undated occurrence (task) credits the day of the check.
//   • Only what was PLANNED sustains the streak: the item already existed before the credited day.
//     Creating and checking on the same day does not count. Rhythm practices and workouts are plans by nature
//     and count from the day they are born: the first practice checked on sign-up day is day 1.
//   • Calendar, Shopping, Picker, Timetable and Notes give no credit.
//   • A day without credit BREAKS the streak if it was scheduled; otherwise it is NEUTRAL. Scheduled is a day
//     when the Rhythm had some practice (already existing); an account without a Rhythm has every day scheduled.
//   • TODAY never breaks: it is still open. It adds when it gets credit.

import { hitsDow } from "./engines";
import { fromIso, isoDate } from "./occurrence";
import type { SourceType } from "./types";

/** Kinds whose check is a routine action. The rest is information or too easy to inflate. */
const CREDITED_TYPES: ReadonlySet<SourceType> = new Set<SourceType>([
  "rhythm",
  "list",
  "tasks",
  "cycle",
  "planner",
  "workout",
  "reading_list",
]);

export const ACCOUNT_STREAK_WINDOW_DAYS = 730;

function shiftDay(day: string, amount: number): string {
  const date = fromIso(day);
  date.setDate(date.getDate() + amount);
  return isoDate(date);
}

/**
 * The date of an occurrence: 'YYYY-MM-DD' (date granularity) or 'week-<monday>-dow-<n>' (Rhythm,
 *  with n in the getDay convention, Sunday = 0). Identity and unknown formats have no date.
 */
export function occurrenceDate(occurrenceKey: string): string | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(occurrenceKey)) return occurrenceKey;
  const week = /^week-(\d{4}-\d{2}-\d{2})-dow-([0-6])$/.exec(occurrenceKey);
  if (!week) return null;
  const dow = Number(week[2]);
  return shiftDay(week[1]!, dow === 0 ? 6 : dow - 1);
}

/** The day that receives the credit of a check made on `markedOn` (account local day). */
export function creditDate(occurrenceKey: string, markedOn: string): string {
  const occurrence = occurrenceDate(occurrenceKey);
  if (occurrence && (occurrence === markedOn || occurrence === shiftDay(markedOn, -1))) return occurrence;
  return markedOn;
}

/**
 * The credited day, considering the source kind. In the Rhythm the check belongs to a grid day: it only
 *  credits that same day, and only if it is today or yesterday. Checking an older day of the week is
 *  recorded in the grid without becoming credit (or XP) for today.
 */
export function creditDay(sourceType: SourceType, occurrenceKey: string, markedOn: string): string | null {
  const day = creditDate(occurrenceKey, markedOn);
  if (sourceType === "rhythm") {
    const occurrence = occurrenceDate(occurrenceKey);
    if (occurrence && occurrence !== day) return null;
  }
  return day;
}

export interface MarkCreditInput {
  sourceType: SourceType;
  itemKey: string;
  /** Local day the item came into existence; null when unknown (deleted item, legacy). */
  itemCreatedOn: string | null;
  creditOn: string;
}

/** 'planned' sustains the streak; 'unplanned' is recorded without sustaining it; null gives no credit. */
export function markCredit(input: MarkCreditInput): "planned" | "unplanned" | null {
  if (!CREDITED_TYPES.has(input.sourceType)) return null;
  if (input.sourceType === "workout" || input.sourceType === "rhythm") return "planned";
  if (input.itemCreatedOn == null) return "planned";
  return input.itemCreatedOn < input.creditOn ? "planned" : "unplanned";
}

/** A Rhythm practice, reduced to what decides whether a day was scheduled. */
export interface ProgrammedSlot {
  dow: unknown;
  /** Local day the practice came into existence. */
  since: string | null;
}

export function programmedOn(slots: readonly ProgrammedSlot[]): (day: string) => boolean {
  if (!slots.length) return () => true;
  return (day) => {
    const dow = fromIso(day).getDay();
    return slots.some((slot) => (!slot.since || slot.since <= day) && hitsDow(slot.dow, dow));
  };
}

/**
 * A recorded state of the schedule of a practice (or of a Rhythm source), from the local day
 *  it was recorded. `dow` only matters for practices.
 */
export interface ScheduleEvent {
  day: string;
  active: boolean;
  dow?: unknown;
}

/** A Rhythm practice with the history of its own schedule (statistics_rhythm_item_events). */
export interface PracticeHistory {
  sourceId: string;
  /** Local day the practice came into existence; null when unknown. */
  since: string | null;
  /** Local day it was deleted (stops existing on that day); null if it still exists. */
  deletedOn: string | null;
  /** Recorded states, oldest to newest. */
  events: readonly ScheduleEvent[];
  /** Current state, for a practice that still exists (the last event is usually equal). */
  current: { active: boolean; dow: unknown } | null;
}

/**
 * The state in effect on a day: the last one recorded up to it; before the first record (history from
 *  before coverage), the first known one; with no record at all, the current one.
 */
function stateOn<T extends ScheduleEvent>(events: readonly T[], day: string, fallback: T | null): T | null {
  let found: T | null = null;
  for (const event of events) {
    if (event.day <= day) found = event;
    else break;
  }
  return found ?? events[0] ?? fallback;
}

/**
 * Scheduled days from the schedule history, not today's schedule (R2-06): editing or pausing
 * a practice today does not rewrite the past. For each day:
 *   • with no Rhythm practice existing on that day, the account "has no Rhythm" and every day is scheduled;
 *   • with practices, but all paused (or the source hidden), it is rest;
 *   • otherwise, it is scheduled if some active practice falls on that weekday.
 */
export function programmedFromHistory(
  practices: readonly PracticeHistory[],
  sources: ReadonlyMap<string, { events: readonly ScheduleEvent[]; current: boolean | null }> = new Map(),
): (day: string) => boolean {
  return (day) => {
    const dow = fromIso(day).getDay();
    let exists = false;
    for (const practice of practices) {
      if (practice.since && practice.since > day) continue;
      if (practice.deletedOn && practice.deletedOn <= day) continue;
      exists = true;
      const state = stateOn(practice.events, day, practice.current ? { day, ...practice.current } : null);
      if (!state?.active) continue;
      const source = sources.get(practice.sourceId);
      if (source) {
        const sourceState = stateOn(
          source.events,
          day,
          source.current === null ? null : { day, active: source.current },
        );
        if (sourceState && !sourceState.active) continue;
      }
      if (hitsDow(state.dow, dow)) return true;
    }
    return !exists;
  };
}

export type AccountDayState = "credited" | "missed" | "frozen" | "repaired" | "rest" | "open" | "future";

/** Stored freezes: Free up to 2, Premium up to 5. Every account starts with 2. */
export const FREEZE_START = 2;
export const FREEZE_CAP_FREE = 2;
export const FREEZE_CAP_PREMIUM = 5;
/** Planned pause (Premium): up to 14 paused days every 90 calendar days. */
export const PAUSE_MAX_DAYS = 14;
export const PAUSE_WINDOW_DAYS = 90;
/** Earns 1 freeze every this many consecutive days. */
export const FREEZE_EVERY = 7;
/**
 * Recovery: consecutive credits after the break, minimum streak worth recovering and interval
 *  between two recoveries.
 */
export const REPAIR_DAYS = 3;
export const REPAIR_MIN_STREAK = 3;
export const REPAIR_GAP_DAYS = 30;

export interface AccountStreak {
  current: number;
  best: number;
  todayCredited: boolean;
  /** The last 7 days, ending today, for the drawing. */
  week: { date: string; state: AccountDayState }[];
  /** Yesterday, to notify that a freeze was used. */
  yesterday: AccountDayState;
  freezesAvailable: number;
  freezeCap: number;
  /** Recent break that can still be recovered: the lost day and how many credits have come. */
  recovery: { missed: string; done: number; needed: number; streak: number } | null;
  /** Days this reading froze or recovered and that the caller must persist. */
  newFreezes: string[];
  newRepairs: string[];
}

export interface AccountStreakInput {
  /** Days with at least one planned credit. */
  credited: ReadonlySet<string>;
  programmed: (day: string) => boolean;
  today: string;
  windowDays?: number;
  /** Days already frozen or recovered, persisted: they carry through the streak forever. */
  bridged?: ReadonlyMap<string, "freeze" | "repair">;
  /**
   * Freeze and recovery apply only to days AFTER this date (set on the account's first
   *  reading): the past gets nothing retroactive. Absent = nothing is settled in this reading.
   */
  processedThrough?: string | null;
  freezeCap?: number;
  /**
   * Days on which extra freezes were earned (weekly card, reward): one item per freeze,
   *  the same day may repeat.
   */
  bonusFreezes?: readonly string[];
  /**
   * Days on which the person traded XP for a freeze (one item per trade). They are kept in a separate balance,
   *  which the refill cap (2 on Free, 5 on Premium) does not trim: losing Premium does not erase what
   *  was bought with XP. They are spent after the earned ones.
   */
  boughtFreezes?: readonly string[];
}

export function computeAccountStreak(input: AccountStreakInput): AccountStreak {
  const window = Math.max(1, input.windowDays ?? ACCOUNT_STREAK_WINDOW_DAYS);
  const bridged = input.bridged ?? new Map<string, "freeze" | "repair">();
  const cap = input.freezeCap ?? FREEZE_CAP_FREE;
  const processed = input.processedThrough ?? input.today;
  const states = new Map<string, AccountDayState>();
  const newFreezes: string[] = [];
  const newRepairs: string[] = [];
  let current = 0;
  let best = 0;
  let freezes = Math.min(cap, FREEZE_START);
  const bonusByDay = new Map<string, number>();
  for (const day of input.bonusFreezes ?? []) bonusByDay.set(day, (bonusByDay.get(day) ?? 0) + 1);
  const boughtByDay = new Map<string, number>();
  for (const day of input.boughtFreezes ?? []) boughtByDay.set(day, (boughtByDay.get(day) ?? 0) + 1);
  let bought = 0;
  const spendFreeze = () => {
    if (freezes > 0) freezes -= 1;
    else if (bought > 0) bought -= 1;
  };
  let lastRepair: string | null = null;
  // Break open to recovery: the lost day and the streak it knocked down.
  let pending: { missed: string; streak: number } | null = null;

  const credit = (day: string) => {
    current += 1;
    if (current % FREEZE_EVERY === 0) freezes = Math.min(cap, freezes + 1);
    if (pending && current >= REPAIR_DAYS) {
      // Recovered: the lost day becomes a bridge and the old streak comes back added.
      if (pending.missed > processed) newRepairs.push(pending.missed);
      states.set(pending.missed, "repaired");
      lastRepair = pending.missed;
      current += pending.streak;
      pending = null;
    }
    if (current > best) best = current;
    states.set(day, "credited");
  };

  for (let back = window - 1; back >= 0; back--) {
    const day = shiftDay(input.today, -back);
    const bonus = bonusByDay.get(day) ?? 0;
    if (bonus) freezes = Math.min(cap, freezes + bonus);
    bought += boughtByDay.get(day) ?? 0;
    if (input.credited.has(day)) {
      credit(day);
      continue;
    }
    if (day === input.today) {
      states.set(day, "open");
      continue;
    }
    if (!input.programmed(day)) {
      states.set(day, "rest");
      continue;
    }
    const recorded = bridged.get(day);
    if (recorded) {
      if (recorded === "freeze") spendFreeze();
      else lastRepair = day;
      states.set(day, recorded === "freeze" ? "frozen" : "repaired");
      continue;
    }
    if (day > processed && current > 0 && freezes + bought > 0) {
      spendFreeze();
      newFreezes.push(day);
      states.set(day, "frozen");
      continue;
    }
    // Break. Only a new break, of a streak that was worth it, far from the last recovery, can be
    // recovered; a second break before recovering loses the chance.
    const canRepair: boolean =
      day > processed &&
      current >= REPAIR_MIN_STREAK &&
      !pending &&
      (lastRepair === null || (lastRepair as string) < shiftDay(day, -REPAIR_GAP_DAYS));
    pending = canRepair ? { missed: day, streak: current } : null;
    current = 0;
    states.set(day, "missed");
  }

  // The last 7 days up to today: on a Monday, the calendar week would show no history at all.
  const week = Array.from({ length: 7 }, (_, index) => {
    const date = shiftDay(input.today, index - 6);
    return { date, state: states.get(date) ?? "rest" };
  });
  const open = pending as { missed: string; streak: number } | null;
  return {
    current,
    best,
    todayCredited: input.credited.has(input.today),
    week,
    yesterday: states.get(shiftDay(input.today, -1)) ?? "rest",
    freezesAvailable: freezes + bought,
    freezeCap: cap,
    recovery: open ? { missed: open.missed, done: current, needed: REPAIR_DAYS, streak: open.streak } : null,
    newFreezes,
    newRepairs,
  };
}
