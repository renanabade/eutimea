// shared/pricing.ts: THE PREMIUM PRICE BY COUNTRY. Single source for the Worker (Checkout, webhook,
// GET /api/pricing) and for the client (Settings → Plan, Assistant, landing).
//
// The approved table is in #58, item 7: country → tier, currency, amounts and the Stripe live Price IDs.
// These numbers are a public promise and must match the Stripe prices. Changing a price means
// changing it here AND in Stripe, in the same round.
//
// The price country is a field of its own on the account (`users.price_country`), set at sign-up from IP
// (CF-IPCountry), time zone and language. It is not `users.region` (formats, rewritten by the device) nor
// `users.currency` (only formats Finance).

export type PriceTierLevel = "T1" | "T2" | "T3" | "T4" | "T5";

export interface CountryPrice {
  /** ISO 3166-1 alpha-2 of the price country; "" when it fell back to a default. */
  country: string;
  tier: PriceTierLevel;
  currency: string;
  monthly: number;
  annual: number;
  monthly_price_id: string;
  annual_price_id: string;
}

type Row = Omit<CountryPrice, "country">;
const row = (
  tier: PriceTierLevel,
  currency: string,
  monthly: number,
  annual: number,
  monthly_price_id: string,
  annual_price_id: string,
): Row => ({ tier, currency, monthly, annual, monthly_price_id, annual_price_id });

const USD_T1 = row("T1", "USD", 4.99, 44.99, "price_1UVKJRExM1l4DYewnTYDLuyL", "price_1UVKJWExM1l4DYewGuiLkIlB");
const EUR_T2 = row("T2", "EUR", 4.49, 39.99, "price_1UVKKBExM1l4DYewRH4UDU6p", "price_1UVKKDExM1l4DYew2zZo2FRd");
const EUR_T3 = row("T3", "EUR", 3.49, 29.99, "price_1UVKKZExM1l4DYewl5gU3vDW", "price_1UVKKbExM1l4DYewaNIzkQfT");
const USD_T4 = row("T4", "USD", 2.99, 25.99, "price_1UVKM3ExM1l4DYewfZWKcfr3", "price_1UVKM6ExM1l4DYewxEx5Gwc1");

/** Euro with core pricing: DE and the DE line group, plus BG, CY and MT. */
const EURO_CORE = ["DE", "FR", "NL", "BE", "AT", "IE", "FI", "LU", "IT", "ES", "BG", "CY", "MT"] as const;
/** Peripheral euro: the PT line. */
const EURO_PERIPHERY = ["PT", "GR", "LT", "LV", "EE", "SK", "SI", "HR"] as const;
/** Use the euro without their own line in the table: they fall to EUR T2. */
const EURO_DEFAULT = ["AD", "MC", "SM", "VA", "ME", "XK"] as const;

export const COUNTRY_PRICES: Readonly<Record<string, Row>> = {
  US: USD_T1,
  CH: row("T1", "CHF", 5, 45, "price_1UVKJYExM1l4DYewPNMNsTa9", "price_1UVKJbExM1l4DYewqDjcjdoY"),
  GB: row("T1", "GBP", 3.99, 35.99, "price_1UVKJdExM1l4DYewH4pwfcFL", "price_1UVKJfExM1l4DYewW1Usugzr"),
  AU: row("T1", "AUD", 7.99, 69.99, "price_1UVKJiExM1l4DYewnSTNcinj", "price_1UVKJjExM1l4DYewQOCRkPCA"),
  NZ: row("T1", "NZD", 8.99, 79.99, "price_1UVKJlExM1l4DYewVjOkrRxD", "price_1UVKJoExM1l4DYewP5GPZw5P"),
  IL: row("T1", "ILS", 17.9, 159.9, "price_1UVKJqExM1l4DYew8Bghg4ym", "price_1UVKJsExM1l4DYewfXLEB2r7"),
  SE: row("T1", "SEK", 59, 499, "price_1UVKJyExM1l4DYewMGuvgvJQ", "price_1UVKK0ExM1l4DYewscbnRyHR"),
  NO: row("T1", "NOK", 59, 499, "price_1UVKK2ExM1l4DYew8llSxZEE", "price_1UVKK4ExM1l4DYewNW5AT4br"),
  DK: row("T1", "DKK", 39, 349, "price_1UVKK6ExM1l4DYewgGvXlmoA", "price_1UVKK9ExM1l4DYewuhx7nySb"),
  ...Object.fromEntries(EURO_CORE.map((c) => [c, EUR_T2])),
  CA: row("T2", "CAD", 6.49, 57.99, "price_1UVKKFExM1l4DYewbamNqwWE", "price_1UVKKIExM1l4DYewUjANmFt6"),
  JP: row("T2", "JPY", 700, 6000, "price_1UVKKJExM1l4DYewkN5MoIrf", "price_1UVKKLExM1l4DYewC6TQ9aqr"),
  HK: row("T2", "HKD", 35, 308, "price_1UVKKQExM1l4DYewlPRTomvJ", "price_1UVKKSExM1l4DYewJrtAMaf0"),
  AE: row("T2", "AED", 16.99, 149.99, "price_1UVKKUExM1l4DYew9F3sDXrZ", "price_1UVKKWExM1l4DYewubpGZhLk"),
  ...Object.fromEntries(EURO_PERIPHERY.map((c) => [c, EUR_T3])),
  KR: row("T3", "KRW", 4900, 42000, "price_1UVKKdExM1l4DYewvXJBpGlU", "price_1UVKKfExM1l4DYewgW8o0qs6"),
  TW: row("T3", "TWD", 110, 990, "price_1UVKKiExM1l4DYewqkM2sKPZ", "price_1UVKKjExM1l4DYewt1DPCm3o"),
  SG: row("T3", "SGD", 4.98, 43.98, "price_1UVKKlExM1l4DYewPdF0OcMT", "price_1UVKKnExM1l4DYewxmt9NzPl"),
  PL: row("T3", "PLN", 13.99, 119.99, "price_1UVKKsExM1l4DYew3a0YTV35", "price_1UVKKvExM1l4DYewotMYUWPk"),
  CZ: row("T3", "CZK", 79, 699, "price_1UVKKxExM1l4DYewytgQlkBY", "price_1UVKKzExM1l4DYewzUtKMqBA"),
  MX: row("T3", "MXN", 69, 599, "price_1UVKL1ExM1l4DYewkIdoQH4b", "price_1UVKL3ExM1l4DYewNzLZFCju"),
  CL: row("T3", "CLP", 3490, 29990, "price_1UVKL5ExM1l4DYewuYGfkdXS", "price_1UVKL9ExM1l4DYewFd2iplJ3"),
  PE: row("T3", "PEN", 12.9, 109.9, "price_1UVKLBExM1l4DYewHmQnLjXq", "price_1UVKLCExM1l4DYewwalZKMxj"),
  SA: row("T3", "SAR", 12.99, 109.99, "price_1UVKLFExM1l4DYewMBaExmMz", "price_1UVKLGExM1l4DYewVf73gCqW"),
  CN: row("T3", "CNY", 22, 198, "price_1UVKLLExM1l4DYewZVAnZ4SO", "price_1UVKLNExM1l4DYewYxJVHMFd"),
  CR: row("T3", "USD", 3.49, 29.99, "price_1UVKLQExM1l4DYewvqm7pdnq", "price_1UVKLSExM1l4DYew30B5o7y8"),
  BR: row("T4", "BRL", 14.9, 129.9, "price_1UAr9mExM1l4DYewGQL6biLA", "price_1UArBzExM1l4DYewDgP7dTqe"),
  AR: row("T4", "ARS", 4500, 39000, "price_1UVKLVExM1l4DYewCOWVd7Iu", "price_1UVKLXExM1l4DYewrfwJbEcc"),
  CO: row("T4", "COP", 8900, 76900, "price_1UVKLZExM1l4DYewjNAL50GU", "price_1UVKLbExM1l4DYew9OnzbEJq"),
  ZA: row("T4", "ZAR", 44.99, 389.99, "price_1UVKLeExM1l4DYewvGrt3nql", "price_1UVKLgExM1l4DYewGkVmA6o2"),
  TR: row("T4", "TRY", 139.99, 1199.99, "price_1UVKLiExM1l4DYewg89VMxHl", "price_1UVKLlExM1l4DYewcmLzxYMM"),
  RO: row("T4", "RON", 13.99, 119.99, "price_1UVKLpExM1l4DYewu3S1yqx0", "price_1UVKLsExM1l4DYeweBXvt36T"),
  PY: row("T4", "PYG", 15900, 139000, "price_1UVKLvExM1l4DYewlEPfyy2t", "price_1UVKLwExM1l4DYewe8LYB3R8"),
  BO: row("T4", "BOB", 19.9, 169.9, "price_1UVKLzExM1l4DYewnLkaoHRA", "price_1UVKM1ExM1l4DYewdIGE9E9T"),
  EC: USD_T4,
  PA: USD_T4,
  AO: USD_T4,
  MZ: USD_T4,
  MY: row("T5", "MYR", 7.9, 69.9, "price_1UVKM8ExM1l4DYewBCCvAO7l", "price_1UVKMAExM1l4DYewn8A2UrMP"),
  TH: row("T5", "THB", 59, 499, "price_1UVKMDExM1l4DYewzsHuzbGT", "price_1UVKMFExM1l4DYewegRW7MEu"),
  PH: row("T5", "PHP", 99, 849, "price_1UVKMMExM1l4DYew8FQLuTLT", "price_1UVKMOExM1l4DYewBeIt6eqY"),
  ID: row("T5", "IDR", 29000, 249000, "price_1UVKMQExM1l4DYewLpQK2pVi", "price_1UVKMSExM1l4DYewtJK0OUdb"),
  VN: row("T5", "VND", 45000, 389000, "price_1UVKMVExM1l4DYewfSqDLsFy", "price_1UVKMXExM1l4DYewfHfpKO2s"),
  IN: row("T5", "INR", 179, 1499, "price_1UVKMZExM1l4DYewHokO2KFj", "price_1UVKMbExM1l4DYewsHaHxFDz"),
  PK: row("T5", "PKR", 499, 4299, "price_1UVKMfExM1l4DYewTIGjjtwK", "price_1UVKMhExM1l4DYewUn3CTRBY"),
  EG: row("T5", "EGP", 99.99, 849.99, "price_1UVKMiExM1l4DYewwj74zx6O", "price_1UVKMkExM1l4DYewV5BH6CZs"),
  NG: row("T5", "NGN", 2900, 24900, "price_1UVKMnExM1l4DYewxIcUDZZJ", "price_1UVKMpExM1l4DYewakhwKNzQ"),
  UA: row("T5", "UAH", 79.99, 699.99, "price_1UVKMrExM1l4DYewcinrUgD5", "price_1UVKMuExM1l4DYewxXy67UYu"),
};

/**
 * Only ISO alpha-2. Numeric regions (`419`) and Cloudflare's special codes (`XX`, `T1`) are not
 *  countries: they return undefined and the next signal decides.
 */
export function normalizeCountry(value: string | null | undefined): string | undefined {
  const code = (value ?? "").trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) && code !== "XX" ? code : undefined;
}

/**
 * The single helper: country → tier → price. A country outside the table pays the default (USD T1; euro, EUR T2).
 */
export function priceForCountry(country: string | null | undefined): CountryPrice {
  const code = normalizeCountry(country) ?? "";
  const found = COUNTRY_PRICES[code];
  if (found) return { country: code, ...found };
  if ((EURO_DEFAULT as readonly string[]).includes(code)) return { country: code, ...EUR_T2 };
  return { country: code, ...USD_T1 };
}

/** Time zones of the table countries that identify the country unambiguously. Used when the IP is missing. */
const ZONE_COUNTRY: Record<string, string> = {
  "America/Sao_Paulo": "BR",
  "America/Fortaleza": "BR",
  "America/Recife": "BR",
  "America/Bahia": "BR",
  "America/Belem": "BR",
  "America/Manaus": "BR",
  "America/Cuiaba": "BR",
  "America/Campo_Grande": "BR",
  "America/Porto_Velho": "BR",
  "America/Boa_Vista": "BR",
  "America/Rio_Branco": "BR",
  "America/Maceio": "BR",
  "America/Araguaina": "BR",
  "America/Santarem": "BR",
  "America/Noronha": "BR",
  "America/Argentina/Buenos_Aires": "AR",
  "America/Buenos_Aires": "AR",
  "America/Bogota": "CO",
  "America/Mexico_City": "MX",
  "America/Santiago": "CL",
  "America/Lima": "PE",
  "America/Asuncion": "PY",
  "America/La_Paz": "BO",
  "America/Guayaquil": "EC",
  "America/Panama": "PA",
  "America/Costa_Rica": "CR",
  "Europe/Lisbon": "PT",
  "Europe/London": "GB",
  "Europe/Zurich": "CH",
  "Europe/Stockholm": "SE",
  "Europe/Oslo": "NO",
  "Europe/Copenhagen": "DK",
  "Europe/Berlin": "DE",
  "Europe/Paris": "FR",
  "Europe/Amsterdam": "NL",
  "Europe/Brussels": "BE",
  "Europe/Vienna": "AT",
  "Europe/Dublin": "IE",
  "Europe/Helsinki": "FI",
  "Europe/Rome": "IT",
  "Europe/Madrid": "ES",
  "Europe/Athens": "GR",
  "Europe/Warsaw": "PL",
  "Europe/Prague": "CZ",
  "Europe/Bucharest": "RO",
  "Europe/Istanbul": "TR",
  "Europe/Kyiv": "UA",
  "Europe/Kiev": "UA",
  "Asia/Tokyo": "JP",
  "Asia/Seoul": "KR",
  "Asia/Taipei": "TW",
  "Asia/Hong_Kong": "HK",
  "Asia/Singapore": "SG",
  "Asia/Shanghai": "CN",
  "Asia/Dubai": "AE",
  "Asia/Riyadh": "SA",
  "Asia/Jerusalem": "IL",
  "Asia/Kolkata": "IN",
  "Asia/Calcutta": "IN",
  "Asia/Karachi": "PK",
  "Asia/Kuala_Lumpur": "MY",
  "Asia/Bangkok": "TH",
  "Asia/Manila": "PH",
  "Asia/Jakarta": "ID",
  "Asia/Ho_Chi_Minh": "VN",
  "Asia/Saigon": "VN",
  "Africa/Cairo": "EG",
  "Africa/Lagos": "NG",
  "Africa/Johannesburg": "ZA",
  "Africa/Luanda": "AO",
  "Africa/Maputo": "MZ",
  "Australia/Sydney": "AU",
  "Australia/Melbourne": "AU",
  "Australia/Brisbane": "AU",
  "Australia/Perth": "AU",
  "Australia/Adelaide": "AU",
  "Pacific/Auckland": "NZ",
};

function countryOfLanguage(language: string | null | undefined): string | undefined {
  const match = /^[a-z]{2,3}[-_]([A-Za-z]{2}|\d{3})\b/i.exec((language ?? "").trim());
  return normalizeCountry(match?.[1]);
}

/**
 * Price country at sign-up: the IP decides; without IP, the time zone; without a known zone, the language region
 *  (`region` already extracted, such as `users.region`, or the whole tag in `language`).
 */
export function inferPriceCountry(signals: {
  ip?: string | null;
  timeZone?: string | null;
  region?: string | null;
  language?: string | null;
}): string | undefined {
  return (
    normalizeCountry(signals.ip) ??
    (signals.timeZone ? ZONE_COUNTRY[signals.timeZone] : undefined) ??
    normalizeCountry(signals.region) ??
    countryOfLanguage(signals.language)
  );
}

/** A Price ID from the table: currency and cycle. null for prices outside it (the old 5/45 ones). */
export function tablePrice(
  priceId: string | null | undefined,
): { currency: string; cycle: "monthly" | "annual" } | null {
  if (!priceId) return null;
  for (const r of Object.values(COUNTRY_PRICES)) {
    if (r.monthly_price_id === priceId) return { currency: r.currency, cycle: "monthly" };
    if (r.annual_price_id === priceId) return { currency: r.currency, cycle: "annual" };
  }
  return null;
}

/**
 * Formats in the country's currency using the reader's language. Zero cents are dropped (US$ 45, not US$ 45,00).
 */
export function formatPrice(value: number, currency: string, locale: string): string {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(value);
}

/** How much the yearly plan works out per month, for the "equals X/month" line. */
export function annualPerMonth(price: Pick<CountryPrice, "annual">): number {
  return Math.round((price.annual / 12) * 100) / 100;
}

/**
 * Free days on the first yearly subscription via web. The monthly plan has no trial. Stripe asks for the
 *  card at the start and only charges at the end of the period; cancelling before charges nothing.
 */
export const ANNUAL_TRIAL_DAYS = 7;
