// Defaults sugeridos pelo aparelho no primeiro cadastro.
// Região só é usada quando o navegador a informa explicitamente; não usamos geolocalização.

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
  // Usa somente a língua principal. Cair para uma segunda preferência (por exemplo, en-US
  // depois de um pt sem região) inventaria uma região para a conta.
  return regionFromLocale(navigator.language);
}

export function detectBrowserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

/** Mantém o idioma escolhido na app, mas aplica as convenções territoriais do aparelho. */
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

/** Região, relógio e data vêm do dispositivo; não há override salvo por conta. */
export function deviceTemporalPreferences(deviceLocale?: string | null): DeviceTemporalPreferences {
  return {
    region: regionFromLocale(deviceLocale ?? (typeof navigator !== "undefined" ? navigator.language : undefined)),
    hour_cycle: "auto",
    date_format: "auto",
  };
}

/** Payload mínimo para manter o último aparelho conhecido disponível ao cron. */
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
