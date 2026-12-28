// shared/eventTime.ts: the semantics of a timed event that crosses midnight.
//
// eutimea stores an event as WALL-CLOCK TIME: a date (`date`) plus `start_time` and `end_time`
// (CONTRACTS §7). There is no end-date column, and that is not a gap: with a single reference day,
// `end_time < start_time` ALREADY means "ended the next day", and the maximum representable
// duration is automatically under 24h. No migration needed for this.
//
// Previously the app rejected such an event in three layers at once: zod rejected
// `end_time <= start_time`, the Google pull dropped the end time when it fell on the next
// day, and the ICS import marked the row as `multi_day` and skipped it. It was consistent, but it
// rejected something RFC 5545 §3.6.1 considers perfectly legal: it only requires the end to be
// later than the start AT THE INSTANT, never on the same date. Night shifts, New Year's Eve and
// shows that end at 00:30 exist.
//
// The occurrence key is still that of the START DAY (2026-08-14 decision): CONTRACTS §3 ties
// `occurrenceKey` to a single date, and a Thursday 23:00 event is a "Thursday night" appointment
// to anyone who booked it.

const pad = (n: number) => String(n).padStart(2, "0");

/** `YYYY-MM-DD` + N days, without going through any time zone (calendar arithmetic, not time arithmetic). */
export function addIsoDays(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const out = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + days));
  return `${out.getUTCFullYear()}-${pad(out.getUTCMonth() + 1)}-${pad(out.getUTCDate())}`;
}

/**
 * Does the event cross midnight? True only with both times present and the end STRICTLY
 * less than the start. Equal does not cross: that is zero duration, still rejected on input.
 */
export function crossesMidnight(startTime: string | null | undefined, endTime: string | null | undefined): boolean {
  return !!startTime && !!endTime && endTime < startTime;
}

/** The date on which the event REALLY ends: the same one, or the next when it crosses. */
export function endDateOf(
  date: string,
  startTime: string | null | undefined,
  endTime: string | null | undefined,
): string {
  return crossesMidnight(startTime, endTime) ? addIsoDays(date, 1) : date;
}

/** Zero duration: the only case that remains invalid in an event with start and end. */
export function isEmptyRange(startTime: string | null | undefined, endTime: string | null | undefined): boolean {
  return !!startTime && !!endTime && endTime === startTime;
}
