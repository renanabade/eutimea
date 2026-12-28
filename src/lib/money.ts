// src/lib/money.ts: money formatting (client only: depends on the user's locale). The sum math lives in
// shared/shopping.ts (pure/testable); here it is only the visual mask.
//
// Currency: the ACCOUNT chooses it in Settings (AJ1) and the value comes in `user.currency` (ISO-4217). Pass it as
// the 3rd argument wherever a price is shown (Shopping/Today). null/absent = legacy BRL: nothing changes for
// whoever never chose. Changing the currency is ONLY the mask: the stored data is a pure number.

import { SHOPPING_DEFAULT_CURRENCY } from "@shared/shopping";
import { SHOPPING_MAX_PRICE, SHOPPING_MAX_QTY } from "@shared/limits";

/**
 * "R$ 12,90" in the user's locale and the account currency. null/empty `currency` falls back to legacy BRL; an
 * invalid locale falls back to the Intl default: it never breaks the screen. JPY etc. inherit from Intl the right
 * number of decimal places (yen = 0), with no logic of ours.
 */
export function formatMoney(value: number, locale: string, currency?: string | null): string {
  const cur = currency || SHOPPING_DEFAULT_CURRENCY;
  try {
    // narrowSymbol: in es the CLDR default for a foreign currency is the code ("1850,00 BRL"); the short symbol
    // ("R$") is what the person recognizes.
    return new Intl.NumberFormat(locale, { style: "currency", currency: cur, currencyDisplay: "narrowSymbol" }).format(
      value,
    );
  } catch {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: cur }).format(value);
  }
}

/**
 * Reads a hand-typed price, accepting thousands+decimal in pt-BR AND en (Shopping audit). Before,
 * `Number(s.replace(",", "."))` turned "12.345,67" (pt-BR thousands) into `NaN`→R$ 0,00 (or 1000× smaller),
 * silently corrupting the SUM. Rule: the LAST separator ('.' or ',') is the decimal; the other is thousands. A
 * single separator is decimal, unless it isolates exactly 3 final digits (then it is thousands, pt "1.234" or en
 * "1,234" → 1234). Floor 0 and ceiling SHOPPING_MAX_PRICE.
 *
 *   "1.234,56" → 1234.56 · "1234,56" → 1234.56 · "1,234.56" → 1234.56 · "12,90" → 12.9 · "1000" → 1000
 */
export function parsePrice(s: string): number {
  const n = parsePriceUncapped(s);
  return Number.isFinite(n) && n >= 0 ? Math.min(n, SHOPPING_MAX_PRICE) : 0;
}

function parsePriceUncapped(s: string): number {
  const cleaned = String(s)
    .trim()
    .replace(/[^\d.,]/g, ""); // strips R$, spaces, signs
  if (!cleaned) return NaN;

  const commas = (cleaned.match(/,/g) ?? []).length;
  const dots = (cleaned.match(/\./g) ?? []).length;

  let normalized: string;
  if (commas > 0 && dots > 0) {
    // both present: the last separator is the decimal; the other is thousands.
    normalized =
      cleaned.lastIndexOf(",") > cleaned.lastIndexOf(".")
        ? cleaned.replace(/\./g, "").replace(/,/g, ".") // decimal = comma (pt-BR)
        : cleaned.replace(/,/g, ""); // decimal = dot (en)
  } else if (commas + dots > 1) {
    // a single KIND of separator, but repeated ("1.234.567") → all thousands
    normalized = cleaned.replace(/[.,]/g, "");
  } else if (commas + dots === 1) {
    // single separator: decimal, except when it isolates exactly 3 final digits (thousands).
    const sep = commas ? "," : ".";
    const after = cleaned.slice(cleaned.indexOf(sep) + 1);
    normalized = after.length === 3 ? cleaned.replace(/[.,]/g, "") : cleaned.replace(",", ".");
  } else {
    normalized = cleaned;
  }

  return Number(normalized);
}

/** Typed quantity: integer ≥ 1, with ceiling SHOPPING_MAX_QTY. */
export function parseQty(s: string): number {
  const n = Math.floor(Number(String(s).trim()));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, SHOPPING_MAX_QTY) : 1;
}

// --- Amount typed in Finance ---
//
// The person types the amount the way they say it (#68): "10" is R$ 10,00, "10,5" is R$ 10,50, "1.234,56" is R$
// 1.234,56, "12.50" is R$ 12,50. Before, digits entered from the right, in cents, and "10" became R$ 0,10. The
// separator reading is that of `parsePrice` (the last separator is the decimal; a single separator isolating 3
// digits is thousands). The currency is the BOOK's: yen has no decimal places.

/** Decimal places of the currency, according to Intl. Yen 0, real 2, dinar 3. Unknown currency → 2. */
export function currencyDigits(locale: string, currency?: string | null): number {
  const cur = currency || SHOPPING_DEFAULT_CURRENCY;
  try {
    const parts = new Intl.NumberFormat(locale, { style: "currency", currency: cur }).resolvedOptions();
    return parts.maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

function groupAmount(value: number, locale: string, digits: number): string {
  try {
    return new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(
      value,
    );
  } catch {
    return new Intl.NumberFormat(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(
      value,
    );
  }
}

/** Ceiling of a Finance amount, in major units (1 million in the currency, like the server). */
export const FINANCE_MAX_AMOUNT = 1_000_000;

export type AmountInputError = "invalid" | "negative" | "zero" | "too_large";

/**
 * The field only accepts what can make up an amount: digits, separators, space and the sign (which becomes an
 * error).
 */
export function cleanAmountInput(raw: string): string {
  return String(raw)
    .replace(/[^\d.,\s-]/g, "")
    .slice(0, 24);
}

/**
 * The typed amount, in MAJOR units (1.234,56 → 1234.56), rounded to the currency's places. Invalid, negative or
 * empty text is 0; whoever saves checks first with `amountInputError`.
 */
export function parseAmountInput(text: string, locale: string, currency?: string | null): number {
  const raw = String(text);
  if (raw.includes("-")) return 0;
  const cleaned = raw.trim().replace(/\s/g, "");
  if (!cleaned || /[^\d.,]/.test(cleaned)) return 0;
  const places = currencyDigits(locale, currency);
  // Currency without decimal places: every separator is thousands.
  const value = places === 0 ? Number(cleaned.replace(/[.,]/g, "")) : parsePriceUncapped(cleaned);
  const factor = 10 ** places;
  return Number.isFinite(value) && value > 0 ? Math.round(value * factor) / factor : 0;
}

/** Why the amount cannot be saved, or null. Empty counts as zero. */
export function amountInputError(
  text: string,
  locale: string,
  currency?: string | null,
  max = FINANCE_MAX_AMOUNT,
): AmountInputError | null {
  const raw = String(text).trim();
  if (raw.includes("-")) return "negative";
  const cleaned = raw.replace(/\s/g, "");
  if (cleaned && (/[^\d.,]/.test(cleaned) || !/\d/.test(cleaned))) return "invalid";
  const value = parseAmountInput(raw, locale, currency);
  if (value <= 0) return "zero";
  return value > max ? "too_large" : null;
}

/** Stored cents → the field text, grouped in the locale. It is what opens the edit dialog. */
export function centsToAmountInput(cents: number, locale: string, currency?: string | null): string {
  const places = currencyDigits(locale, currency);
  return groupAmount(Math.round(cents) / 100, locale, places);
}
