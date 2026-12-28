import type { AgendaOccurrence } from "@shared/types";
import { zonedWallToInstant } from "@shared/zonedTime";

export const NATIVE_EVENT_OPEN = "eut:native-event-open";
export const NATIVE_NOTIFICATIONS_CHANGED = "eut:native-notifications-changed";
export const NATIVE_REMINDER_PREFERENCE_CHANGED = "eut:native-reminder-preference-changed";
export const NATIVE_REMINDER_LIMIT = 60; // iOS keeps at most 64 pending local notifications per app.
/** iOS shares those 64 with the app's own reminders (ios/App/Shared/NoticePlan.swift keeps 38). */
export const IOS_CALENDAR_REMINDER_LIMIT = 24;

export type NativeReminderExtra = {
  eutimeaReminder: 1;
  accountId: string;
  eventId: string;
  occurrenceDate: string;
  at: number;
};

export type NativeReminder = {
  id: number;
  title: string;
  body: string;
  schedule: { at: Date };
  extra: NativeReminderExtra;
};

export interface NativeReminderAdapter {
  getPending(): Promise<NativeReminder[]>;
  cancel(ids: number[]): Promise<void>;
  schedule(items: NativeReminder[]): Promise<void>;
}

function localInstant(date: string, time: string): Date {
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  return new Date(year!, month! - 1, day!, hour!, minute!, 0, 0);
}

/** The canonical date is always the occurrence's original date, never its viewer projection. */
export function nativeReminderTime(occurrence: AgendaOccurrence, leadMinutes = 10): Date {
  if (occurrence.all_day || !occurrence.start_time) return localInstant(occurrence.date, "08:00");
  const start = occurrence.time_zone
    ? zonedWallToInstant(occurrence.date, occurrence.start_time, occurrence.time_zone)
    : localInstant(occurrence.date, occurrence.start_time);
  return new Date(start.getTime() - leadMinutes * 60_000);
}

function stableId(key: string): number {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) & 0x7fffffff;
}

function identity(accountId: string, occurrence: AgendaOccurrence): string {
  return `${accountId}\0${occurrence.event_id}\0${occurrence.date}`;
}

/** Plan only future, unique occurrences. No personal text is persisted in browser storage. */
export function planNativeReminders(
  occurrences: AgendaOccurrence[],
  accountId: string,
  now: Date,
  limit = NATIVE_REMINDER_LIMIT,
  labels: { timed: (minutes: number) => string; allDay: string } = {
    timed: (minutes) => (minutes === 0 ? "Agora" : `Em ${minutes} minutos`),
    allDay: "Hoje, às 8h",
  },
  leadMinutesForEvent: (eventId: string) => number = () => 10,
): NativeReminder[] {
  const unique = new Map<string, { occurrence: AgendaOccurrence; at: Date; lead: number }>();
  for (const occurrence of occurrences) {
    const lead = leadMinutesForEvent(occurrence.event_id);
    const at = nativeReminderTime(occurrence, [0, 5, 10, 15, 30, 60].includes(lead) ? lead : 10);
    if (!Number.isFinite(at.getTime()) || at.getTime() <= now.getTime()) continue;
    const key = identity(accountId, occurrence);
    if (!unique.has(key)) unique.set(key, { occurrence, at, lead });
  }
  const selected = [...unique.entries()]
    .sort((a, b) => a[1].at.getTime() - b[1].at.getTime() || a[0].localeCompare(b[0]))
    .slice(0, Math.max(0, Math.min(limit, NATIVE_REMINDER_LIMIT)));
  const used = new Set<number>();
  return selected.map(([key, { occurrence, at, lead }]) => {
    let id = stableId(key);
    while (used.has(id)) id = (id + 1) & 0x7fffffff;
    used.add(id);
    return {
      id,
      title: occurrence.title,
      body: occurrence.all_day || !occurrence.start_time ? labels.allDay : labels.timed(lead),
      schedule: { at },
      extra: {
        eutimeaReminder: 1,
        accountId,
        eventId: occurrence.event_id,
        occurrenceDate: occurrence.date,
        at: at.getTime(),
      },
    };
  });
}

const LEAD_KEY = "eut:native-reminder-leads:v1:";
export const NATIVE_LEAD_OPTIONS = [0, 5, 10, 15, 30, 60] as const;
export function getNativeReminderLead(accountId: string, eventId: string): number {
  try {
    const value = JSON.parse(localStorage.getItem(LEAD_KEY + accountId) ?? "{}") as Record<string, unknown>;
    const lead = value[eventId];
    return typeof lead === "number" && (NATIVE_LEAD_OPTIONS as readonly number[]).includes(lead) ? lead : 10;
  } catch {
    return 10;
  }
}
export function setNativeReminderLead(accountId: string, eventId: string, minutes: number): void {
  if (!(NATIVE_LEAD_OPTIONS as readonly number[]).includes(minutes)) throw new Error("invalid_reminder_lead");
  const key = LEAD_KEY + accountId;
  let values: Record<string, number> = {};
  try {
    values = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, number>;
  } catch {
    /* recover malformed preference */
  }
  if (minutes === 10) delete values[eventId];
  else values[eventId] = minutes;
  localStorage.setItem(key, JSON.stringify(values));
  window.dispatchEvent(new Event(NATIVE_REMINDER_PREFERENCE_CHANGED));
}
export function clearNativeReminderLeads(accountId: string): void {
  try {
    localStorage.removeItem(LEAD_KEY + accountId);
  } catch {
    /* storage may be unavailable */
  }
}

function isOurs(value: NativeReminder): boolean {
  return value.extra?.eutimeaReminder === 1;
}

function sameReminder(a: NativeReminder, b: NativeReminder): boolean {
  return (
    a.id === b.id &&
    a.title === b.title &&
    a.body === b.body &&
    a.extra?.accountId === b.extra.accountId &&
    a.extra?.eventId === b.extra.eventId &&
    a.extra?.occurrenceDate === b.extra.occurrenceDate &&
    a.extra?.at === b.extra.at
  );
}

/** Device pending state is the source of truth across restarts and account switches. */
export async function reconcileNativeReminders(
  adapter: NativeReminderAdapter,
  desired: NativeReminder[],
): Promise<void> {
  const pending = (await adapter.getPending()).filter(isOurs);
  const wanted = new Map(desired.map((item) => [item.id, item]));
  const obsolete = pending.filter((item) => !wanted.has(item.id) || !sameReminder(item, wanted.get(item.id)!));
  if (obsolete.length) await adapter.cancel(obsolete.map((item) => item.id));
  const fresh = desired.filter((item) => !pending.some((old) => sameReminder(old, item)));
  // Small batches avoid overwhelming the native bridge and make partial failure retryable.
  for (let offset = 0; offset < fresh.length; offset += 16) await adapter.schedule(fresh.slice(offset, offset + 16));
}

export function readNativeReminderOpen(extra: unknown): Omit<NativeReminderExtra, "at"> | null {
  if (!extra || typeof extra !== "object") return null;
  const value = extra as Partial<NativeReminderExtra>;
  if (
    value.eutimeaReminder !== 1 ||
    typeof value.accountId !== "string" ||
    typeof value.eventId !== "string" ||
    typeof value.occurrenceDate !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value.occurrenceDate)
  )
    return null;
  return {
    eutimeaReminder: 1,
    accountId: value.accountId,
    eventId: value.eventId,
    occurrenceDate: value.occurrenceDate,
  };
}
