import { sourceKey } from "./keys";

// Task repetition. Additive format in payload.recurrence: {frequency, interval, days?, until?}.
//   • daily | weekly | monthly | yearly, every `interval` (1–365) periods, counting from the start date.
//   • weekly with `days` (0 = Sunday … 6 = Saturday): on those days, in the weeks (Monday to Sunday) that fall in
//     the interval; without `days`, the same weekday as the start date.
//   • `until` ('YYYY-MM-DD'): last possible date; after it the series ends.
// Completion remains per occurrence (taskCompletionKey), as before.
export type TaskRecurrenceFrequency = "daily" | "weekly" | "monthly" | "yearly";

export interface TaskRecurrence {
  frequency: TaskRecurrenceFrequency;
  interval: number;
  /** Weekly only: weekdays (0 = Sunday), sorted and without repetition. */
  days?: number[];
  /** Last possible date of the series. */
  until?: string;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const FREQUENCIES: readonly TaskRecurrenceFrequency[] = ["daily", "weekly", "monthly", "yearly"];

function isIsoDay(value: unknown): value is string {
  if (typeof value !== "string" || !ISO_DAY.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year!, month! - 1, day));
  return date.toISOString().slice(0, 10) === value;
}

function epochDay(iso: string): number {
  const [year, month, day] = iso.split("-").map(Number);
  return Math.floor(Date.UTC(year!, month! - 1, day) / 86_400_000);
}

function isoFromEpochDay(day: number): string {
  return new Date(day * 86_400_000).toISOString().slice(0, 10);
}

function addMonthsClamped(start: string, amount: number): string {
  const [year, month, day] = start.split("-").map(Number);
  const first = new Date(Date.UTC(year!, month! - 1 + amount, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(day!, lastDay)))
    .toISOString()
    .slice(0, 10);
}

export function taskRecurrence(payload: Record<string, unknown> | undefined): TaskRecurrence | null {
  if (!payload || !isIsoDay(payload.date) || !payload.recurrence || typeof payload.recurrence !== "object") return null;
  const raw = payload.recurrence as Record<string, unknown>;
  if (typeof raw.frequency !== "string" || !FREQUENCIES.includes(raw.frequency as TaskRecurrenceFrequency)) return null;
  const interval = raw.interval === undefined ? 1 : Number(raw.interval);
  if (!Number.isSafeInteger(interval) || interval < 1 || interval > 365) return null;
  const recurrence: TaskRecurrence = { frequency: raw.frequency as TaskRecurrenceFrequency, interval };
  if (recurrence.frequency === "weekly" && Array.isArray(raw.days)) {
    const days = [
      ...new Set(
        raw.days.filter((day): day is number => Number.isInteger(day) && (day as number) >= 0 && (day as number) <= 6),
      ),
    ].sort((a, b) => a - b);
    if (days.length) recurrence.days = days;
  }
  if (isIsoDay(raw.until) && raw.until >= (payload.date as string)) recurrence.until = raw.until;
  return recurrence;
}

/** Monday (epoch day) of the week that contains the epoch day. */
function mondayOf(day: number): number {
  // 1970-01-01 was a Thursday: (day + 3) % 7 gives 0 on Monday.
  return day - ((day + 3) % 7);
}

function skipped(payload: Record<string, unknown>, iso: string): boolean {
  return Array.isArray(payload.recurrence_skips) && payload.recurrence_skips.some((value) => value === iso);
}

export function nextTaskOccurrence(payload: Record<string, unknown> | undefined, onOrAfter: string): string {
  const recurrence = taskRecurrence(payload);
  if (!recurrence || !payload || !isIsoDay(onOrAfter)) return "";
  const next = occurrenceOnOrAfter(recurrence, payload, onOrAfter);
  return next && recurrence.until && next > recurrence.until ? "" : next;
}

function occurrenceOnOrAfter(recurrence: TaskRecurrence, payload: Record<string, unknown>, onOrAfter: string): string {
  const start = payload.date as string;
  let candidate = start;

  if (recurrence.frequency === "weekly" && recurrence.days) {
    const startDay = epochDay(start),
      startWeek = mondayOf(startDay);
    const limit = recurrence.until ? epochDay(recurrence.until) : Infinity;
    for (
      let day = Math.max(startDay, epochDay(onOrAfter)), guard = 0;
      day <= limit && guard < 7 * 366 * 2;
      day++, guard++
    ) {
      const weeks = (mondayOf(day) - startWeek) / 7;
      if (weeks % recurrence.interval !== 0) {
        day = mondayOf(day) + 6;
        continue;
      }
      const iso = isoFromEpochDay(day);
      if (recurrence.days.includes(new Date(day * 86_400_000).getUTCDay()) && !skipped(payload, iso)) return iso;
    }
    return "";
  }

  if (recurrence.frequency === "yearly") {
    const [startYear] = start.split("-").map(Number);
    const [targetYear] = onOrAfter.split("-").map(Number);
    let jumps = Math.max(0, Math.floor((targetYear! - startYear!) / recurrence.interval) - 1);
    candidate = addMonthsClamped(start, jumps * 12 * recurrence.interval);
    for (let guard = 0; (candidate < onOrAfter || skipped(payload, candidate)) && guard < 10_000; guard++) {
      jumps += 1;
      candidate = addMonthsClamped(start, jumps * 12 * recurrence.interval);
    }
    return candidate;
  }

  if (recurrence.frequency === "daily" || recurrence.frequency === "weekly") {
    const step = recurrence.interval * (recurrence.frequency === "weekly" ? 7 : 1);
    const diff = epochDay(onOrAfter) - epochDay(start);
    const jumps = diff <= 0 ? 0 : Math.ceil(diff / step);
    candidate = isoFromEpochDay(epochDay(start) + jumps * step);
    for (let guard = 0; skipped(payload, candidate) && guard < 10_000; guard++) {
      candidate = isoFromEpochDay(epochDay(candidate) + step);
    }
    return candidate;
  }

  const [startYear, startMonth] = start.split("-").map(Number);
  const [targetYear, targetMonth] = onOrAfter.split("-").map(Number);
  const monthDistance = (targetYear! - startYear!) * 12 + (targetMonth! - startMonth!);
  let jumps = Math.max(0, Math.floor(monthDistance / recurrence.interval));
  candidate = addMonthsClamped(start, jumps * recurrence.interval);
  while (candidate < onOrAfter || skipped(payload, candidate)) {
    jumps += 1;
    candidate = addMonthsClamped(start, jumps * recurrence.interval);
  }
  return candidate;
}

export function taskRecursOn(payload: Record<string, unknown> | undefined, iso: string): boolean {
  return !!taskRecurrence(payload) && nextTaskOccurrence(payload, iso) === iso;
}

export function taskCompletionKey(
  sourceId: string,
  itemId: string,
  payload: Record<string, unknown> | undefined,
  occurrenceIso: string,
): string {
  return taskRecurrence(payload) && isIsoDay(occurrenceIso)
    ? sourceKey(sourceId, occurrenceIso, itemId)
    : sourceKey(sourceId, itemId, itemId);
}
