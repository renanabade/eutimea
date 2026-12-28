// shared/planner.ts: the SCHEDULING engine of Studies (planner): from ONE registration choice,
// it generates the concrete DATES at once (ends "registering everything by hand"). Pure and testable; the client
// only materializes each date into a planner item. No new table or column: each date becomes an item with
// payload.date.
//
// SPACED REVIEW: from the study day, the established intervals D+1/D+3/D+7/D+14/D+30 (memory
// science: SuperMemo/Leitner). Day 0 is the study; the next 5 are the reviews. Opt-in, editable, no nagging.

import { isoDate } from "./occurrence";
import type { SourceItem } from "./types";

export type RepeatMode = "once" | "weekly" | "everyN" | "spaced";

/** offsets in days: 0 = today's study; 1,3,7,14,30 = the 5 reviews. */
export const SPACED_OFFSETS = [0, 1, 3, 7, 14, 30] as const;

const HORIZON_DAYS = 8 * 7; // recurrence generates up to ~8 weeks ahead (bounded, does not explode)
const MAX_ITEMS = 40;

export interface RepeatInput {
  endDate?: string;
  reviewOffsets?: number[];
  mode: RepeatMode;
  weekdays?: number[]; // 0=Sun … 6=Sat (used in weekly)
  everyN?: number; // used in everyN
}

/** ISO + n days, at noon (avoids the DST edge). Pure. */
export function addDays(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(y!, m! - 1, d!, 12, 0, 0, 0);
  dt.setDate(dt.getDate() + n);
  return isoDate(dt);
}

function weekdayOf(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y!, m! - 1, d!, 12).getDay();
}

/**
 * The ISO dates of a registration, starting at `startIso`. ALWAYS at least [startIso].
 * - once → [start]
 * - spaced → start + the 5 reviews (D+1…D+30)
 * - everyN → start, start+n, … (up to ~8 weeks / MAX_ITEMS)
 * - weekly → the chosen weekdays, from start onwards (up to ~8 weeks / MAX_ITEMS)
 */
export function planDates(startIso: string, cfg: RepeatInput): string[] {
  const end = cfg.endDate && /^\d{4}-\d{2}-\d{2}$/.test(cfg.endDate) ? cfg.endDate : undefined;
  if (end && end < startIso) return [];
  const horizon = end
    ? Math.min(3660, Math.max(0, Math.round((Date.parse(end) - Date.parse(startIso)) / 86400000)))
    : HORIZON_DAYS;
  const maximum = end ? 500 : MAX_ITEMS;
  if (cfg.mode === "once") return [startIso];
  if (cfg.mode === "spaced") {
    const offsets = cfg.reviewOffsets ?? [...SPACED_OFFSETS];
    return [...new Set([0, ...offsets.filter((n) => Number.isInteger(n) && n >= 0 && n <= 3660)])]
      .sort((a, b) => a - b)
      .map((o) => addDays(startIso, o))
      .filter((date) => !end || date <= end)
      .slice(0, 500);
  }

  if (cfg.mode === "everyN") {
    const n = Math.max(1, Math.min(60, Math.round(cfg.everyN ?? 1)));
    const out: string[] = [];
    for (let i = 0; i * n <= horizon && out.length < maximum; i++) out.push(addDays(startIso, i * n));
    return out;
  }

  // weekly
  const days = [...new Set((cfg.weekdays ?? []).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))];
  if (days.length === 0) return [startIso];
  const out: string[] = [];
  for (let i = 0; i <= horizon && out.length < maximum; i++) {
    const iso = addDays(startIso, i);
    if (days.includes(weekdayOf(iso))) out.push(iso);
  }
  return out.length ? out : [startIso];
}

/**
 * Cuts the reviews that fall AFTER the exam. Reviewing material that was already tested is not study,
 * it is a reminder of something that passed, and a D+1…D+30 series booked 20 days before the exam fills
 * Today with useless items precisely the following week, when the person has moved on.
 *
 * The first date (the study itself) is NEVER cut: if the exam is tomorrow, studying today still makes
 * complete sense; what does not is the review 30 days from now.
 * With no known exam (`examIso` null), returns the whole series.
 */
export function trimToExam(dates: string[], examIso: string | null): string[] {
  if (!examIso || dates.length <= 1) return dates;
  const kept = dates.filter((d, i) => i === 0 || d <= examIso);
  return kept.length ? kept : [dates[0]!];
}

/** Nearest ALREADY registered exam of this subject, from `startIso` (or null). */
export function nextExamOf(items: Pick<SourceItem, "payload">[], discipline: string, startIso: string): string | null {
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  return (
    items
      .filter(
        (it) => it.payload.exam && text(it.payload.discipline) === discipline && text(it.payload.date) >= startIso,
      )
      .map((it) => text(it.payload.date))
      .sort()[0] ?? null
  );
}

/**
 * The dates a Studies registration WRITES. The button counter ("Create N activities") and the
 * write use this same function, with the same limit and the same cut at the subject's exam.
 */
export function studySeriesDates(
  startIso: string,
  cfg: RepeatInput,
  items: Pick<SourceItem, "payload">[],
  discipline: string,
): string[] {
  return trimToExam(planDates(startIso, cfg), nextExamOf(items, discipline, startIso));
}

/** Short label of a spaced review ("d+3"). i = index into SPACED_OFFSETS. */
export function spacedLabel(i: number): string {
  const o = SPACED_OFFSETS[i];
  return o == null || o === 0 ? "" : `d+${o}`;
}

/**
 * The spaced review embedded in the item (payload.rev), or null if the item is not a review.
 * `i` is the index into SPACED_OFFSETS (1…5 → d+1…d+30); `of` is the total reviews in the series.
 * Single source so the Studies page AND the Today card read the same thing.
 */
export function revOf(item: SourceItem): { i: number; of: number } | null {
  const r = (item.payload as { rev?: unknown }).rev;
  if (r && typeof r === "object" && typeof (r as { i?: unknown }).i === "number") {
    return { i: (r as { i: number }).i, of: Number((r as { of?: number }).of) || 0 };
  }
  return null;
}
