import type { DateFormat, HourCycle } from "@shared/region";
import { crossesMidnight } from "@shared/eventTime";

export type TemporalPreferences = {
  region?: string | null;
  hour_cycle?: HourCycle;
  date_format?: DateFormat;
};

function localeFor(language: string, region?: string | null): string {
  const base = language || "en";
  if (!region) return base;
  try {
    return new Intl.Locale(base, { region }).toString();
  } catch {
    return base;
  }
}

function dateParts(date: Date, language: string, preferences: TemporalPreferences, month: "long" | "short" = "long") {
  const locale = localeFor(language, preferences.region);
  const parts = new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month,
    year: "numeric",
  }).formatToParts(date);
  return {
    day: parts.find((part) => part.type === "day")?.value ?? String(date.getDate()),
    month: parts.find((part) => part.type === "month")?.value ?? "",
    year: parts.find((part) => part.type === "year")?.value ?? String(date.getFullYear()),
  };
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function regionCode(preferences: TemporalPreferences): string {
  return (preferences.region ?? "").toUpperCase();
}

/** Account in Brazil with automatic order: numeric date dd/mm/yyyy, not the month spelled out. */
export function brazilianNumeric(preferences: TemporalPreferences): boolean {
  return (preferences.date_format ?? "auto") === "auto" && regionCode(preferences) === "BR";
}

/** How the person types a date. `native` leaves it to the browser control. */
export function accountDateEntry(preferences: TemporalPreferences): "DMY" | "MDY" | "native" {
  if (brazilianNumeric(preferences) || preferences.date_format === "DMY") return "DMY";
  if (preferences.date_format === "MDY") return "MDY";
  return "native";
}

export function accountUses24Hour(preferences: TemporalPreferences): boolean {
  const cycle = preferences.hour_cycle ?? "auto";
  if (cycle === "h23") return true;
  if (cycle === "h12") return false;
  return regionCode(preferences) === "BR";
}

function numericDate(date: Date): string {
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}`;
}

/** Date labels keep the interface language, while an explicit date order follows the region preference. */
export function formatCalendarDay(date: Date, language: string, preferences: TemporalPreferences): string {
  const locale = localeFor(language, preferences.region);
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "long" }).format(date);
  if (brazilianNumeric(preferences)) return `${weekday}, ${numericDate(date)}`;
  const { day, month, year } = dateParts(date, language, preferences);
  const format = preferences.date_format ?? "auto";
  if (format === "DMY") return `${weekday}, ${day} ${month}`;
  if (format === "MDY") return `${weekday}, ${month} ${day}`;
  if (format === "YMD") return `${weekday}, ${year}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long" }).format(date);
}

/** Compact Today header: same regional order as Calendar, without duplicating its logic. */
export function formatTodayDate(date: Date, language: string, preferences: TemporalPreferences): string {
  const locale = localeFor(language, preferences.region);
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "long" }).format(date).split(/[-\s]/)[0]!;
  if (brazilianNumeric(preferences)) return `${weekday} · ${numericDate(date)}`;
  const { day, month, year } = dateParts(date, language, preferences);
  const format = preferences.date_format ?? "auto";
  if (format === "DMY") return `${weekday} · ${day} ${month}`;
  if (format === "MDY") return `${weekday} · ${month} ${day}`;
  if (format === "YMD") return `${weekday} · ${year}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const dayMonth = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long" }).format(date);
  return `${weekday} · ${dayMonth}`;
}

export function formatCalendarShort(date: Date, language: string, preferences: TemporalPreferences): string {
  const locale = localeFor(language, preferences.region);
  if (brazilianNumeric(preferences)) return numericDate(date);
  const { day, month, year } = dateParts(date, language, preferences, "short");
  const format = preferences.date_format ?? "auto";
  if (format === "DMY") return `${day} ${month}`;
  if (format === "MDY") return `${month} ${day}`;
  if (format === "YMD") return `${year}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(date);
}

/** Short date in lists and sentences: the year only shows when it is not today's ("05/01", "5 Jan 2027"). */
export function formatDayMonth(
  date: Date,
  language: string,
  preferences: TemporalPreferences,
  today: Date = new Date(),
): string {
  const sameYear = date.getFullYear() === today.getFullYear();
  if (brazilianNumeric(preferences)) return sameYear ? numericDate(date).slice(0, 5) : numericDate(date);
  const short = formatCalendarShort(date, language, preferences);
  if (sameYear || preferences.date_format === "YMD") return short;
  if ((preferences.date_format ?? "auto") !== "auto") return `${short} ${date.getFullYear()}`;
  return new Intl.DateTimeFormat(localeFor(language, preferences.region), {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

/** Nearby day, when the weekday helps and the year is obvious: "qui., 31/12", "Thu, Dec 31". */
export function formatUpcomingDay(date: Date, language: string, preferences: TemporalPreferences): string {
  const weekday = new Intl.DateTimeFormat(localeFor(language, preferences.region), { weekday: "short" }).format(date);
  return `${weekday}, ${formatDayMonth(date, language, preferences, date)}`;
}

export function formatCalendarMonth(date: Date, language: string, preferences: TemporalPreferences): string {
  const locale = localeFor(language, preferences.region);
  const { month, year } = dateParts(date, language, preferences);
  return (preferences.date_format ?? "auto") === "YMD"
    ? `${year} ${month}`
    : new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(date);
}

/** Converts the app's local HH:MM value without changing the stored wall-clock time. */
export function formatClock(value: string, language: string, preferences: TemporalPreferences): string {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return value;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return value;
  const locale = localeFor(language, preferences.region);
  const options: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };
  const cycle = preferences.hour_cycle ?? "auto";
  if (cycle !== "auto") options.hourCycle = cycle;
  else if (regionCode(preferences) === "BR") options.hourCycle = "h23";
  return new Intl.DateTimeFormat(locale, options).format(new Date(2000, 0, 1, hour, minute));
}

/**
 * Time range. When the end is EARLIER than the start, the event crosses midnight and the end gets a "⁺¹": without
 * this mark, "23:00–00:30" reads as a twenty-two and a half hour event going backwards, and the person has no way
 * to know the end is tomorrow. This is the only place in the app where a time range is assembled, so marking here
 * covers calendar, Today and dialogs.
 */
export function formatClockRange(
  start: string | null | undefined,
  end: string | null | undefined,
  language: string,
  preferences: TemporalPreferences,
): string {
  if (!start) return "";
  const from = formatClock(start, language, preferences);
  if (!end) return from;
  const to = formatClock(end, language, preferences);
  return `${from}–${to}${crossesMidnight(start, end) ? "⁺¹" : ""}`;
}

/** Used by callers that need the resolved locale for weekday labels. */
export function localeWithRegion(language: string, region?: string | null): string {
  return localeFor(language, region);
}
