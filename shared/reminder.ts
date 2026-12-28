// shared/reminder.ts: WHEN an event reminder is due. Pure, no worker, no email.
//
// The request (2026-08-05): mark a calendar item as important and get an email notification on the day, possibly
// with a choice of how far ahead (e.g. 2 days before).
//
// The product decision: ONE reminder per event, chosen by the user. A marked event that notifies once is a service;
// three notices are anxiety, and "notify again, and again" is the doorway to the nagging app this one is not. The
// format leaves room for more than one in the future without breaking data: the lead time is a number of days, like
// the VALARM TRIGGER (RFC 5545), so turning it into a list is additive.
//
// The time ruler is the same as the Calendar's (CONTRACTS §7): everything here is LOCAL WALL TIME ('YYYY-MM-DD'),
// never a UTC instant. What decides which day is "today" for an account is users.time_zone; this module only
// receives the day already resolved.

/** Offered lead times. 0 = on the day; 1 = one day before; 2 = two days before. */
export const REMIND_CHOICES = [0, 1, 2] as const;
export type RemindDays = (typeof REMIND_CHOICES)[number];

/** Accepts only what the UI offers; anything else (garbage, negative, 7) = no reminder. */
export function parseRemindDays(v: unknown): RemindDays | null {
  if (typeof v !== "number" || !Number.isInteger(v)) return null;
  return (REMIND_CHOICES as readonly number[]).includes(v) ? (v as RemindDays) : null;
}

/** Adds days to a 'YYYY-MM-DD' in UTC, immune to daylight saving time (same technique as when.ts). */
export function shiftDay(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return "";
  return new Date(Date.UTC(y, m - 1, d) + days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * The day on which the reminder of an occurrence must go out.
 * Occurrence 2026-08-10 with `remind_days` 2 → notifies on 2026-08-08.
 */
export function reminderDay(occurrenceDate: string, remindDays: RemindDays): string {
  return shiftDay(occurrenceDate, -remindDays);
}

/**
 * The WINDOW of occurrences that matters for a given send day: no event beyond `today + largest lead time` can be
 * due today. Lets the cron expand only what is needed instead of sweeping the whole calendar.
 */
export function reminderWindow(today: string): { from: string; to: string } {
  return { from: today, to: shiftDay(today, Math.max(...REMIND_CHOICES)) };
}

export interface DueInput {
  /** occurrences already expanded (CONTRACTS §7: expanded in memory, never stored) */
  occurrences: readonly string[];
  remindDays: RemindDays;
}

/**
 * Which occurrences of this event are due TODAY. Returns the occurrence dates (not the send date) because that is
 * what the email says and what the idempotency table stores.
 *
 * The past never notifies: an occurrence that already happened does not become a late email. An event created after
 * the send time simply loses that day: better to stay quiet than to arrive late about something that already
 * passed.
 */
export function dueOccurrences(today: string, { occurrences, remindDays }: DueInput): string[] {
  return occurrences.filter((occ) => occ >= today && reminderDay(occ, remindDays) === today);
}
