// shared/routineInsights.ts: ROUTINE PATTERNS (deterministic insights, no AI). Pure core: the Worker reads the
// database (worker/lib/statistics.ts); only Rhythm days already in the account time zone come in here, and what
// each card may say comes out.
//
// The whole rule:
//
//   • Three patterns: best period of the day (#1), hardest weekday (#2) and the effect of starting before 10am
//     (#3). For Premium, an extra line compares the last 30 days with the previous 30.
//   • Everything in the account time zone. A paused day (or one covered by support) leaves both numerator and
//     denominator. A day before the account's first check does too: before that the person was not using the
//     Rhythm, and counting those days as misses would invent a pattern.
//   • Today enters #1 only with practices already done (one still to be done does not count against) and stays out
//     of #2, #3 and the comparison, because the day is not over.
//   • A practice is only expected on a day when it already existed and was scheduled: the same rule as Statistics
//     (`rhythmLedger`), which reads the schedule history.
//   • Without Premium, only #1 is computed, over the 7-day window. The others are sent only as metadata ({ id,
//     locked, ready, minDays, observedDays }): no real value leaves the server.
//   • Never divides by zero: with no sample, the value is null and the screen says it is still collecting days.

import {
  addDays,
  occurrenceDate,
  rhythmLedger,
  type CompletionState,
  type RhythmEvent,
  type RhythmSourceEvent,
} from "./statistics";
import { parseKey } from "./keys";
import { instantToZonedWall } from "./zonedTime";

export type InsightPeriod = "morning" | "afternoon" | "evening";
export const INSIGHT_PERIODS: readonly InsightPeriod[] = ["morning", "afternoon", "evening"];
export type InsightId = "best_period" | "hardest_weekday" | "early_start_impact" | "month_delta";

/** Days with a Rhythm check that each pattern requires before appearing. */
export const INSIGHT_MIN_DAYS: Readonly<Record<InsightId, number>> = {
  best_period: 3,
  hardest_weekday: 14,
  early_start_impact: 14,
  month_delta: 28,
};
export const FREE_INSIGHT_WINDOW = 7;
export const PREMIUM_INSIGHT_WINDOW = 30;
/** Local hour (exclusive) before which the day's first habit counts as "early". */
export const EARLY_HOUR = 10;
/** Ceiling of the #3 multiplier: a small sample does not become "7× more". */
export const EARLY_MULT_CAP = 3;

export type BestPeriodValue =
  | { kind: "compare"; period: InsightPeriod; pct: number; done: number }
  | { kind: "single"; period: InsightPeriod; pct: number }
  | {
      kind: "habit";
      item_id: string;
      title: string | null;
      period: InsightPeriod | null;
      homonym: boolean;
      pct: number;
    };
export type HardestWeekdayValue = { kind: "steady"; pct: number } | { kind: "hardest"; weekday: number; pct: number };
export type EarlyStartValue =
  | { kind: "ratio"; mult: string; early_pct: number; late_pct: number }
  | { kind: "percent"; early_pct: number; late_pct: number }
  | { kind: "late"; early_pct: number; late_pct: number };
export type MonthDeltaValue = { curr_pct: number; delta_pp: number };

interface InsightMeta<I extends InsightId> {
  id: I;
  ready: boolean;
  minDays: number;
  observedDays: number;
}
export type LockedInsight = InsightMeta<InsightId> & { locked: true };
type Open<I extends InsightId, V> = InsightMeta<I> & { locked: false; window: number; value: V | null };
export type OpenInsight =
  | Open<"best_period", BestPeriodValue>
  | Open<"hardest_weekday", HardestWeekdayValue>
  | Open<"early_start_impact", EarlyStartValue>
  | Open<"month_delta", MonthDeltaValue>;
export type RoutineInsight = LockedInsight | OpenInsight;

export interface RoutineInsightsResponse {
  premium: boolean;
  window: number;
  /** Distinct days with any Rhythm practice done, since ever. */
  observedDays: number;
  insights: RoutineInsight[];
}

export interface InsightDay {
  date: string;
  /** Practices expected on the day and whether they were done. */
  items: { id: string; done: boolean }[];
  /** Local hour (0–23) of the first Rhythm practice done on the day itself; null without a time. */
  firstHour: number | null;
}

export interface InsightInput {
  today: string;
  days: readonly InsightDay[];
  /** Days in a planned pause (or covered by support). */
  paused: ReadonlySet<string>;
  periods: ReadonlyMap<string, InsightPeriod | null>;
  titles?: ReadonlyMap<string, string>;
  observedDays: number;
  firstMarkDay: string | null;
  premium: boolean;
}

const pct = (done: number, scheduled: number) => Math.round((done / scheduled) * 100);

function counted(input: InsightInput, from: string, to: string): InsightDay[] {
  return input.days.filter(
    (day) =>
      day.date >= from &&
      day.date <= to &&
      day.date <= input.today &&
      !input.paused.has(day.date) &&
      (!input.firstMarkDay || day.date >= input.firstMarkDay),
  );
}

/** #1. Best period of the day; without a period, the most consistent practice; without a sample, null. */
export function bestPeriod(input: InsightInput, window: number): BestPeriodValue | null {
  const days = counted(input, addDays(input.today, -(window - 1)), input.today)
    // Today: only what was already done counts (a practice still to do does not count against).
    .map((day) => (day.date === input.today ? { ...day, items: day.items.filter((item) => item.done) } : day));
  if (days.filter((day) => day.items.some((item) => item.done)).length < 3) return null;
  const scheduled = new Map<InsightPeriod, number>(),
    done = new Map<InsightPeriod, number>();
  const habits = new Map<string, { scheduled: number; done: number }>();
  for (const day of days)
    for (const item of day.items) {
      const period = input.periods.get(item.id) ?? null;
      const habit = habits.get(item.id) ?? { scheduled: 0, done: 0 };
      habit.scheduled++;
      if (item.done) habit.done++;
      habits.set(item.id, habit);
      if (!period) continue;
      scheduled.set(period, (scheduled.get(period) ?? 0) + 1);
      if (item.done) done.set(period, (done.get(period) ?? 0) + 1);
    }
  const used = INSIGHT_PERIODS.filter((period) => (scheduled.get(period) ?? 0) > 0);
  const periodTotal = used.reduce((sum, period) => sum + scheduled.get(period)!, 0);
  if (used.length === 0) {
    // No practice with a period: the most consistent one, with at least 3 expected occurrences.
    const minimum = 3;
    let best: { id: string; rate: number; done: number } | null = null;
    for (const [id, habit] of habits) {
      if (habit.scheduled < minimum) continue;
      const rate = pct(habit.done, habit.scheduled);
      if (
        !best ||
        rate > best.rate ||
        (rate === best.rate && (habit.done > best.done || (habit.done === best.done && id < best.id)))
      )
        best = { id, rate, done: habit.done };
    }
    if (!best) return null;
    const title = input.titles?.get(best.id) ?? null;
    const norm = (value: string) => value.trim().toLocaleLowerCase();
    const homonym =
      !!title &&
      [...(input.titles ?? new Map<string, string>())].some(
        ([id, other]) => id !== best!.id && norm(other) === norm(title),
      );
    return {
      kind: "habit",
      item_id: best.id,
      title,
      period: input.periods.get(best.id) ?? null,
      homonym,
      pct: best.rate,
    };
  }
  if (periodTotal < 5) return null;
  if (used.length === 1) {
    const period = used[0]!;
    return { kind: "single", period, pct: pct(done.get(period) ?? 0, scheduled.get(period)!) };
  }
  const minimum = window <= FREE_INSIGHT_WINDOW ? 2 : 3;
  const valid = used.filter((period) => scheduled.get(period)! >= minimum);
  if (valid.length < 2) return null;
  // Highest rate; integer tie → most done; then morning > afternoon > evening (order of INSIGHT_PERIODS).
  let winner = valid[0]!;
  for (const period of valid.slice(1)) {
    const a = pct(done.get(period) ?? 0, scheduled.get(period)!),
      b = pct(done.get(winner) ?? 0, scheduled.get(winner)!);
    if (a > b || (a === b && (done.get(period) ?? 0) > (done.get(winner) ?? 0))) winner = period;
  }
  return {
    kind: "compare",
    period: winner,
    pct: pct(done.get(winner) ?? 0, scheduled.get(winner)!),
    done: done.get(winner) ?? 0,
  };
}

/** Closed days in the window (today excluded) with at least one expected practice. */
function closedDays(input: InsightInput, window: number): InsightDay[] {
  return counted(input, addDays(input.today, -(window - 1)), addDays(input.today, -1)).filter(
    (day) => day.items.length > 0,
  );
}

/** #2. Weekday with the lowest rate (0 = Sunday); above 90% on all of them, a balanced week. */
export function hardestWeekday(input: InsightInput, window: number): HardestWeekdayValue | null {
  const byDow = Array.from({ length: 7 }, () => ({ days: 0, scheduled: 0, done: 0 }));
  for (const day of closedDays(input, window)) {
    const entry = byDow[new Date(`${day.date}T12:00:00Z`).getUTCDay()]!;
    entry.days++;
    entry.scheduled += day.items.length;
    entry.done += day.items.filter((item) => item.done).length;
  }
  const candidates = byDow.map((entry, weekday) => ({ ...entry, weekday })).filter((entry) => entry.days >= 2);
  if (candidates.length < 3) return null;
  let worst = candidates[0]!;
  for (const entry of candidates.slice(1)) {
    const a = pct(entry.done, entry.scheduled),
      b = pct(worst.done, worst.scheduled);
    if (a < b || (a === b && entry.scheduled - entry.done > worst.scheduled - worst.done)) worst = entry;
  }
  if (worst.done / worst.scheduled >= 0.9) return { kind: "steady", pct: pct(worst.done, worst.scheduled) };
  return { kind: "hardest", weekday: worst.weekday, pct: pct(worst.done, worst.scheduled) };
}

/** #3. Perfect Days when the first habit is done before 10am, versus after. */
export function earlyStartImpact(input: InsightInput, window: number): EarlyStartValue | null {
  let early = 0,
    earlyPerfect = 0,
    late = 0,
    latePerfect = 0;
  for (const day of closedDays(input, window)) {
    if (day.firstHour === null) continue;
    const perfect = day.items.every((item) => item.done);
    if (day.firstHour < EARLY_HOUR) {
      early++;
      if (perfect) earlyPerfect++;
    } else {
      late++;
      if (perfect) latePerfect++;
    }
  }
  if (early < 3 || late < 3) return null;
  const earlyPct = pct(earlyPerfect, early),
    latePct = pct(latePerfect, late);
  // P_early ≥ P_late + 0.10, in integers (no floating point error): 10·(Pe·Nl − Pl·Ne) ≥ Ne·Nl.
  const clearlyBetter = 10 * (earlyPerfect * late - latePerfect * early) >= early * late;
  if (!clearlyBetter) return { kind: "late", early_pct: earlyPct, late_pct: latePct };
  if (latePerfect > 0) {
    const ratio = earlyPerfect / early / (latePerfect / late);
    if (ratio >= 1.5)
      return {
        kind: "ratio",
        mult: ratio >= EARLY_MULT_CAP ? `${EARLY_MULT_CAP}+` : ratio.toFixed(1),
        early_pct: earlyPct,
        late_pct: latePct,
      };
  }
  return { kind: "percent", early_pct: earlyPct, late_pct: latePct };
}

/** Premium comparison: the 30 most recent closed days against the previous 30. */
export function monthDelta(input: InsightInput): MonthDeltaValue | null {
  const rate = (from: string, to: string) => {
    const days = counted(input, from, to).filter((day) => day.items.length > 0);
    const scheduled = days.reduce((sum, day) => sum + day.items.length, 0);
    const done = days.reduce((sum, day) => sum + day.items.filter((item) => item.done).length, 0);
    return { days: days.length, rate: scheduled ? done / scheduled : null };
  };
  const current = rate(addDays(input.today, -30), addDays(input.today, -1));
  const previous = rate(addDays(input.today, -60), addDays(input.today, -31));
  if (current.rate === null || previous.rate === null || previous.days < 7) return null;
  return { curr_pct: Math.round(current.rate * 100), delta_pp: Math.round((current.rate - previous.rate) * 100) };
}

/** The whole panel. Without Premium, only #1 (7 days) comes out with a value; the rest goes only as metadata. */
export function routineInsights(input: InsightInput): RoutineInsightsResponse {
  const window = input.premium ? PREMIUM_INSIGHT_WINDOW : FREE_INSIGHT_WINDOW;
  const meta = <I extends InsightId>(id: I): InsightMeta<I> => ({
    id,
    ready: input.observedDays >= INSIGHT_MIN_DAYS[id],
    minDays: INSIGHT_MIN_DAYS[id],
    observedDays: input.observedDays,
  });
  const locked = (id: InsightId): LockedInsight => ({ ...meta(id), locked: true });
  const first = meta("best_period");
  const insights: RoutineInsight[] = [
    { ...first, locked: false, window, value: first.ready ? bestPeriod(input, window) : null },
  ];
  if (!input.premium) {
    insights.push(locked("hardest_weekday"), locked("early_start_impact"), locked("month_delta"));
  } else {
    const weekday = meta("hardest_weekday"),
      early = meta("early_start_impact"),
      month = meta("month_delta");
    insights.push(
      { ...weekday, locked: false, window, value: weekday.ready ? hardestWeekday(input, window) : null },
      { ...early, locked: false, window, value: early.ready ? earlyStartImpact(input, window) : null },
      { ...month, locked: false, window, value: month.ready ? monthDelta(input) : null },
    );
  }
  return { premium: input.premium, window, observedDays: input.observedDays, insights };
}

const MOMENT_PERIOD: Record<string, InsightPeriod> = { manha: "morning", tarde: "afternoon", noite: "evening" };

/**
 * Period of the day stored on the practice (`payload_json.moment`); null without a period or with an invalid
 * payload.
 */
export function periodFromPayload(payload: string | null | undefined): InsightPeriod | null {
  if (!payload) return null;
  try {
    const moment = (JSON.parse(payload) as { moment?: unknown }).moment;
    return typeof moment === "string" ? (MOMENT_PERIOD[moment] ?? null) : null;
  } catch {
    return null;
  }
}

function normalizeInstant(value: string): Date {
  return new Date(/[zZ]|[+-]\d{2}:\d{2}$/.test(value) ? value : `${value.replace(" ", "T")}Z`);
}

/** Database rows → Rhythm days in the account time zone. Only the Rhythm counts in the patterns. */
export function insightInputFromRows(input: {
  today: string;
  timeZone: string;
  coverageStartedAt: string;
  itemEvents: RhythmEvent[];
  sourceEvents: RhythmSourceEvent[];
  completions: CompletionState[];
  pausedDays: Iterable<string>;
  periods: ReadonlyMap<string, InsightPeriod | null>;
  titles?: ReadonlyMap<string, string>;
  premium: boolean;
}): InsightInput {
  const rhythm = input.completions.filter((row) => row.active === 1 && row.source_type === "rhythm");
  const firstHour = new Map<string, number>();
  const marked = new Set<string>();
  for (const row of rhythm) {
    let occurrence: string | null = null;
    try {
      occurrence = occurrenceDate(parseKey(row.source_key).occurrenceKey);
    } catch {
      continue;
    }
    if (!occurrence || occurrence > input.today) continue;
    marked.add(occurrence);
    const wall = instantToZonedWall(normalizeInstant(row.completed_at), input.timeZone);
    // The time only counts when the check was made on the day itself (checking yesterday today says nothing about
    // yesterday).
    if (wall.date !== occurrence) continue;
    const hour = Number(wall.time.slice(0, 2));
    if (Number.isInteger(hour) && hour < (firstHour.get(occurrence) ?? 24)) firstHour.set(occurrence, hour);
  }
  const firstMarkDay = [...marked].sort()[0] ?? null;
  const ledger = rhythmLedger({
    from: addDays(input.today, -60),
    today: input.today,
    timeZone: input.timeZone,
    coverageStartedAt: input.coverageStartedAt,
    itemEvents: input.itemEvents,
    sourceEvents: input.sourceEvents,
    completions: rhythm,
  });
  return {
    today: input.today,
    days: ledger.map((day) => ({
      date: day.date,
      items: day.scheduled.map((entry) => ({ id: entry.item_id, done: entry.done })),
      firstHour: firstHour.get(day.date) ?? null,
    })),
    paused: new Set(input.pausedDays),
    periods: input.periods,
    titles: input.titles,
    observedDays: marked.size,
    firstMarkDay,
    premium: input.premium,
  };
}
