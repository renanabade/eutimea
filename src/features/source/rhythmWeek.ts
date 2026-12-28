import { isoDate } from "@shared/occurrence";
import { isoDayInTimeZone } from "@/lib/useToday";

/**
 * Local day (YYYY-MM-DD) the account was created: nothing was scheduled before it, so the week review does not
 * count those days as missed practices. Empty when unknown.
 */
export function accountStartDay(createdAt: string | null | undefined, timeZone?: string): string {
  if (!createdAt) return "";
  const instant = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(createdAt) ? createdAt : createdAt.replace(" ", "T") + "Z");
  if (Number.isNaN(instant.getTime())) return "";
  return timeZone ? isoDayInTimeZone(instant, timeZone) : isoDate(instant);
}

/**
 * A day in the Rhythm grid accepts a check: neither future nor before the account existed (in the account's time
 * zone). The server refuses both; the grid does not even offer it.
 */
export function rhythmDayMarkable(day: string, today: string, accountStart: string): boolean {
  return day <= today && (!accountStart || day >= accountStart);
}
