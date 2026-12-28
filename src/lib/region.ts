// Defaults suggested by the device on first sign-up. Region is only used when the browser states it explicitly; we
// do not use geolocation.

export type DeviceTemporalPreferences = {
  region?: string;
  hour_cycle: "auto";
  date_format: "auto";
};

function regionFromLocale(locale: string | null | undefined): string | undefined {
  if (!locale) return undefined;
  try {
    const region = new Intl.Locale(locale).region;
    return region ? region.toUpperCase() : undefined;
  } catch {
    return undefined;
  }
}

export function detectBrowserRegion(): string | undefined {
  if (typeof navigator === "undefined") return undefined;
  // Uses only the primary language. Falling back to a second preference (for example, en-US after a pt with no
  // region) would invent a region for the account.
  return regionFromLocale(navigator.language);
}

export function detectBrowserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

/** Keeps the language chosen in the app, but applies the device's territorial conventions. */
export function localeForDevice(language: string, deviceLocale?: string | null): string {
  const base = language || "en";
  const region = regionFromLocale(deviceLocale ?? (typeof navigator !== "undefined" ? navigator.language : undefined));
  if (!region) return base;
  try {
    return new Intl.Locale(base, { region }).toString();
  } catch {
    return base;
  }
}

/** Region, clock and date come from the device; there is no override saved per account. */
export function deviceTemporalPreferences(deviceLocale?: string | null): DeviceTemporalPreferences {
  return {
    region: regionFromLocale(deviceLocale ?? (typeof navigator !== "undefined" ? navigator.language : undefined)),
    hour_cycle: "auto",
    date_format: "auto",
  };
}

/** Minimal payload to keep the last known device available to the cron. */
export function deviceContextForSync(
  deviceLocale?: string | null,
  timeZone?: string | null,
): { region: string | null; time_zone?: string } {
  const region = regionFromLocale(deviceLocale);
  return {
    region: region ?? null,
    ...(timeZone ? { time_zone: timeZone } : {}),
  };
}
