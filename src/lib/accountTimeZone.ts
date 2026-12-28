// src/lib/accountTimeZone.ts: the ACCOUNT time zone (`users.time_zone`) is the single source for creating and
// displaying events, Today, the Rhythm and Statistics, same as the Worker and the Assistant. The browser time zone
// only comes in when the account has no time zone yet (before the first /me, or an old account).

import { isValidTimeZone } from "@shared/region";
import { useAuth } from "./auth";
import { detectBrowserTimeZone } from "./region";

export function accountTimeZoneOf(account: { time_zone?: string | null } | null | undefined): string | undefined {
  const zone = account?.time_zone;
  return zone && isValidTimeZone(zone) ? zone : detectBrowserTimeZone();
}

export function useAccountTimeZone(): string | undefined {
  return accountTimeZoneOf(useAuth().data);
}

/**
 * Server instant (SQLite's "2026-11-22 02:22:00" is UTC, as is an ISO with Z) as a long date in the account time
 * zone. Without this the browser read the text as local time and changed the day.
 */
export function formatAccountDate(
  value: string | null | undefined,
  locale: string,
  timeZone: string | undefined,
): string | null {
  if (!value) return null;
  const text = /[zZ]|[+-]\d\d:?\d\d$/.test(value)
    ? value
    : value.length <= 10
      ? `${value}T12:00:00Z`
      : `${value.replace(" ", "T")}Z`;
  const instant = new Date(text);
  if (!Number.isFinite(instant.getTime())) return null;
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: "long", ...(timeZone ? { timeZone } : {}) }).format(instant);
  } catch {
    return new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(instant);
  }
}
