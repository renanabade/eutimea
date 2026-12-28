// tests/money.test.ts: parsePrice/parseQty (src/lib/money.ts), reading a hand-typed price. Before, "12.345,67"
// (pt-BR thousands) became R$ 0,00 (or 1000x smaller) and silently corrupted the SUM. The parser has to accept
// thousands+decimal in pt-BR AND en.

import { describe, it, expect } from "vitest";
import {
  amountInputError,
  centsToAmountInput,
  cleanAmountInput,
  formatMoney,
  parseAmountInput,
  parsePrice,
  parseQty,
} from "@/lib/money";
import { SHOPPING_MAX_PRICE, SHOPPING_MAX_QTY } from "@shared/limits";

describe("parsePrice: thousands + decimal (pt-BR and en)", () => {
  it("the required cases", () => {
    expect(parsePrice("1.234,56")).toBeCloseTo(1234.56, 5); // pt-BR: thousands '.' + decimal ','
    expect(parsePrice("1234,56")).toBeCloseTo(1234.56, 5); // pt-BR without thousands
    expect(parsePrice("1,234.56")).toBeCloseTo(1234.56, 5); // en: thousands ',' + decimal '.'
    expect(parsePrice("12,90")).toBeCloseTo(12.9, 5); // pt-BR cents
    expect(parsePrice("1000")).toBe(1000); // plain integer
  });

  it("no longer corrupts large thousands (the R$ 0,00 bug)", () => {
    expect(parsePrice("12.345,67")).toBeCloseTo(12345.67, 5);
    expect(parsePrice("12,345.67")).toBeCloseTo(12345.67, 5);
    expect(parsePrice("123.456,78")).toBeCloseTo(123456.78, 5); // 2 pt-BR thousands separators
    expect(parsePrice("123,456.78")).toBeCloseTo(123456.78, 5); // 2 en thousands commas
  });

  it("single separator: decimal, except 3 final digits (thousands, pt '1.234' / en '1,234')", () => {
    expect(parsePrice("1.234")).toBe(1234); // 3 digits → thousands
    expect(parsePrice("1,234")).toBe(1234); // 3 digits → thousands
    expect(parsePrice("12.5")).toBeCloseTo(12.5, 5); // 1 digit → decimal
    expect(parsePrice("3,50")).toBeCloseTo(3.5, 5); // 2 digits → decimal
  });

  it("strips currency symbol and spaces", () => {
    expect(parsePrice("R$ 12,90")).toBeCloseTo(12.9, 5);
    expect(parsePrice("  1.500,00 ")).toBeCloseTo(1500, 5);
    expect(parsePrice("$1,999.99")).toBeCloseTo(1999.99, 5);
  });

  it("safe floors and ceilings (floor 0, ceiling SHOPPING_MAX_PRICE)", () => {
    expect(parsePrice("")).toBe(0);
    expect(parsePrice("abc")).toBe(0);
    expect(parsePrice(String(SHOPPING_MAX_PRICE + 5000))).toBe(SHOPPING_MAX_PRICE);
  });
});

// AJ1: the currency is no longer BRL locked for the whole world; it comes from the account (user.currency). It is
// ONLY the mask: the number does not change. Assertions tolerate Intl's space separator (NBSP on some runtimes):
// they check pieces (symbol, digits) instead of an exact string, except where it is stable.
describe("formatMoney: account currency", () => {
  it("BRL is the default when the currency is null/absent (legacy account)", () => {
    for (const cur of [undefined, null, ""] as (string | null | undefined)[]) {
      const s = formatMoney(12.9, "pt-BR", cur);
      expect(s).toContain("R$");
      expect(s).toContain("12,90");
    }
  });

  it("respects the account currency: USD in en-US", () => {
    expect(formatMoney(12.9, "en-US", "USD")).toBe("$12.90");
  });

  it("respects the account currency: EUR", () => {
    const s = formatMoney(9.9, "de-DE", "EUR"); // small value: no grouping to vary
    expect(s).toContain("€");
    expect(s).toContain("9,90");
  });

  it("JPY has no decimal places (Intl inherits from the currency, no logic of ours)", () => {
    const s = formatMoney(1200, "ja-JP", "JPY");
    expect(s).toContain("1,200");
    expect(s).not.toMatch(/[.,]\d{2}$/); // no ',00' / '.00' at the end: yen is an integer
    // contrast: the SAME amount in BRL ends in cents
    expect(formatMoney(1200, "pt-BR", "BRL")).toMatch(/[.,]\d{2}$/);
  });

  it("an invalid locale does not break: falls back to the Intl default and still formats", () => {
    const s = formatMoney(10, "não-é-locale", "USD");
    expect(s).toContain("10");
  });
});

describe("parseQty: integer ≥ 1", () => {
  it("normalizes to an integer with floor 1", () => {
    expect(parseQty("3")).toBe(3);
    expect(parseQty("0")).toBe(1);
    expect(parseQty("2.9")).toBe(2);
    expect(parseQty("-4")).toBe(1);
    expect(parseQty("abc")).toBe(1);
    expect(parseQty(String(SHOPPING_MAX_QTY + 10))).toBe(SHOPPING_MAX_QTY);
  });
});

// #68: the Finance value is typed the way it is said. "10" is R$ 10,00, not R$ 0,10.
describe("value typed in Finance", () => {
  const cents = (text: string, locale = "pt-BR", currency = "BRL") =>
    Math.round(parseAmountInput(text, locale, currency) * 100);

  it("reads the natural value, with thousands and decimal the way the person writes them", () => {
    expect(cents("10")).toBe(1000);
    expect(cents("10,5")).toBe(1050);
    expect(cents("1.234,56")).toBe(123456);
    expect(cents("12.50")).toBe(1250);
    expect(cents("0,01")).toBe(1);
    expect(cents("1,234.56", "en-US", "USD")).toBe(123456);
    expect(parseAmountInput("1.234", "pt-BR", "JPY")).toBe(1234);
  });

  it("negative, zero, text and above the ceiling have a reason and do not save", () => {
    expect(amountInputError("-50", "pt-BR", "BRL")).toBe("negative");
    expect(amountInputError("0", "pt-BR", "BRL")).toBe("zero");
    expect(amountInputError("", "pt-BR", "BRL")).toBe("zero");
    expect(amountInputError("abc", "pt-BR", "BRL")).toBe("invalid");
    expect(amountInputError("1.000.000,01", "pt-BR", "BRL")).toBe("too_large");
    expect(amountInputError("10", "pt-BR", "BRL")).toBeNull();
  });

  it("the field discards letters and symbols, but keeps the sign to warn", () => {
    expect(cleanAmountInput("R$ 10,50")).toBe(" 10,50");
    expect(cleanAmountInput("-5")).toBe("-5");
  });

  it("stored cents go back into the field in the right language and are read back the same", () => {
    expect(centsToAmountInput(123456, "pt-BR", "BRL")).toBe("1.234,56");
    expect(centsToAmountInput(123456, "en-US", "USD")).toBe("1,234.56");
    for (const [locale, currency] of [
      ["pt-BR", "BRL"],
      ["en-US", "USD"],
      ["de-DE", "EUR"],
      ["fr-FR", "EUR"],
    ] as const) {
      for (const value of [1, 99, 100, 123456, 98765432])
        expect(cents(centsToAmountInput(value, locale, currency), locale, currency)).toBe(value);
    }
  });
});
