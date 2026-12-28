// Preferências regionais independentes do idioma da interface.

export const HOUR_CYCLES = ["auto", "h12", "h23"] as const;
export type HourCycle = (typeof HOUR_CYCLES)[number];

export const DATE_FORMATS = ["auto", "DMY", "MDY", "YMD"] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];

/** Região BCP 47 curta: território de duas letras ou região numérica de três dígitos. */
export function normalizeRegion(value: string | null | undefined): string | null {
  const normalized = value?.trim().toUpperCase() ?? "";
  return /^(?:[A-Z]{2}|\d{3})$/.test(normalized) ? normalized : null;
}

/** Verificação runtime de um nome IANA sem manter uma tabela própria de fusos. */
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

/** Convenção automática, sem transformar idioma em país. A região explícita é a única entrada. */
export function measurementSystemForRegion(region?: string | null): MeasurementSystem {
  return region === "US" || region === "LR" || region === "MM" ? "imperial" : "metric";
}
