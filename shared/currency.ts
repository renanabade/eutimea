// Moeda de exibição compartilhada entre perfil e Finanças; não converte valores gravados.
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
