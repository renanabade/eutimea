// src/lib/money.ts — formatação de dinheiro (só cliente: depende do locale do usuário).
// A matemática da soma vive em shared/shopping.ts (pura/testável); aqui é só a máscara visual.
//
// Moeda: a CONTA escolhe no Ajustes (AJ1) e o valor vem em `user.currency` (ISO-4217). Passe-o
// como 3º argumento nos pontos que exibem preço (Compras/Hoje). null/ausente = BRL legado — nada
// muda pra quem nunca escolheu. Trocar a moeda é SÓ máscara: o dado gravado é número puro.

import { SHOPPING_DEFAULT_CURRENCY } from "@shared/shopping";
import { SHOPPING_MAX_PRICE, SHOPPING_MAX_QTY } from "@shared/limits";

/** "R$ 12,90" no locale do usuário e na moeda da conta. `currency` null/vazio cai no BRL legado;
 *  locale inválido cai no default do Intl — nunca quebra a tela. JPY etc. herdam do Intl o número
 *  certo de casas decimais (iene = 0), sem lógica nossa. */
export function formatMoney(value: number, locale: string, currency?: string | null): string {
  const cur = currency || SHOPPING_DEFAULT_CURRENCY;
  try {
    // narrowSymbol: em es o padrão do CLDR para moeda estrangeira é o código ("1850,00 BRL");
    // o símbolo curto ("R$") é o que a pessoa reconhece.
    return new Intl.NumberFormat(locale, { style: "currency", currency: cur, currencyDisplay: "narrowSymbol" }).format(
      value,
    );
  } catch {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: cur }).format(value);
  }
}

/**
 * Lê um preço digitado à mão, aceitando milhar+decimal em pt-BR E en (auditoria de Compras).
 * Antes, `Number(s.replace(",", "."))` transformava "12.345,67" (milhar pt-BR) em `NaN`→R$ 0,00
 * (ou 1000× menor), corrompendo a SOMA em silêncio. Regra: o ÚLTIMO separador ('.' ou ',') é o
 * decimal; o outro é milhar. Separador único é decimal, salvo quando isola exatamente 3 dígitos
 * finais (aí é milhar, pt "1.234" ou en "1,234" → 1234). Piso 0 e teto SHOPPING_MAX_PRICE.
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
    .replace(/[^\d.,]/g, ""); // tira R$, espaços, sinais
  if (!cleaned) return NaN;

  const commas = (cleaned.match(/,/g) ?? []).length;
  const dots = (cleaned.match(/\./g) ?? []).length;

  let normalized: string;
  if (commas > 0 && dots > 0) {
    // ambos presentes: o último separador é o decimal; o outro é milhar.
    normalized =
      cleaned.lastIndexOf(",") > cleaned.lastIndexOf(".")
        ? cleaned.replace(/\./g, "").replace(/,/g, ".") // decimal = vírgula (pt-BR)
        : cleaned.replace(/,/g, ""); // decimal = ponto (en)
  } else if (commas + dots > 1) {
    // um só TIPO de separador, mas repetido ("1.234.567") → tudo milhar
    normalized = cleaned.replace(/[.,]/g, "");
  } else if (commas + dots === 1) {
    // separador único: decimal, exceto quando isola exatamente 3 dígitos finais (milhar).
    const sep = commas ? "," : ".";
    const after = cleaned.slice(cleaned.indexOf(sep) + 1);
    normalized = after.length === 3 ? cleaned.replace(/[.,]/g, "") : cleaned.replace(",", ".");
  } else {
    normalized = cleaned;
  }

  return Number(normalized);
}

/** Quantidade digitada: inteiro ≥ 1, com teto SHOPPING_MAX_QTY. */
export function parseQty(s: string): number {
  const n = Math.floor(Number(String(s).trim()));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, SHOPPING_MAX_QTY) : 1;
}

// ── Valor digitado no Financeiro ──────────────────────────────────────────────────────────────
//
// A pessoa digita o valor como fala (#68): "10" é R$ 10,00, "10,5" é R$ 10,50, "1.234,56" é
// R$ 1.234,56, "12.50" é R$ 12,50. Antes os dígitos entravam pela direita, em centavos, e "10"
// virava R$ 0,10. A leitura dos separadores é a de `parsePrice` (último separador é o decimal;
// separador único isolando 3 dígitos é milhar). A moeda é do LIVRO: no iene não há casas decimais.

/** Casas decimais da moeda, segundo o Intl. Iene 0, real 2, dinar 3. Moeda desconhecida → 2. */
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

/** Teto de um valor do Financeiro, em unidade maior (1 milhão na moeda, como o servidor). */
export const FINANCE_MAX_AMOUNT = 1_000_000;

export type AmountInputError = "invalid" | "negative" | "zero" | "too_large";

/** O campo só aceita o que pode compor um valor: dígitos, separadores, espaço e o sinal (que vira erro). */
export function cleanAmountInput(raw: string): string {
  return String(raw)
    .replace(/[^\d.,\s-]/g, "")
    .slice(0, 24);
}

/** O valor digitado, em unidade MAIOR (1.234,56 → 1234.56), arredondado às casas da moeda. Texto
 *  inválido, negativo ou vazio vale 0; quem salva confere antes com `amountInputError`. */
export function parseAmountInput(text: string, locale: string, currency?: string | null): number {
  const raw = String(text);
  if (raw.includes("-")) return 0;
  const cleaned = raw.trim().replace(/\s/g, "");
  if (!cleaned || /[^\d.,]/.test(cleaned)) return 0;
  const places = currencyDigits(locale, currency);
  // Moeda sem casas decimais: todo separador é de milhar.
  const value = places === 0 ? Number(cleaned.replace(/[.,]/g, "")) : parsePriceUncapped(cleaned);
  const factor = 10 ** places;
  return Number.isFinite(value) && value > 0 ? Math.round(value * factor) / factor : 0;
}

/** Por que o valor não pode ser salvo, ou null. Vazio conta como zero. */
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

/** Centavos guardados → o texto do campo, agrupado no locale. É o que abre o diálogo de edição. */
export function centsToAmountInput(cents: number, locale: string, currency?: string | null): string {
  const places = currencyDigits(locale, currency);
  return groupAmount(Math.round(cents) / 100, locale, places);
}
