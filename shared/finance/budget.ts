// shared/finance/budget.ts: BUDGET BY CATEGORY. Pure core: a monthly limit per expense category,
// in the book; spending comes from the already assembled month (monthView.byCategory). No score or alarm
// color: it says how much was spent and how much is left, or how much it went over.
import { z } from "zod";
import { FINANCE_CATEGORIES, type FinanceCategory } from "./contracts";

export type Budgets = Partial<Record<FinanceCategory, number>>;

/** Expense categories that accept a limit (income such as salary and gifts is left out). */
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

/** Reads the JSON stored in the book, discarding anything that is not an expense category with a positive value. */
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

/** One row per category with a limit: month spending, amount left, amount over and the fraction (0–1). */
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

/** What the route accepts: a positive limit in cents per expense category; {} clears. */
export const budgetsSchema = z
  .object({
    budgets: z.partialRecord(z.enum(FINANCE_CATEGORIES), z.number().int().min(1).max(100_000_000)),
  })
  .strict();
