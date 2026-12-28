// tests/money.test.ts — parsePrice/parseQty (src/lib/money.ts): leitura de preço digitado à mão.
// Antes, "12.345,67" (milhar pt-BR) virava R$ 0,00 (ou 1000× menor) e corrompia a SOMA em
// silêncio (auditoria de Compras). O parse tem que aceitar milhar+decimal em pt-BR E en.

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

describe("parsePrice — milhar + decimal (pt-BR e en)", () => {
  it("os casos exigidos pela auditoria", () => {
    expect(parsePrice("1.234,56")).toBeCloseTo(1234.56, 5); // pt-BR: milhar '.' + decimal ','
    expect(parsePrice("1234,56")).toBeCloseTo(1234.56, 5); // pt-BR sem milhar
    expect(parsePrice("1,234.56")).toBeCloseTo(1234.56, 5); // en: milhar ',' + decimal '.'
    expect(parsePrice("12,90")).toBeCloseTo(12.9, 5); // pt-BR centavos
    expect(parsePrice("1000")).toBe(1000); // inteiro puro
  });

  it("não corrompe mais o milhar grande (o bug do R$ 0,00)", () => {
    expect(parsePrice("12.345,67")).toBeCloseTo(12345.67, 5);
    expect(parsePrice("12,345.67")).toBeCloseTo(12345.67, 5);
    expect(parsePrice("123.456,78")).toBeCloseTo(123456.78, 5); // 2 pontos de milhar pt-BR
    expect(parsePrice("123,456.78")).toBeCloseTo(123456.78, 5); // 2 vírgulas de milhar en
  });

  it("separador único: decimal, salvo 3 dígitos finais (milhar pt '1.234' / en '1,234')", () => {
    expect(parsePrice("1.234")).toBe(1234); // 3 dígitos → milhar
    expect(parsePrice("1,234")).toBe(1234); // 3 dígitos → milhar
    expect(parsePrice("12.5")).toBeCloseTo(12.5, 5); // 1 dígito → decimal
    expect(parsePrice("3,50")).toBeCloseTo(3.5, 5); // 2 dígitos → decimal
  });

  it("limpa símbolo de moeda e espaços", () => {
    expect(parsePrice("R$ 12,90")).toBeCloseTo(12.9, 5);
    expect(parsePrice("  1.500,00 ")).toBeCloseTo(1500, 5);
    expect(parsePrice("$1,999.99")).toBeCloseTo(1999.99, 5);
  });

  it("pisos e tetos seguros (piso 0, teto SHOPPING_MAX_PRICE)", () => {
    expect(parsePrice("")).toBe(0);
    expect(parsePrice("abc")).toBe(0);
    expect(parsePrice(String(SHOPPING_MAX_PRICE + 5000))).toBe(SHOPPING_MAX_PRICE);
  });
});

// AJ1: a moeda deixou de ser BRL travada pro mundo todo — vem da conta (user.currency). É SÓ a
// máscara: o número não muda. Asserções tolerantes ao separador de espaço do Intl (NBSP em alguns
// runtimes) — checam pedaços (símbolo, dígitos) em vez de string exata, salvo onde é estável.
describe("formatMoney — moeda da conta", () => {
  it("BRL é o default quando a moeda é null/ausente (conta legada)", () => {
    for (const cur of [undefined, null, ""] as (string | null | undefined)[]) {
      const s = formatMoney(12.9, "pt-BR", cur);
      expect(s).toContain("R$");
      expect(s).toContain("12,90");
    }
  });

  it("respeita a moeda da conta — USD em en-US", () => {
    expect(formatMoney(12.9, "en-US", "USD")).toBe("$12.90");
  });

  it("respeita a moeda da conta — EUR", () => {
    const s = formatMoney(9.9, "de-DE", "EUR"); // valor pequeno: sem agrupamento pra variar
    expect(s).toContain("€");
    expect(s).toContain("9,90");
  });

  it("JPY não tem casas decimais (o Intl herda a moeda, sem lógica nossa)", () => {
    const s = formatMoney(1200, "ja-JP", "JPY");
    expect(s).toContain("1,200");
    expect(s).not.toMatch(/[.,]\d{2}$/); // nada de ',00' / '.00' no fim — iene é inteiro
    // contraste: a MESMA quantia em BRL termina em centavos
    expect(formatMoney(1200, "pt-BR", "BRL")).toMatch(/[.,]\d{2}$/);
  });

  it("locale inválido não quebra — cai no default do Intl e ainda formata", () => {
    const s = formatMoney(10, "não-é-locale", "USD");
    expect(s).toContain("10");
  });
});

describe("parseQty — inteiro ≥ 1", () => {
  it("normaliza para inteiro com piso 1", () => {
    expect(parseQty("3")).toBe(3);
    expect(parseQty("0")).toBe(1);
    expect(parseQty("2.9")).toBe(2);
    expect(parseQty("-4")).toBe(1);
    expect(parseQty("abc")).toBe(1);
    expect(parseQty(String(SHOPPING_MAX_QTY + 10))).toBe(SHOPPING_MAX_QTY);
  });
});

// #68: o valor do Financeiro é digitado como se fala. "10" é R$ 10,00, não R$ 0,10.
describe("valor digitado no Financeiro", () => {
  const cents = (text: string, locale = "pt-BR", currency = "BRL") =>
    Math.round(parseAmountInput(text, locale, currency) * 100);

  it("lê o valor natural, com milhar e decimal do jeito que a pessoa escreve", () => {
    expect(cents("10")).toBe(1000);
    expect(cents("10,5")).toBe(1050);
    expect(cents("1.234,56")).toBe(123456);
    expect(cents("12.50")).toBe(1250);
    expect(cents("0,01")).toBe(1);
    expect(cents("1,234.56", "en-US", "USD")).toBe(123456);
    expect(parseAmountInput("1.234", "pt-BR", "JPY")).toBe(1234);
  });

  it("negativo, zero, texto e acima do teto têm motivo e não salvam", () => {
    expect(amountInputError("-50", "pt-BR", "BRL")).toBe("negative");
    expect(amountInputError("0", "pt-BR", "BRL")).toBe("zero");
    expect(amountInputError("", "pt-BR", "BRL")).toBe("zero");
    expect(amountInputError("abc", "pt-BR", "BRL")).toBe("invalid");
    expect(amountInputError("1.000.000,01", "pt-BR", "BRL")).toBe("too_large");
    expect(amountInputError("10", "pt-BR", "BRL")).toBeNull();
  });

  it("o campo descarta letras e símbolos, mas guarda o sinal para avisar", () => {
    expect(cleanAmountInput("R$ 10,50")).toBe(" 10,50");
    expect(cleanAmountInput("-5")).toBe("-5");
  });

  it("centavos guardados voltam para o campo no idioma certo e são lidos de volta iguais", () => {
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
