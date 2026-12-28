// Display currency shared between profile and Finance; it does not convert stored values.
import { z } from "zod";

export const CURRENCY_CODES = [
  "BRL",
  "USD",
  "EUR",
  "GBP",
  "JPY",
  "ARS",
  "CLP",
  "COP",
  "MXN",
  "PEN",
  "UYU",
  "CAD",
  "AUD",
  "CHF",
  "CNY",
  "INR",
  "KRW",
  "PLN",
  "SEK",
  "NOK",
] as const;
export const currencySchema = z.enum(CURRENCY_CODES);
export type Currency = z.infer<typeof currencySchema>;
