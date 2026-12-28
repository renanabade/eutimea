// shared/recurrence.ts: RRULE-like recurrence engine, MATERIALIZED IN MEMORY.
//
// CONTRACTS.md §7: only the `calendar` source writes rows; never pre-write N occurrences.
// ARCHITECTURE.md §12: historically buggy (DST, count, modify-vs-cancel scope) →
// it is isolated here and MUST have tests (tests/recurrence.test.ts).
//
// We work only with local dates 'YYYY-MM-DD' (no times) for expansion: time and time zone are
// the responsibility of the display layer, not of the occurrence generator.

import { fromIso, isoDate } from "./occurrence";

export type Freq = "daily" | "weekly" | "monthly" | "yearly";

export interface Recurrence {
  freq: Freq;
  interval?: number; // every N periods (default 1)
  byDays?: number[]; // 0=Sun..6=Sat, weekly only
  until?: string; // 'YYYY-MM-DD' inclusive
  count?: number; // maximum occurrences (includes the first)
  // Additive fields (#75), for rules coming from .ics and Google. An old client that does not
  // know them falls back to the day of month of the 1st occurrence, without breaking.
  /** Weekday in the month (monthly/yearly): nth 1..5, -1..-5 (last, second to last) or 0 (all). */
  byWeekdayNth?: { day: number; nth: number }[];
  /** Days of the month (monthly/yearly): 1..31 or -1..-31 (counting from the end of the month). */
  byMonthDay?: number[];
  /** Months of the year (yearly): 1..12. */
  byMonth?: number[];
}

export type ExceptionAction = "cancel" | "modify";

export interface RecurrenceException {
  original_date: string; // 'YYYY-MM-DD' of the affected occurrence
  action: ExceptionAction;
  /** 'modify' that changes the occurrence's day ("This day" with a new date, RECURRENCE-ID in .ics). */
  moved_to?: string | null;
}

export interface Occurrence {
  date: string; // 'YYYY-MM-DD' on which the occurrence appears (the new day, if moved)
  original_date: string; // the day the rule generated: identity of the occurrence and exception key
  modified: boolean; // true if a 'modify' exception applies to this day
}

/** The new date stored in a 'modify' exception payload, if it is a valid day. */
export function exceptionMovedTo(payload: unknown): string | null {
  const date = payload && typeof payload === "object" ? (payload as { date?: unknown }).date : null;
  return typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
}

/**
 * Expands a series between [rangeStart, rangeEnd] (both inclusive, 'YYYY-MM-DD').
 * `start` is the date of the first occurrence (agenda_events.date). 'cancel' exceptions remove
 * the day; 'modify' ones mark it as modified (the content comes from agenda_exceptions.payload).
 */
export function expandSeries(
  start: string,
  rule: Recurrence | null,
  rangeStart: string,
  rangeEnd: string,
  exceptions: RecurrenceException[] = [],
): Occurrence[] {
  const moves = new Map(
    exceptions
      .filter((e) => e.action === "modify" && e.moved_to && e.moved_to !== e.original_date)
      .map((e) => [e.original_date, e.moved_to!]),
  );
  if (moves.size) {
    // A moved occurrence appears on the new day, even if the original day falls outside the window.
    const unmoved = exceptions.map((e) =>
      moves.has(e.original_date) ? { original_date: e.original_date, action: e.action } : e,
    );
    const inside = expandSeries(start, rule, rangeStart, rangeEnd, unmoved)
      .map((o) => (moves.has(o.original_date) ? { ...o, date: moves.get(o.original_date)! } : o))
      .filter((o) => o.date >= rangeStart && o.date <= rangeEnd);
    const seen = new Set(inside.map((o) => o.original_date));
    for (const [original, date] of moves) {
      if (seen.has(original) || date < rangeStart || date > rangeEnd) continue;
      if (expandSeries(start, rule, original, original, unmoved).length)
        inside.push({ date, original_date: original, modified: true });
    }
    return inside.sort((a, b) => a.date.localeCompare(b.date));
  }
  const cancelled = new Set(exceptions.filter((e) => e.action === "cancel").map((e) => e.original_date));
  const modified = new Set(exceptions.filter((e) => e.action === "modify").map((e) => e.original_date));

  const toOcc = (date: string): Occurrence => ({ date, original_date: date, modified: modified.has(date) });

  // Single event (no rule): appears if it falls in the window and was not cancelled.
  if (!rule) {
    if (start >= rangeStart && start <= rangeEnd && !cancelled.has(start)) {
      return [toOcc(start)];
    }
    return [];
  }

  const interval = Math.max(1, rule.interval ?? 1);
  const out: Occurrence[] = [];
  let emitted = 0;
  let cursor = fromIso(start);
  const endIso = rule.until && rule.until < rangeEnd ? rule.until : rangeEnd;

  // Start at the WINDOW, not at the series start. Nothing before `rangeStart` is emitted, and matchesRule
  // always computes the phase from `start`, so scanning day by day from the beginning was wasted work
  // AND a silent bug: a series older than ~27 years (HARD_CAP days) died before reaching the requested
  // window and VANISHED from the screen. It did not come from the UI, which writes birthdays in the current
  // year, but from import: .ics and Google bring the real start date.
  // With `count` the step still goes from the beginning: there the count is of the RULE's occurrences (even
  // cancelled ones and those outside the window), so skipping ahead would give the wrong number.
  if (rule.count == null && start < rangeStart) cursor = fromIso(rangeStart);

  // Safety limit against pathological rules (e.g. until absent + count absent).
  const HARD_CAP = 10_000;
  for (let guard = 0; guard < HARD_CAP; guard++) {
    const cur = isoDate(cursor);
    if (cur > endIso) break;
    if (rule.count != null && emitted >= rule.count) break;

    const matches = matchesRule(cursor, start, rule, interval);
    if (matches) {
      emitted++; // count counts occurrences of the RULE, even cancelled ones or outside the window
      if (cur >= rangeStart && !cancelled.has(cur)) out.push(toOcc(cur));
    }

    cursor = advance(cursor);
  }
  return out;
}

function matchesRule(cursor: Date, start: string, rule: Recurrence, interval: number): boolean {
  switch (rule.freq) {
    case "daily":
      return daysBetween(start, isoDate(cursor)) % interval === 0;
    case "weekly": {
      const byDays = rule.byDays && rule.byDays.length > 0 ? rule.byDays : [fromIso(start).getDay()];
      if (!byDays.includes(cursor.getDay())) return false;
      const weeks = Math.floor(daysBetween(weekStart(start), isoDate(weekStartDate(cursor))) / 7);
      return weeks % interval === 0;
    }
    case "monthly": {
      const s = fromIso(start);
      const months = (cursor.getFullYear() - s.getFullYear()) * 12 + (cursor.getMonth() - s.getMonth());
      if (months < 0 || months % interval !== 0) return false;
      if (rule.byWeekdayNth?.length || rule.byMonthDay?.length) return matchesDayInMonth(cursor, rule);
      return cursor.getDate() === s.getDate();
    }
    case "yearly": {
      if (rule.byMonth?.length || rule.byWeekdayNth?.length || rule.byMonthDay?.length) {
        const s = fromIso(start);
        const years = cursor.getFullYear() - s.getFullYear();
        if (years < 0 || years % interval !== 0) return false;
        const months = rule.byMonth?.length ? rule.byMonth : [s.getMonth() + 1];
        if (!months.includes(cursor.getMonth() + 1)) return false;
        if (rule.byWeekdayNth?.length || rule.byMonthDay?.length) return matchesDayInMonth(cursor, rule);
        return cursor.getDate() === s.getDate();
      }
      // Birthday: same month+day, every `interval` years. Since we step one day at a time,
      // matchesRule only needs to say whether THIS cursor is an occurrence.
      const s = fromIso(start);
      const years = cursor.getFullYear() - s.getFullYear();
      if (years < 0 || years % interval !== 0) return false;
      const sMonth = s.getMonth();
      const sDay = s.getDate();
      if (cursor.getMonth() === sMonth && cursor.getDate() === sDay) return true;
      // Feb 29: in a NON-leap year the day does not exist → the occurrence falls on Feb 28.
      // (Explicit choice, like iOS/Google: move earlier to the last day of February,
      // never skip to March 1.) Fires only when the birthday is Feb 29, the cursor year is not a leap
      // year and the cursor is exactly Feb 28.
      if (
        sMonth === 1 &&
        sDay === 29 &&
        cursor.getMonth() === 1 &&
        cursor.getDate() === 28 &&
        !isLeapYear(cursor.getFullYear())
      ) {
        return true;
      }
      return false;
    }
  }
}

function daysInMonth(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth() + 1, 0, 12).getDate();
}

/** Does the cursor fall on one of the requested days of the month (BYDAY with ordinal or BYMONTHDAY)? */
function matchesDayInMonth(cursor: Date, rule: Recurrence): boolean {
  const day = cursor.getDate();
  const last = daysInMonth(cursor);
  if (rule.byMonthDay?.length && !rule.byMonthDay.some((n) => (n > 0 ? n : last + n + 1) === day)) return false;
  if (rule.byWeekdayNth?.length) {
    const fromStart = Math.ceil(day / 7);
    const fromEnd = -Math.ceil((last - day + 1) / 7);
    return rule.byWeekdayNth.some(
      ({ day: weekday, nth }) => weekday === cursor.getDay() && (nth === 0 || nth === fromStart || nth === fromEnd),
    );
  }
  return true;
}

// RRULE (RFC 5545) <-> Recurrence. A single reader and writer, used by .ics and by Google:
// before, each had its own, and Google's threw away the ordinal ("2nd Tuesday" became "every Tuesday").

const RRULE_DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/** Reads the value of an RRULE (without the "RRULE:"). `supported: false` when the rule does not fit here. */
export function parseRrule(value: string): { rule: Recurrence | null; supported: boolean } {
  const fields: Record<string, string> = {};
  for (const part of value.split(";")) {
    const at = part.indexOf("=");
    if (at > 0) fields[part.slice(0, at).toUpperCase()] = part.slice(at + 1).toUpperCase();
  }
  const allowed = new Set(["FREQ", "INTERVAL", "BYDAY", "BYMONTHDAY", "BYMONTH", "UNTIL", "COUNT", "WKST"]);
  if (Object.keys(fields).some((key) => !allowed.has(key))) return { rule: null, supported: false };
  const freq = fields.FREQ?.toLowerCase() as Freq | undefined;
  if (!freq || !["daily", "weekly", "monthly", "yearly"].includes(freq)) return { rule: null, supported: false };
  const rule: Recurrence = { freq };
  const int = (text: string | undefined) => (text !== undefined && /^[+-]?\d+$/.test(text) ? Number(text) : NaN);
  if (fields.INTERVAL !== undefined) {
    const interval = int(fields.INTERVAL);
    if (!Number.isInteger(interval) || interval < 1 || interval > 365) return { rule: null, supported: false };
    if (interval > 1) rule.interval = interval;
  }
  if (fields.COUNT !== undefined) {
    const count = int(fields.COUNT);
    if (!Number.isInteger(count) || count < 1 || count > 1000) return { rule: null, supported: false };
    rule.count = count;
  }
  if (fields.UNTIL) {
    if (!/^\d{8}/.test(fields.UNTIL)) return { rule: null, supported: false };
    rule.until = `${fields.UNTIL.slice(0, 4)}-${fields.UNTIL.slice(4, 6)}-${fields.UNTIL.slice(6, 8)}`;
  }
  if (fields.BYDAY) {
    const tokens = fields.BYDAY.split(",").map((token) => /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(token));
    if (tokens.some((match) => !match)) return { rule: null, supported: false };
    const parsed = tokens.map((match) => ({
      nth: match![1] ? Number(match![1]) : 0,
      day: RRULE_DAYS.indexOf(match![2]!),
    }));
    if (parsed.some(({ nth }) => nth < -5 || nth > 5)) return { rule: null, supported: false };
    if (freq === "weekly") {
      if (parsed.some(({ nth }) => nth !== 0)) return { rule: null, supported: false };
      rule.byDays = parsed.map(({ day }) => day);
    } else if (freq === "monthly" || freq === "yearly") {
      rule.byWeekdayNth = parsed;
    } else {
      return { rule: null, supported: false };
    }
  }
  if (fields.BYMONTHDAY) {
    if (freq !== "monthly" && freq !== "yearly") return { rule: null, supported: false };
    const days = fields.BYMONTHDAY.split(",").map(int);
    if (days.some((d) => !Number.isInteger(d) || d === 0 || d < -31 || d > 31)) return { rule: null, supported: false };
    rule.byMonthDay = days;
  }
  if (fields.BYMONTH) {
    if (freq !== "yearly") return { rule: null, supported: false };
    const months = fields.BYMONTH.split(",").map(int);
    if (months.some((m) => !Number.isInteger(m) || m < 1 || m > 12)) return { rule: null, supported: false };
    rule.byMonth = months;
  }
  return { rule, supported: true };
}

/** Writes the RRULE value. `untilSuffix` is what Google requires after the date (e.g. "T235959Z"). */
export function formatRrule(rule: Recurrence, untilSuffix = ""): string {
  const parts = [`FREQ=${rule.freq.toUpperCase()}`];
  if (rule.interval && rule.interval !== 1) parts.push(`INTERVAL=${rule.interval}`);
  if (rule.byDays?.length) parts.push(`BYDAY=${rule.byDays.map((day) => RRULE_DAYS[day]).join(",")}`);
  else if (rule.byWeekdayNth?.length)
    parts.push(`BYDAY=${rule.byWeekdayNth.map(({ day, nth }) => `${nth || ""}${RRULE_DAYS[day]}`).join(",")}`);
  if (rule.byMonthDay?.length) parts.push(`BYMONTHDAY=${rule.byMonthDay.join(",")}`);
  if (rule.byMonth?.length) parts.push(`BYMONTH=${rule.byMonth.join(",")}`);
  if (rule.until) parts.push(`UNTIL=${rule.until.replace(/-/g, "")}${untilSuffix}`);
  if (rule.count) parts.push(`COUNT=${rule.count}`);
  return parts.join(";");
}

/** Leap year (Gregorian): divisible by 4, except centuries not divisible by 400. */
function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

// We ALWAYS step one day at a time and let matchesRule filter: simple and DST-proof.
// (Jumping month by month for monthly was considered and discarded; HARD_CAP limits the cost.)
function advance(cursor: Date): Date {
  const next = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate(), 12, 0, 0, 0);
  next.setDate(next.getDate() + 1);
  return next;
}

function daysBetween(aIso: string, bIso: string): number {
  const MS = 86_400_000;
  return Math.round((fromIso(bIso).getTime() - fromIso(aIso).getTime()) / MS);
}

function weekStartDate(d: Date): Date {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12, 0, 0, 0);
  const diffToMonday = (copy.getDay() + 6) % 7;
  copy.setDate(copy.getDate() - diffToMonday);
  return copy;
}
function weekStart(iso: string): string {
  return isoDate(weekStartDate(fromIso(iso)));
}
