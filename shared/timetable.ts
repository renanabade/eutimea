// shared/timetable.ts: canonical reading of TIMETABLE: fixed times belonging to a source.
//
// Why in the source CONFIG and not in an item: a class is not an activity to check off, it is the skeleton of the
// term/week. As an item, Today would gain checkboxes nobody asked for (an attendance score), exactly what the soul
// of the app refuses. A timetable is INFORMATION: it shows up, says the time and the detail, and that is it. The
// structure stays in the config; personal strings go to the source's encrypted map before reaching D1.
//
// The time is stored CANONICAL in 24h ("HH:MM"); whoever displays it formats by the account preference
// (`hour_cycle`), the same way as the Calendar. Room/teacher are the person's text and never go through i18n
// (CONTRACTS §8).
//
// The period of each class comes from `momentOfTime` (shared/engines.ts): the SAME rule as the Calendar and the
// rhythm. A second rule here would make the same class fall in the afternoon on the timetable and in the evening on
// Today.

import { momentOfTime, rhythmTime, type Moment } from "./engines";

export interface ClassSlot {
  id: string;
  discipline: string; // subject key in config.disciplines ("" = no subject)
  weekday: number; // 0=Sun … 6=Sat
  start: string; // "HH:MM"
  end: string; // "HH:MM", "" when the person did not want to set an end
  room: string; // room/building/teacher: user text
}

/**
 * Generic timetable slot. `label` and `detail` are the person's data; the optional link to a subject exists only
 * for the legacy Studies adapter.
 */
export interface TimetableSlot {
  id: string;
  weekday: number;
  /** Day within the cycle, counting from Monday. Absent in old weekly timetables. */
  cycle_day?: number;
  start: string;
  end: string;
  label: string;
  detail: string;
  discipline?: string;
}

/** Durations supported by the Timetable. 7 keeps the old format; the others repeat the whole cycle. */
export const TIMETABLE_CYCLE_OPTIONS = [7, 14, 21, 28] as const;
export const DEFAULT_TIMETABLE_CYCLE_DAYS = 7;
export type TimetableCycleDays = (typeof TIMETABLE_CYCLE_OPTIONS)[number];

/** Sanity ceiling: a term timetable does not go beyond this, and it avoids a giant config. */
export const MAX_CLASS_SLOTS = 80;
export const MAX_TIMETABLE_SLOTS = MAX_CLASS_SLOTS;

const isWeekday = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 6;
const isCycleDay = (v: unknown, days: number): v is number =>
  Number.isInteger(v) && (v as number) >= 0 && (v as number) < days;

export function timetableCycleDays(config: Record<string, unknown>): TimetableCycleDays {
  const value = config.timetable_cycle_days;
  return (TIMETABLE_CYCLE_OPTIONS as readonly number[]).includes(value as number)
    ? (value as TimetableCycleDays)
    : DEFAULT_TIMETABLE_CYCLE_DAYS;
}

export function timetableCycleAnchor(config: Record<string, unknown>): string | null {
  const value = config.timetable_cycle_anchor;
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

/** Monday is day 0 of the cycle; `weekday` remains 0=Sun…6=Sat for compatibility. */
export const cycleDayFromWeekday = (weekday: number) => (weekday + 6) % 7;
export const weekdayFromCycleDay = (cycleDay: number) => (cycleDay + 1) % 7;
export const timetableSlotCycleDay = (slot: TimetableSlot) => slot.cycle_day ?? cycleDayFromWeekday(slot.weekday);

/** Reads the timetable without breaking sources created before it. An invalid row is discarded, not corrected. */
export function readClasses(config: Record<string, unknown>): ClassSlot[] {
  const raw = config.classes;
  if (!Array.isArray(raw)) return [];
  const out: ClassSlot[] = [];
  for (const c of raw) {
    if (!c || typeof c !== "object") continue;
    const o = c as Record<string, unknown>;
    const start = rhythmTime(o.start);
    if (!start || !isWeekday(o.weekday) || typeof o.id !== "string" || !o.id) continue;
    const end = rhythmTime(o.end);
    out.push({
      id: o.id,
      discipline: typeof o.discipline === "string" ? o.discipline : "",
      weekday: o.weekday,
      start,
      // end before start is broken data: keeps the start and ignores the end, without "fixing" the person's time by
      // inventing a duration.
      end: end && end > start ? end : "",
      room: typeof o.room === "string" ? o.room.trim().slice(0, 80) : "",
    });
    if (out.length >= MAX_CLASS_SLOTS) break;
  }
  return out;
}

/**
 * Single reading of new timetables and the legacy Studies timetable. The legacy one is not duplicated: it is
 * adapted at the edge until the next specialized edit of the source itself.
 */
export function readTimetable(config: Record<string, unknown>): TimetableSlot[] {
  const raw = Array.isArray(config.timetable) ? config.timetable : config.classes;
  if (!Array.isArray(raw)) return [];
  const cycleDays = timetableCycleDays(config);
  const disciplines = new Map<string, string>();
  if (Array.isArray(config.disciplines)) {
    for (const value of config.disciplines) {
      if (!value || typeof value !== "object") continue;
      const row = value as Record<string, unknown>;
      if (typeof row.key === "string" && typeof row.label === "string") disciplines.set(row.key, row.label);
    }
  }
  const out: TimetableSlot[] = [];
  for (const value of raw) {
    if (!value || typeof value !== "object") continue;
    const row = value as Record<string, unknown>;
    const start = rhythmTime(row.start);
    const hasCycleDay = row.cycle_day !== undefined;
    const cycleDay = hasCycleDay && isCycleDay(row.cycle_day, cycleDays) ? row.cycle_day : undefined;
    const weekday = isWeekday(row.weekday)
      ? row.weekday
      : cycleDay !== undefined
        ? weekdayFromCycleDay(cycleDay)
        : null;
    if (!start || weekday === null || (hasCycleDay && cycleDay === undefined) || typeof row.id !== "string" || !row.id)
      continue;
    const end = rhythmTime(row.end);
    const discipline = typeof row.discipline === "string" ? row.discipline : undefined;
    const label =
      typeof row.label === "string" && row.label.trim()
        ? row.label.trim().slice(0, 120)
        : discipline
          ? (disciplines.get(discipline) ?? discipline)
          : "";
    if (!label) continue;
    const detailValue = typeof row.detail === "string" ? row.detail : typeof row.room === "string" ? row.room : "";
    out.push({
      id: row.id,
      weekday,
      ...(cycleDay !== undefined ? { cycle_day: cycleDay } : {}),
      start,
      end: end && end > start ? end : "",
      label,
      detail: detailValue.trim().slice(0, 120),
      ...(discipline ? { discipline } : {}),
    });
    if (out.length >= MAX_TIMETABLE_SLOTS) break;
  }
  return out;
}
export function timetableOnWeekday(slots: TimetableSlot[], weekday: number): TimetableSlot[] {
  return [...slots]
    .filter((slot) => slot.weekday === weekday)
    .sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end) || a.label.localeCompare(b.label));
}
export function timetableOnCycleDay(slots: TimetableSlot[], cycleDay: number): TimetableSlot[] {
  return [...slots]
    .filter((slot) => timetableSlotCycleDay(slot) === cycleDay)
    .sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end) || a.label.localeCompare(b.label));
}

function localNoon(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12);
}

function isoNoon(iso: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Reads a concrete date respecting the persisted start of the fortnightly cycle. */
export function timetableOnDate(slots: TimetableSlot[], date: Date, config: Record<string, unknown>): TimetableSlot[] {
  const cycleDays = timetableCycleDays(config);
  if (cycleDays === 7) return timetableOnWeekday(slots, date.getDay());
  const anchor = timetableCycleAnchor(config);
  const anchorDate = anchor ? isoNoon(anchor) : null;
  if (!anchorDate) return timetableOnCycleDay(slots, cycleDayFromWeekday(date.getDay()));
  const diff = Math.round((localNoon(date).getTime() - anchorDate.getTime()) / 86_400_000);
  const cycleDay = ((diff % cycleDays) + cycleDays) % cycleDays;
  return timetableOnCycleDay(slots, cycleDay);
}

/** Reading order of a day column: by start time, then by end. */
export function sortSlots(slots: ClassSlot[]): ClassSlot[] {
  return [...slots].sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
}

/** The classes of a weekday, in time order. */
export function classesOnWeekday(slots: ClassSlot[], weekday: number): ClassSlot[] {
  return sortSlots(slots.filter((s) => s.weekday === weekday));
}

/** The classes of a timetable cell (day × period), in time order. */
export function classesInCell(slots: ClassSlot[], weekday: number, moment: Moment): ClassSlot[] {
  return classesOnWeekday(slots, weekday).filter((s) => momentOfTime(s.start) === moment);
}

// The column order (account week start) comes from `weekdayOrderFrom` (src/features/calendar/weekStart.ts), the
// same one the Calendar uses. Two week rules would give a timetable starting on Monday and a calendar on Sunday in
// the same account.

/** The order of periods in the timetable. The renderer hides a period with no classes. */
export const TIMETABLE_MOMENTS: Moment[] = ["manha", "tarde", "noite"];

/**
 * The editable timetable keeps all three periods as creation entry points. In shared reading, periods without
 * classes stay quiet so as not to turn information into empty space.
 */
export function classMomentsForGrid(slots: ClassSlot[], editable: boolean): Moment[] {
  if (editable || slots.length === 0) return [...TIMETABLE_MOMENTS];
  return TIMETABLE_MOMENTS.filter((moment) => slots.some((slot) => momentOfTime(slot.start) === moment));
}
