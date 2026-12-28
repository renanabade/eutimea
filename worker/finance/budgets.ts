// worker/finance/budgets.ts: the book's budget per category (shared/finance/budget.ts). Single domain operation
// (screen and Assistant): the owner comes from the session; the book must belong to the account.
import { livroParaLeitura } from "./books";
import { parseBudgets, type Budgets } from "../../shared/finance/budget";
import { FinanceError, requireFinance, type FinanceContext } from "./access";

async function ownBook(ctx: FinanceContext, bookId: string) {
  await requireFinance(ctx);
  const book = await ctx.env.DB.prepare("SELECT id FROM finance_books WHERE id = ?1 AND user_id = ?2")
    .bind(bookId, ctx.userId)
    .first();
  if (!book) throw new FinanceError("not_found");
}

export async function readBudgets(ctx: FinanceContext, bookId: string): Promise<Budgets> {
  // The default book that has not become a row yet (read without write) has no budget.
  if ((await livroParaLeitura(ctx, bookId))?.virtual) return {};
  await ownBook(ctx, bookId);
  const row = await ctx.env.DB.prepare(
    "SELECT budgets_json FROM finance_book_budgets WHERE book_id = ?1 AND user_id = ?2",
  )
    .bind(bookId, ctx.userId)
    .first<{ budgets_json: string }>();
  return parseBudgets(row?.budgets_json ?? "{}");
}

export async function saveBudgets(ctx: FinanceContext, bookId: string, budgets: Budgets): Promise<Budgets> {
  await ownBook(ctx, bookId);
  const clean = parseBudgets(budgets);
  await ctx.env.DB.prepare(
    `INSERT INTO finance_book_budgets(book_id, user_id, budgets_json) VALUES (?1, ?2, ?3)
     ON CONFLICT(book_id) DO UPDATE SET budgets_json = excluded.budgets_json, updated_at = datetime('now') WHERE finance_book_budgets.user_id = excluded.user_id`,
  )
    .bind(bookId, ctx.userId, JSON.stringify(clean))
    .run();
  return clean;
}
