import type { TimetableConfigMutation } from "./schemas";
import {
  MAX_TIMETABLE_SLOTS,
  TIMETABLE_CYCLE_OPTIONS,
  readTimetable,
  timetableCycleDays,
  type TimetableSlot,
} from "./timetable";

export type TimetableMutationResult =
  | { ok: true; config: Record<string, unknown> }
  | {
      ok: false;
      error: "duplicate_id" | "limit_reached" | "invalid_time_range" | "invalid_cycle_day" | "slot_not_found";
    };

const normalized = (slot: TimetableSlot, cycleDay: number | undefined): Record<string, unknown> => ({
  id: slot.id,
  weekday: slot.weekday,
  ...(cycleDay !== undefined ? { cycle_day: cycleDay } : {}),
  start: slot.start,
  end: slot.end,
  label: slot.label.trim().slice(0, 120),
  detail: slot.detail.trim().slice(0, 120),
  ...(slot.discipline ? { discipline: slot.discipline } : {}),
});

const validCycleDays = (value: number): boolean => (TIMETABLE_CYCLE_OPTIONS as readonly number[]).includes(value);

export function mutateTimetableConfig(
  config: Record<string, unknown>,
  mutation: TimetableConfigMutation,
): TimetableMutationResult {
  const slots = readTimetable(config);
  const cycleDays = timetableCycleDays(config);
  switch (mutation.op) {
    case "set_cycle": {
      if (!validCycleDays(mutation.days)) return { ok: false, error: "invalid_cycle_day" };
      return {
        ok: true,
        config: {
          ...config,
          timetable_cycle_days: mutation.days,
          timetable_cycle_anchor: mutation.anchor,
        },
      };
    }
    case "add_slot": {
      if (mutation.slot.end && mutation.slot.end <= mutation.slot.start)
        return { ok: false, error: "invalid_time_range" };
      if (
        mutation.slot.cycle_day !== undefined &&
        (mutation.slot.cycle_day < 0 || mutation.slot.cycle_day >= cycleDays)
      )
        return { ok: false, error: "invalid_cycle_day" };
      const slot = {
        ...mutation.slot,
        label: mutation.slot.label.trim().slice(0, 120),
        detail: mutation.slot.detail.trim().slice(0, 120),
      };
      const existing = slots.find((entry) => entry.id === slot.id);
      if (existing)
        return JSON.stringify(existing) === JSON.stringify(slot)
          ? { ok: true, config }
          : { ok: false, error: "duplicate_id" };
      if (slots.length >= MAX_TIMETABLE_SLOTS) return { ok: false, error: "limit_reached" };
      return {
        ok: true,
        config: { ...config, timetable: [...(Array.isArray(config.timetable) ? config.timetable : []), slot] },
      };
    }
    case "update_slot": {
      const current = slots.find((entry) => entry.id === mutation.id);
      if (!current) return { ok: false, error: "slot_not_found" };
      const nextCycleDay = mutation.patch.cycle_day ?? current.cycle_day;
      if (nextCycleDay !== undefined && (nextCycleDay < 0 || nextCycleDay >= cycleDays))
        return { ok: false, error: "invalid_cycle_day" };
      const next: TimetableSlot = {
        ...current,
        ...(mutation.patch.weekday !== undefined ? { weekday: mutation.patch.weekday } : {}),
        ...(mutation.patch.cycle_day !== undefined ? { cycle_day: mutation.patch.cycle_day } : {}),
        ...(mutation.patch.start !== undefined ? { start: mutation.patch.start } : {}),
        ...(mutation.patch.end !== undefined ? { end: mutation.patch.end } : {}),
        ...(mutation.patch.label !== undefined ? { label: mutation.patch.label } : {}),
        ...(mutation.patch.detail !== undefined ? { detail: mutation.patch.detail } : {}),
      };
      if (next.end && next.end <= next.start) return { ok: false, error: "invalid_time_range" };
      return {
        ok: true,
        config: {
          ...config,
          timetable: slots.map((entry) =>
            entry.id === mutation.id ? normalized(next, nextCycleDay) : normalized(entry, entry.cycle_day),
          ),
        },
      };
    }
    case "delete_slot":
      return {
        ok: true,
        config: {
          ...config,
          timetable: slots
            .filter((entry) => entry.id !== mutation.id)
            .map((entry) => normalized(entry, entry.cycle_day)),
        },
      };
  }
}
