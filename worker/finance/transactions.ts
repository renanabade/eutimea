// Transactions: relations within the same book and encrypted text fields.
import { FinanceError, requireFinance, requireFinanceDay, type FinanceContext } from "./access";
import type { Env } from "../env";
import { LIMITS } from "../../shared/limits";
import { abrir, fechar, CIFRADOS, T_TX } from "./crypto";
import { livroDe } from "./books";
import { contaDoLivro } from "./accounts";
import { commitFinanceWrite, financeCreateId } from "./writes";
import type { Transaction, CreateTransaction, UpdateTransaction } from "../../shared/finance/contracts";

export interface TxRow {
  id: string;
  user_id: string;
  book_id: string;
  party: string;
  party_enc: string | null;
  note: string;
  note_enc: string | null;
  enc: number;
  kind: Transaction["kind"];
  amount_cents: number;
  occurred_on: string;
  account_id: string;
  dest_account_id: string | null;
  category: Transaction["category"];
  repeat_period: Transaction["repeat_period"];
  repeat_next: string | null;
  subscription_id: string | null;
  created_at: string;
  updated_at: string;
}

export async function txParaCliente(db: D1Database, env: Env, r: TxRow): Promise<Transaction> {
  const texto = await abrir(db, env, T_TX, r);
  return {
    id: r.id,
    book_id: r.book_id,
    kind: r.kind,
    amount_cents: r.amount_cents,
    occurred_on: r.occurred_on,
    account_id: r.account_id,
    dest_account_id: r.dest_account_id,
    category: r.category,
    party: texto.party || null,
    note: texto.note || null,
    repeat_period: r.repeat_period,
    repeat_next: r.repeat_next,
    subscription_id: r.subscription_id,
  };
}

async function validarVinculos(
  ctx: FinanceContext,
  bookId: string,
  tx: Pick<Transaction, "kind" | "account_id" | "dest_account_id" | "subscription_id">,
) {
  if (!(await contaDoLivro(ctx.env.DB, ctx.userId, bookId, tx.account_id))) {
    throw new FinanceError("account_not_found");
  }
  if (tx.kind === "transfer") {
    if (!tx.dest_account_id || tx.dest_account_id === tx.account_id) {
      throw new FinanceError("invalid_transfer");
    }
    if (!(await contaDoLivro(ctx.env.DB, ctx.userId, bookId, tx.dest_account_id))) {
      throw new FinanceError("account_not_found");
    }
  }
  if (tx.subscription_id !== null) {
    if (tx.kind !== "expense") throw new FinanceError("invalid_charge_payment");
    const assinatura = await ctx.env.DB.prepare(
      "SELECT 1 FROM finance_subscriptions WHERE id = ?1 AND user_id = ?2 AND book_id = ?3",
    )
      .bind(tx.subscription_id, ctx.userId, bookId)
      .first();
    if (!assinatura) throw new FinanceError("not_found");
  }
}

export async function createTransaction(ctx: FinanceContext, body: CreateTransaction): Promise<Transaction> {
  requireFinanceDay(await requireFinance(ctx), body.occurred_on);
  const userId = ctx.userId;

  const livro = await livroDe(ctx, body.book_id);
  if (!livro) throw new FinanceError("not_found");

  const total = await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM finance_transactions WHERE user_id = ?1")
    .bind(userId)
    .first<{ n: number }>();
  if ((total?.n ?? 0) >= LIMITS.financeTransactions) {
    throw new FinanceError("limit_reached", { limit: "financeTransactions" });
  }

  const transferencia = body.kind === "transfer";
  await validarVinculos(ctx, livro.id, {
    ...body,
    dest_account_id: body.dest_account_id ?? null,
    subscription_id: body.subscription_id ?? null,
  });

  const id = financeCreateId(ctx, "transaction");
  const { claro, cifra, enc } = await fechar(ctx.env.DB, ctx.env, T_TX, userId, id, {
    party: body.party ?? "",
    note: body.note ?? "",
  });

  const insert = ctx.env.DB.prepare(
    `INSERT INTO finance_transactions
       (id, user_id, book_id, party, party_enc, note, note_enc, enc,
        kind, amount_cents, occurred_on, account_id, dest_account_id, category,
        repeat_period, repeat_next, subscription_id)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)`,
  ).bind(
    id,
    userId,
    livro.id,
    claro.party ?? "",
    cifra.party ?? null,
    claro.note ?? "",
    cifra.note ?? null,
    enc,
    body.kind,
    body.amount_cents,
    body.occurred_on,
    body.account_id,
    transferencia ? body.dest_account_id! : null,
    transferencia ? null : (body.category ?? null), // a transfer has no category: it is not spending
    body.repeat_period ?? null,
    body.repeat_next ?? null,
    body.kind === "expense" ? (body.subscription_id ?? null) : null,
  );
  await commitFinanceWrite(ctx, "transaction", id, [insert]);

  const row = (await ctx.env.DB.prepare("SELECT * FROM finance_transactions WHERE id = ?1 AND user_id = ?2")
    .bind(id, userId)
    .first<TxRow>())!;
  return txParaCliente(ctx.env.DB, ctx.env, row);
}

export async function updateTransaction(
  ctx: FinanceContext,
  id: string,
  body: UpdateTransaction,
): Promise<Transaction> {
  const access = await requireFinance(ctx);
  const userId = ctx.userId;

  const atual = await ctx.env.DB.prepare("SELECT * FROM finance_transactions WHERE id = ?1 AND user_id = ?2")
    .bind(id, userId)
    .first<TxRow>();
  if (!atual) throw new FinanceError("not_found");
  requireFinanceDay(access, atual.occurred_on, body.occurred_on);

  // PATCH validates the final combination: changing only the source can also produce "from X to X".
  const kind = body.kind ?? atual.kind;
  const accountId = body.account_id ?? atual.account_id;
  const destAccountId =
    kind === "transfer" ? (body.dest_account_id === undefined ? atual.dest_account_id : body.dest_account_id) : null;
  const subscriptionId = body.subscription_id === undefined ? atual.subscription_id : body.subscription_id;
  await validarVinculos(ctx, atual.book_id, {
    kind,
    account_id: accountId,
    dest_account_id: destAccountId,
    subscription_id: subscriptionId,
  });

  const sets = ["updated_at = datetime('now')"];
  const vals: unknown[] = [];
  let n = 1;

  if (body.party !== undefined || body.note !== undefined) {
    const antes = await abrir(ctx.env.DB, ctx.env, T_TX, atual);
    const { claro, cifra, enc } = await fechar(ctx.env.DB, ctx.env, T_TX, userId, id, {
      party: (body.party === undefined ? antes.party : body.party) ?? "",
      note: (body.note === undefined ? antes.note : body.note) ?? "",
    });
    for (const campo of CIFRADOS[T_TX]) {
      sets.push(`${campo} = ?${n}`);
      vals.push(claro[campo] ?? "");
      n++;
      sets.push(`${campo}_enc = ?${n}`);
      vals.push(cifra[campo] ?? null);
      n++;
    }
    sets.push(`enc = ?${n}`);
    vals.push(enc);
    n++;
  }

  const simples: [string, unknown][] = [];
  if (body.kind !== undefined) simples.push(["kind", body.kind]);
  if (body.amount_cents !== undefined) simples.push(["amount_cents", body.amount_cents]);
  if (body.occurred_on !== undefined) simples.push(["occurred_on", body.occurred_on]);
  if (body.account_id !== undefined) simples.push(["account_id", body.account_id]);
  if (body.dest_account_id !== undefined) simples.push(["dest_account_id", destAccountId]);
  if (body.category !== undefined) simples.push(["category", kind === "transfer" ? null : body.category]);
  if (body.repeat_period !== undefined) simples.push(["repeat_period", body.repeat_period]);
  if (body.repeat_next !== undefined) simples.push(["repeat_next", body.repeat_next]);
  if (body.subscription_id !== undefined) simples.push(["subscription_id", subscriptionId]);
  for (const [col, v] of simples) {
    sets.push(`${col} = ?${n}`);
    vals.push(v);
    n++;
  }

  if (sets.length === 1) throw new FinanceError("nothing_to_update");

  // Same normalization as creation, including when kind/category/destination were omitted.
  if (body.dest_account_id === undefined && kind !== "transfer") sets.push("dest_account_id = NULL");
  if (body.category === undefined && kind === "transfer") sets.push("category = NULL");

  await commitFinanceWrite(ctx, "transaction", id, [
    ctx.env.DB.prepare(
      `UPDATE finance_transactions SET ${sets.join(", ")} WHERE id = ?${n} AND user_id = ?${n + 1}`,
    ).bind(...vals, id, userId),
  ]);

  const row = (await ctx.env.DB.prepare("SELECT * FROM finance_transactions WHERE id = ?1 AND user_id = ?2")
    .bind(id, userId)
    .first<TxRow>())!;
  return txParaCliente(ctx.env.DB, ctx.env, row);
}

export async function deleteTransaction(ctx: FinanceContext, id: string): Promise<void> {
  const access = await requireFinance(ctx);
  const userId = ctx.userId;

  const dono = await ctx.env.DB.prepare("SELECT occurred_on FROM finance_transactions WHERE id = ?1 AND user_id = ?2")
    .bind(id, userId)
    .first<{ occurred_on: string }>();
  if (!dono) throw new FinanceError("not_found");
  requireFinanceDay(access, dono.occurred_on);
  await commitFinanceWrite(ctx, "transaction", id, [
    ctx.env.DB.prepare("DELETE FROM finance_transactions WHERE id = ?1 AND user_id = ?2").bind(id, userId),
  ]);
}
