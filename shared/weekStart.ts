// shared/weekStart.ts: account week start, in one place. Calendar, Studies, Timetable, Rhythm, Statistics,
// repetition pickers and the Worker read from here (`accountWeekStart`). Settings preference (`users.week_start`)
// or, on automatic, the convention of the ACCOUNT language and region. The Rhythm `week-<monday>-dow-N` keys
// (shared/occurrence.ts `mondayOf`) are a data contract and do not change: only the order in which days appear
// follows this value.
//
// Return convention: 0=Sunday … 6=Saturday (same as Date.getDay()), pure and without DOM.

/**
 * Shape returned by `Intl.Locale#weekInfo` (newer) and `#getWeekInfo()` (older). `firstDay` uses ISO 8601
 * numbering: 1=Monday … 7=Sunday.
 */
interface WeekInfoLike {
  firstDay: number;
}

interface LocaleWithWeekInfo {
  weekInfo?: WeekInfoLike;
  getWeekInfo?: () => WeekInfoLike;
}

/** ISO 8601 (1=Monday…7=Sunday) → `Date.getDay()` convention (0=Sunday…6=Saturday). */
export function isoFirstDayToJs(isoFirstDay: number): number {
  return isoFirstDay % 7;
}

/**
 * Only comes into play when the runtime has NO weekInfo API at all (older Safari/Firefox). Covers only the 3
 * languages the app speaks (`src/i18n/index.ts`): English by North American convention starts on Sunday; Portuguese
 * and Spanish, in the product's north, on Monday.
 */
export function fallbackFirstDay(locale: string, region?: string | null): number {
  const tag = region ? `${locale}-${region}` : locale;
  const normalized = (tag || "").toLowerCase();
  // The compatible fallback has no full CLDR table. Covering en-GB avoids the only relevant cultural divergence of
  // the supported locales; the rest keeps the safe convention.
  if (normalized === "en-gb") return 1;
  const base = normalized.split("-")[0];
  return base === "en" ? 0 : 1; // en → Sunday; pt/es/others → Monday
}

/** First day of the visual month grid, derived from the locale (0=Sunday…6=Saturday). */
export function firstDayOfWeek(locale: string, region?: string | null): number {
  try {
    const tag = region ? new Intl.Locale(locale, { region }).toString() : locale;
    const l = new Intl.Locale(tag) as Intl.Locale & LocaleWithWeekInfo;
    const info = l.weekInfo ?? l.getWeekInfo?.();
    if (info && typeof info.firstDay === "number") {
      return isoFirstDayToJs(info.firstDay);
    }
  } catch {
    /* invalid locale or missing API: falls to the fallback below */
  }
  return fallbackFirstDay(locale, region);
}

/**
 * An explicit account preference beats the regional convention. `null`/absent keeps automatic mode; values outside
 * the contract are defensively ignored so the grid never breaks.
 */
export function resolvedFirstDayOfWeek(
  preference: number | null | undefined,
  locale: string,
  region?: string | null,
): number {
  return typeof preference === "number" && Number.isInteger(preference) && preference >= 0 && preference <= 6
    ? preference
    : firstDayOfWeek(locale, region);
}

/** The 7 days (0=Sunday…6=Saturday) in the order the grid draws them, starting from `weekStart`. */
export function weekdayOrderFrom(weekStart: number): number[] {
  return Array.from({ length: 7 }, (_, i) => (weekStart + i) % 7);
}

/**
 * "Automatic" resolved in one place: account preference, otherwise account language + region. `fallbackLocale`
 * covers an account with no language stored yet (the language open in the interface).
 */
export function accountWeekStart(
  account: { week_start?: number | null; locale?: string | null; region?: string | null } | null | undefined,
  fallbackLocale = "en",
): number {
  return resolvedFirstDayOfWeek(account?.week_start, account?.locale || fallbackLocale, account?.region ?? null);
}

/** First day (YYYY-MM-DD) of the week that contains `day`, starting on `weekStart`. */
export function weekStartDay(day: string, weekStart: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() - weekStart + 7) % 7));
  return date.toISOString().slice(0, 10);
}
