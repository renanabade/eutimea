// Regional preferences, independent of the interface language.

export const HOUR_CYCLES = ["auto", "h12", "h23"] as const;
export type HourCycle = (typeof HOUR_CYCLES)[number];

export const DATE_FORMATS = ["auto", "DMY", "MDY", "YMD"] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];

/** Short BCP 47 region: two-letter territory or three-digit numeric region. */
export function normalizeRegion(value: string | null | undefined): string | null {
  const normalized = value?.trim().toUpperCase() ?? "";
  return /^(?:[A-Z]{2}|\d{3})$/.test(normalized) ? normalized : null;
}

/** Runtime check of an IANA name without keeping a time zone table of our own. */
export function isValidTimeZone(value: string): boolean {
  const candidate = value.trim();
  if (!candidate || candidate.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: candidate }).format();
    return true;
  } catch {
    return false;
  }
}

export type MeasurementSystem = "metric" | "imperial";

/** Automatic convention, without turning language into country. The explicit region is the only input. */
export function measurementSystemForRegion(region?: string | null): MeasurementSystem {
  return region === "US" || region === "LR" || region === "MM" ? "imperial" : "metric";
}
