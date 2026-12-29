import type { PlannerConfigMutation } from "./schemas";
import { isoDate } from "./occurrence";
import { configPausedOn } from "./routinePause";
import {
  MAX_CLASS_SLOTS,
  readClasses,
  readTimetable,
  timetableOnDate,
  type ClassSlot,
  type TimetableSlot,
} from "./timetable";

export const MAX_PLANNER_DISCIPLINES = 80;

interface Discipline {
  key: string;
  label: string;
  color: string;
  [key: string]: unknown;
}

export type PlannerMutationResult =
  | { ok: true; config: Record<string, unknown> }
  | {
      ok: false;
      error:
        | "discipline_not_found"
        | "duplicate_id"
        | "limit_reached"
        | "invalid_time_range"
        | "invalid_discipline"
        | "period_not_found"
        | "invalid_period";
    };

export const MAX_PLANNER_PERIODS = 40;
export interface PlannerPeriod {
  id: string;
  label: string;
  start: string;
  end: string;
}

export function readPeriods(config: Record<string, unknown>): PlannerPeriod[] {
  if (!Array.isArray(config.periods)) return [];
  return config.periods
    .filter(
      (value): value is PlannerPeriod =>
        !!value &&
        typeof value === "object" &&
        typeof (value as PlannerPeriod).id === "string" &&
        typeof (value as PlannerPeriod).start === "string" &&
        typeof (value as PlannerPeriod).end === "string",
    )
    .map((period) => ({ ...period, label: typeof period.label === "string" ? period.label : period.id }));
}

/**
 * Term in effect on the day: the one containing the date; else the last one already started; else the next.
 *  With no terms, null: the source works as it always has.
 */
export function activePlannerPeriod(config: Record<string, unknown>, day: string): PlannerPeriod | null {
  const periods = readPeriods(config).sort((a, b) => a.start.localeCompare(b.start));
  return (
    periods.find((p) => p.start <= day && day <= p.end) ??
    periods.filter((p) => p.start <= day).at(-1) ??
    periods[0] ??
    null
  );
}

/** Key and term of each subject, without the texts. */
export function readDisciplinePeriods(config: Record<string, unknown>): { key: string; period?: string }[] {
  return readDisciplines(config).map((d) => ({
    key: d.key,
    ...(typeof d.period === "string" ? { period: d.period } : {}),
  }));
}

/** Is the subject valid in the term? A subject with no term is valid in all. */
export function disciplineInPeriod(discipline: { period?: unknown }, period: PlannerPeriod | null): boolean {
  return !period || typeof discipline.period !== "string" || discipline.period === period.id;
}

/** Classes and times of a date: the cycle decides the day, and a subject of another term is left out. */
export function timetableForDate(config: Record<string, unknown>, date: Date): TimetableSlot[] {
  if (configPausedOn(config, isoDate(date))) return [];
  const period = activePlannerPeriod(config, isoDate(date));
  const outside = new Set(
    readDisciplinePeriods(config)
      .filter((d) => !disciplineInPeriod(d, period))
      .map((d) => d.key),
  );
  return timetableOnDate(
    readTimetable(config).filter((slot) => !outside.has(slot.discipline ?? "")),
    date,
    config,
  );
}

function readDisciplines(config: Record<string, unknown>): Discipline[] {
  if (!Array.isArray(config.disciplines)) return [];
  return config.disciplines.filter((value): value is Discipline => {
    if (!value || typeof value !== "object") return false;
    const row = value as Record<string, unknown>;
    return typeof row.key === "string" && typeof row.label === "string" && typeof row.color === "string";
  });
}

function sameSlot(a: ClassSlot, b: ClassSlot): boolean {
  return (
    a.id === b.id &&
    a.discipline === b.discipline &&
    a.weekday === b.weekday &&
    a.start === b.start &&
    a.end === b.end &&
    a.room === b.room
  );
}

function normalizedSlot(slot: ClassSlot): ClassSlot {
  return { ...slot, room: slot.room.trim().slice(0, 80) };
}

function appendClass(
  config: Record<string, unknown>,
  slot: ClassSlot,
  disciplines: Discipline[],
): PlannerMutationResult {
  if (!disciplines.some((entry) => entry.key === slot.discipline)) return { ok: false, error: "discipline_not_found" };
  if (slot.end && slot.end <= slot.start) return { ok: false, error: "invalid_time_range" };
  const classes = readClasses(config);
  const nextSlot = normalizedSlot(slot);
  const existing = classes.find((entry) => entry.id === slot.id);
  if (existing) return sameSlot(existing, nextSlot) ? { ok: true, config } : { ok: false, error: "duplicate_id" };
  if (classes.length >= MAX_CLASS_SLOTS) return { ok: false, error: "limit_reached" };
  return { ok: true, config: { ...config, classes: [...classes, nextSlot] } };
}

/**
 * Applies a narrow intent over the newest config read from the database. It knows neither HTTP nor D1,
 * so the same rule is tested without mocks and can be replayed after an optimistic conflict.
 */
export function mutatePlannerConfig(
  config: Record<string, unknown>,
  mutation: PlannerConfigMutation,
): PlannerMutationResult {
  const disciplines = readDisciplines(config);
  switch (mutation.op) {
    case "set_study":
      return {
        ok: true,
        config: {
          ...config,
          study_unit: mutation.study_unit,
          study_unit_custom: mutation.study_unit_custom.trim().slice(0, 80),
          study_period: mutation.study_period,
          study_period_custom: mutation.study_period_custom.trim().slice(0, 80),
        },
      };
    case "add_discipline": {
      const existing = disciplines.find((entry) => entry.key === mutation.discipline.key);
      if (existing) {
        const same = existing.label === mutation.discipline.label && existing.color === mutation.discipline.color;
        return same ? { ok: true, config } : { ok: false, error: "duplicate_id" };
      }
      if (disciplines.length >= MAX_PLANNER_DISCIPLINES) return { ok: false, error: "limit_reached" };
      return { ok: true, config: { ...config, disciplines: [...disciplines, mutation.discipline] } };
    }
    case "update_discipline": {
      if (!disciplines.some((entry) => entry.key === mutation.key)) return { ok: false, error: "discipline_not_found" };
      const { op: _op, key, period, notebook, ...patch } = mutation;
      if (typeof period === "string" && !readPeriods(config).some((entry) => entry.id === period))
        return { ok: false, error: "period_not_found" };
      return {
        ok: true,
        config: {
          ...config,
          disciplines: disciplines.map((entry) => {
            if (entry.key !== key) return entry;
            const next: Discipline = { ...entry, ...patch };
            if (period === null) delete next.period;
            else if (period !== undefined) next.period = period;
            if (notebook === null) delete next.notebook;
            else if (notebook !== undefined) next.notebook = notebook;
            return next;
          }),
        },
      };
    }
    case "delete_discipline":
      if (!disciplines.some((entry) => entry.key === mutation.key)) return { ok: true, config };
      return {
        ok: true,
        config: {
          ...config,
          disciplines: disciplines.filter((entry) => entry.key !== mutation.key),
          classes: readClasses(config).filter((slot) => slot.discipline !== mutation.key),
        },
      };
    case "set_pause": {
      const { pause: _pause, ...rest } = config;
      if (!mutation.pause) return { ok: true, config: rest };
      const { from, until } = mutation.pause;
      if (until !== null && until < from) return { ok: false, error: "invalid_period" };
      return { ok: true, config: { ...rest, pause: { from, until } } };
    }
    case "add_period": {
      const periods = readPeriods(config);
      if (mutation.period.end < mutation.period.start) return { ok: false, error: "invalid_period" };
      const existing = periods.find((entry) => entry.id === mutation.period.id);
      if (existing)
        return existing.label === mutation.period.label &&
          existing.start === mutation.period.start &&
          existing.end === mutation.period.end
          ? { ok: true, config }
          : { ok: false, error: "duplicate_id" };
      if (periods.length >= MAX_PLANNER_PERIODS) return { ok: false, error: "limit_reached" };
      const adopted = mutation.adopt_unassigned
        ? disciplines.map((entry) =>
            typeof entry.period === "string" ? entry : { ...entry, period: mutation.period.id },
          )
        : disciplines;
      return { ok: true, config: { ...config, periods: [...periods, mutation.period], disciplines: adopted } };
    }
    case "update_period": {
      const periods = readPeriods(config),
        current = periods.find((entry) => entry.id === mutation.id);
      if (!current) return { ok: false, error: "period_not_found" };
      const { op: _op, id, ...patch } = mutation;
      const next = { ...current, ...patch };
      if (next.end < next.start) return { ok: false, error: "invalid_period" };
      return { ok: true, config: { ...config, periods: periods.map((entry) => (entry.id === id ? next : entry)) } };
    }
    case "delete_period":
      // The term's subjects apply to all again: nothing disappears because the term was deleted.
      return {
        ok: true,
        config: {
          ...config,
          periods: readPeriods(config).filter((entry) => entry.id !== mutation.id),
          disciplines: disciplines.map((entry) => {
            if (entry.period !== mutation.id) return entry;
            const { period: _period, ...rest } = entry;
            return rest as Discipline;
          }),
        },
      };
    case "add_class":
      return appendClass(config, mutation.slot, disciplines);
    case "delete_class":
      return {
        ok: true,
        config: { ...config, classes: readClasses(config).filter((slot) => slot.id !== mutation.id) },
      };
    case "add_discipline_class": {
      if (mutation.slot.discipline !== mutation.discipline.key) return { ok: false, error: "invalid_discipline" };
      const added = mutatePlannerConfig(config, { op: "add_discipline", discipline: mutation.discipline });
      return added.ok ? appendClass(added.config, mutation.slot, readDisciplines(added.config)) : added;
    }
  }
}
