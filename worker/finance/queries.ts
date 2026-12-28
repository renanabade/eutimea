// Overview: full balance, the month's transactions and legacy adoption in the default book.
import { FinanceError, requireFinance, type FinanceContext } from "./access";
import { livroParaLeitura, bookParaCliente, type BookRow } from "./books";
import { movimento, accParaCliente, type AccRow } from "./accounts";
import { txParaCliente, type TxRow } from "./transactions";
import { subParaCliente, type SubRow } from "./subscriptions";
import type { Overview } from "../../shared/finance/contracts";

export async function getOverview(
  ctx: FinanceContext,
  query: { book?: string; month?: string } = {},
): Promise<Overview> {
  const access = await requireFinance(ctx);
  const userId = ctx.userId;

  const pedido = query.book;
  const livro = await livroParaLeitura(ctx, pedido || undefined);
  if (!livro) throw new FinanceError("not_found");

  // Adoption of the 0050 subscriptions (see `livroPadrao`): they go into the default book.
  if (livro.is_default === 1 && !livro.virtual) {
    await ctx.env.DB.prepare("UPDATE finance_subscriptions SET book_id = ?1 WHERE user_id = ?2 AND book_id IS NULL")
      .bind(livro.id, userId)
      .run();
  }

  let mes = /^\d{4}-\d{2}$/.test(query.month ?? "") ? query.month! : null;
  // Free preview: current month only; with no month requested, the overview is that month's.
  if (!access.premium) {
    const corrente = access.today.slice(0, 7);
    if (mes && mes !== corrente)
      throw new FinanceError("preview_limit", { feature: "finance", limit: "finance_month", month: corrente });
    mes = corrente;
  }
  const inicio = mes ? `${mes}-01` : null;
  // The end is the first day of the following month, compared with `<`: this way February, 31-day months and leap
  // years need no table of how many days each month has.
  const fim = mes ? proximoMes(mes) + "-01" : null;

  const livrosRes = await ctx.env.DB.prepare(
    "SELECT * FROM finance_books WHERE user_id = ?1 ORDER BY is_default DESC, position, created_at",
  )
    .bind(userId)
    .all<BookRow>();

  const contasRes = await ctx.env.DB.prepare(
    "SELECT * FROM finance_accounts WHERE user_id = ?1 AND book_id = ?2 ORDER BY kind = 'card', position, created_at",
  )
    .bind(userId, livro.id)
    .all<AccRow>();

  const txRes = inicio
    ? await ctx.env.DB.prepare(
        `SELECT * FROM finance_transactions
         WHERE user_id = ?1 AND book_id = ?2 AND occurred_on >= ?3 AND occurred_on < ?4
         ORDER BY occurred_on DESC, created_at DESC, id DESC`,
      )
        .bind(userId, livro.id, inicio, fim)
        .all<TxRow>()
    : await ctx.env.DB.prepare(
        `SELECT * FROM finance_transactions WHERE user_id = ?1 AND book_id = ?2
         ORDER BY occurred_on DESC, created_at DESC LIMIT 200`,
      )
        .bind(userId, livro.id)
        .all<TxRow>();

  const subsRes = await ctx.env.DB.prepare(
    `SELECT * FROM finance_subscriptions WHERE user_id = ?1 AND book_id = ?2
     ORDER BY active DESC, next_charge IS NULL, next_charge, created_at`,
  )
    .bind(userId, livro.id)
    .all<SubRow>();

  const mov = await movimento(ctx.env.DB, userId, livro.id);
  const [books, book, accounts, transactions, subscriptions] = await Promise.all([
    Promise.all(livrosRes.results.map((r) => bookParaCliente(ctx.env.DB, ctx.env, r))),
    bookParaCliente(ctx.env.DB, ctx.env, livro),
    Promise.all(contasRes.results.map((r) => accParaCliente(ctx.env.DB, ctx.env, r, mov))),
    Promise.all(txRes.results.map((r) => txParaCliente(ctx.env.DB, ctx.env, r))),
    Promise.all(subsRes.results.map((r) => subParaCliente(ctx.env.DB, ctx.env, r))),
  ]);

  return { books, book, accounts, transactions, subscriptions, month: mes };
}

function proximoMes(mes: string): string {
  const [y, m] = mes.split("-").map(Number);
  return m! >= 12 ? `${y! + 1}-01` : `${y}-${String(m! + 1).padStart(2, "0")}`;
}
