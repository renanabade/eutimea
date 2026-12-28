// shared/finance/budget.ts — ORÇAMENTO POR CATEGORIA. Núcleo puro: um limite mensal por categoria
// de gasto, no livro; o gasto vem do mês já montado (monthView.byCategory). Sem placar nem cor de
// alarme: diz quanto foi e quanto falta, ou quanto passou.
import { z } from "zod";
import { FINANCE_CATEGORIES, type FinanceCategory } from "./contracts";

export type Budgets = Partial<Record<FinanceCategory, number>>;

/** Categorias de gasto que aceitam limite (entradas como salário e presente ficam de fora). */
export const BUDGET_CATEGORIES: readonly FinanceCategory[] = [
  "food",
  "home",
  "transport",
  "subscriptions",
  "leisure",
  "health",
  "education",
  "work",
  "other",
];

export interface BudgetLine {
  category: FinanceCategory;
  spent: number;
  limit: number;
  left: number;
  over: number;
  share: number;
}

/** Lê o JSON guardado no livro, descartando o que não for categoria de gasto com valor positivo. */
export function parseBudgets(raw: unknown): Budgets {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  if (!value || typeof value !== "object") return {};
  const out: Budgets = {};
  for (const category of BUDGET_CATEGORIES) {
    const cents = (value as Record<string, unknown>)[category];
    if (Number.isSafeInteger(cents) && (cents as number) > 0) out[category] = cents as number;
  }
  return out;
}

/** Uma linha por categoria com limite: gasto do mês, quanto falta, quanto passou e a fração (0–1). */
export function budgetLines(
  spentByCategory: ReadonlyArray<{ category: string; cents: number }>,
  budgets: Budgets,
): BudgetLine[] {
  const spent = new Map(spentByCategory.map((row) => [row.category, row.cents]));
  return BUDGET_CATEGORIES.filter((category) => budgets[category]).map((category) => {
    const limit = budgets[category]!;
    const used = spent.get(category) ?? 0;
    return {
      category,
      spent: used,
      limit,
      left: Math.max(0, limit - used),
      over: Math.max(0, used - limit),
      share: Math.min(1, used / limit),
    };
  });
}

/** O que a rota aceita: limite positivo em centavos por categoria de gasto; {} limpa. */
export const budgetsSchema = z
  .object({
    budgets: z.partialRecord(z.enum(FINANCE_CATEGORIES), z.number().int().min(1).max(100_000_000)),
  })
  .strict();
