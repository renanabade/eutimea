// Accounts, cards and balances computed over the book's entire history.
import { FinanceError, requireFinance, type FinanceContext } from "./access";
import type { Env } from "../env";
import { LIMITS } from "../../shared/limits";
import { abrir, fechar, CIFRADOS, T_ACC } from "./crypto";
import { livroDe } from "./books";
import { commitFinanceWrite, financeCreateId } from "./writes";
import type { Account, CreateAccount, UpdateAccount } from "../../shared/finance/contracts";
import { accountBalance } from "../../shared/finance/balances";

export interface AccRow {
  id: string;
  user_id: string;
  book_id: string;
  name: string;
  name_enc: string | null;
  institution: string;
  institution_enc: string | null;
  enc: number;
  kind: Account["kind"];
  last4: string | null;
  opening_cents: number;
  limit_cents: number | null;
  closing_day: number | null;
  due_day: number | null;
  pay_from_id: string | null;
  color: string | null;
  archived: number;
  position: number;
  created_at: string;
  updated_at: string;
  statements?: string | Account["statements"];
}

export async function movimento(db: D1Database, userId: string, bookId: string) {
  const saiu = await db
    .prepare(
      `SELECT account_id AS id,
            SUM(CASE WHEN kind = 'income'   THEN amount_cents ELSE 0 END) AS entrou,
            SUM(CASE WHEN kind = 'expense'  THEN amount_cents ELSE 0 END) AS gastou,
            SUM(CASE WHEN kind = 'transfer' THEN amount_cents ELSE 0 END) AS mandou
     FROM finance_transactions WHERE user_id = ?1 AND book_id = ?2 GROUP BY account_id`,
    )
    .bind(userId, bookId)
    .all<{ id: string; entrou: number; gastou: number; mandou: number }>();

  const chegou = await db
    .prepare(
      `SELECT dest_account_id AS id, SUM(amount_cents) AS recebeu
     FROM finance_transactions
     WHERE user_id = ?1 AND book_id = ?2 AND kind = 'transfer' AND dest_account_id IS NOT NULL
     GROUP BY dest_account_id`,
    )
    .bind(userId, bookId)
    .all<{ id: string; recebeu: number }>();

  const mapa = new Map<string, { entrou: number; gastou: number; mandou: number; recebeu: number }>();
  const linha = (id: string) => {
    let v = mapa.get(id);
    if (!v) {
      v = { entrou: 0, gastou: 0, mandou: 0, recebeu: 0 };
      mapa.set(id, v);
    }
    return v;
  };
  for (const r of saiu.results) {
    const v = linha(r.id);
    v.entrou = r.entrou;
    v.gastou = r.gastou;
    v.mandou = r.mandou;
  }
  for (const r of chegou.results) linha(r.id).recebeu = r.recebeu;
  return mapa;
}

export async function accParaCliente(
  db: D1Database,
  env: Env,
  r: AccRow,
  mov: Map<string, { entrou: number; gastou: number; mandou: number; recebeu: number }>,
): Promise<Account> {
  const texto = await abrir(db, env, T_ACC, r);
  const m = mov.get(r.id) ?? { entrou: 0, gastou: 0, mandou: 0, recebeu: 0 };
  return {
    id: r.id,
    book_id: r.book_id,
    kind: r.kind,
    name: texto.name ?? "",
    institution: texto.institution || null,
    last4: r.last4,
    opening_cents: r.opening_cents,
    limit_cents: r.limit_cents,
    closing_day: r.closing_day,
    due_day: r.due_day,
    pay_from_id: r.pay_from_id,
    color: r.color,
    archived: r.archived === 1,
    statements: Array.isArray(r.statements) ? r.statements : JSON.parse(r.statements || "[]"),
    ...accountBalance(r.opening_cents, r.kind, m),
  };
}

export async function contaDoLivro(db: D1Database, userId: string, bookId: string, accountId: string) {
  return db
    .prepare("SELECT 1 FROM finance_accounts WHERE id = ?1 AND user_id = ?2 AND book_id = ?3")
    .bind(accountId, userId, bookId)
    .first();
}

async function validarContaPagamento(ctx: FinanceContext, bookId: string, payFromId: string | null) {
  if (payFromId === null) return;
  const conta = await ctx.env.DB.prepare(
    "SELECT 1 FROM finance_accounts WHERE id = ?1 AND user_id = ?2 AND book_id = ?3 AND kind <> 'card'",
  )
    .bind(payFromId, ctx.userId, bookId)
    .first();
  if (!conta) throw new FinanceError("account_not_found");
}

export async function createAccount(ctx: FinanceContext, body: CreateAccount): Promise<Account> {
  await requireFinance(ctx);
  const userId = ctx.userId;

  const livro = await livroDe(ctx, body.book_id);
  if (!livro) throw new FinanceError("not_found");

  const total = await ctx.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM finance_accounts WHERE user_id = ?1 AND book_id = ?2",
  )
    .bind(userId, livro.id)
    .first<{ n: number }>();
  if ((total?.n ?? 0) >= LIMITS.financeAccounts) {
    throw new FinanceError("limit_reached", { limit: "financeAccounts" });
  }

  await validarContaPagamento(ctx, livro.id, body.pay_from_id ?? null);

  const id = financeCreateId(ctx, "account");
  const { claro, cifra, enc } = await fechar(ctx.env.DB, ctx.env, T_ACC, userId, id, {
    name: body.name,
    institution: body.institution ?? "",
  });
  const cartao = body.kind === "card";
  const insert = ctx.env.DB.prepare(
    `INSERT INTO finance_accounts
       (id, user_id, book_id, name, name_enc, institution, institution_enc, enc,
        kind, last4, opening_cents, limit_cents, closing_day, due_day, pay_from_id, color, archived, position)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17,
             (SELECT COALESCE(MAX(position), 0) + 1 FROM finance_accounts WHERE user_id = ?2 AND book_id = ?3))`,
  ).bind(
    id,
    userId,
    livro.id,
    claro.name ?? "",
    cifra.name ?? null,
    claro.institution ?? "",
    cifra.institution ?? null,
    enc,
    body.kind,
    cartao ? (body.last4 ?? null) : null,
    body.opening_cents ?? 0,
    cartao ? (body.limit_cents ?? null) : null,
    cartao ? (body.closing_day ?? null) : null,
    cartao ? (body.due_day ?? null) : null,
    cartao ? (body.pay_from_id ?? null) : null,
    body.color ?? null,
    body.archived ? 1 : 0,
  );
  // The column is born as '[]'; only statements sent at creation need the extra write.
  const statements =
    cartao && body.statements?.length
      ? [
          ctx.env.DB.prepare("UPDATE finance_accounts SET statements = ?1 WHERE id = ?2 AND user_id = ?3").bind(
            JSON.stringify(body.statements),
            id,
            userId,
          ),
        ]
      : [];
  await commitFinanceWrite(ctx, "account", id, [insert, ...statements]);

  const row = (await ctx.env.DB.prepare("SELECT * FROM finance_accounts WHERE id = ?1 AND user_id = ?2")
    .bind(id, userId)
    .first<AccRow>())!;
  const mov = await movimento(ctx.env.DB, userId, livro.id);
  return accParaCliente(ctx.env.DB, ctx.env, row, mov);
}

export async function updateAccount(ctx: FinanceContext, id: string, body: UpdateAccount): Promise<Account> {
  await requireFinance(ctx);
  const userId = ctx.userId;

  const atual = await ctx.env.DB.prepare("SELECT * FROM finance_accounts WHERE id = ?1 AND user_id = ?2")
    .bind(id, userId)
    .first<AccRow>();
  if (!atual) throw new FinanceError("not_found");

  const payFromId = body.pay_from_id === undefined ? atual.pay_from_id : body.pay_from_id;
  if (payFromId === id) throw new FinanceError("account_not_found");
  await validarContaPagamento(ctx, atual.book_id, payFromId);
  // Changing the account type also affects the cards that already use it for payment.
  if (body.kind === "card") {
    const emUso = await ctx.env.DB.prepare(
      "SELECT 1 FROM finance_accounts WHERE pay_from_id = ?1 AND user_id = ?2 LIMIT 1",
    )
      .bind(id, userId)
      .first();
    if (emUso) throw new FinanceError("account_not_found");
  }

  const sets = ["updated_at = datetime('now')"];
  const vals: unknown[] = [];
  let n = 1;

  if (body.name !== undefined || body.institution !== undefined) {
    const antes = await abrir(ctx.env.DB, ctx.env, T_ACC, atual);
    const { claro, cifra, enc } = await fechar(ctx.env.DB, ctx.env, T_ACC, userId, id, {
      name: body.name ?? antes.name ?? "",
      institution: (body.institution === undefined ? antes.institution : body.institution) ?? "",
    });
    for (const campo of CIFRADOS[T_ACC]) {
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
  if (body.last4 !== undefined) simples.push(["last4", body.last4]);
  if (body.opening_cents !== undefined) simples.push(["opening_cents", body.opening_cents]);
  if (body.limit_cents !== undefined) simples.push(["limit_cents", body.limit_cents]);
  if (body.closing_day !== undefined) simples.push(["closing_day", body.closing_day]);
  if (body.due_day !== undefined) simples.push(["due_day", body.due_day]);
  if (body.pay_from_id !== undefined) simples.push(["pay_from_id", body.pay_from_id]);
  if (body.color !== undefined) simples.push(["color", body.color]);
  if (body.archived !== undefined) simples.push(["archived", body.archived ? 1 : 0]);
  if (body.statements !== undefined) simples.push(["statements", JSON.stringify(body.statements)]);
  for (const [col, v] of simples) {
    sets.push(`${col} = ?${n}`);
    vals.push(v);
    n++;
  }

  if (sets.length === 1) throw new FinanceError("nothing_to_update");

  await commitFinanceWrite(ctx, "account", id, [
    ctx.env.DB.prepare(`UPDATE finance_accounts SET ${sets.join(", ")} WHERE id = ?${n} AND user_id = ?${n + 1}`).bind(
      ...vals,
      id,
      userId,
    ),
  ]);

  const row = (await ctx.env.DB.prepare("SELECT * FROM finance_accounts WHERE id = ?1 AND user_id = ?2")
    .bind(id, userId)
    .first<AccRow>())!;
  const mov = await movimento(ctx.env.DB, userId, row.book_id);
  return accParaCliente(ctx.env.DB, ctx.env, row, mov);
}

export async function deleteAccount(ctx: FinanceContext, id: string): Promise<void> {
  await requireFinance(ctx);
  const userId = ctx.userId;

  const dono = await ctx.env.DB.prepare("SELECT 1 FROM finance_accounts WHERE id = ?1 AND user_id = ?2")
    .bind(id, userId)
    .first();
  if (!dono) throw new FinanceError("not_found");

  // Those that pointed here lose only the pointer. If the target vanished before the batch, the same condition as
  // the DELETE prevents an operation with no effect from doing partial cleanups.
  await commitFinanceWrite(ctx, "account", id, [
    ctx.env.DB.prepare(
      `UPDATE finance_accounts SET pay_from_id = NULL WHERE pay_from_id = ?1 AND user_id = ?2
      AND EXISTS (SELECT 1 FROM finance_accounts AS target WHERE target.id = ?1 AND target.user_id = ?2)`,
    ).bind(id, userId),
    ctx.env.DB.prepare(
      `UPDATE finance_subscriptions SET account_id = NULL WHERE account_id = ?1 AND user_id = ?2
      AND EXISTS (SELECT 1 FROM finance_accounts AS target WHERE target.id = ?1 AND target.user_id = ?2)`,
    ).bind(id, userId),
    ctx.env.DB.prepare("DELETE FROM finance_accounts WHERE id = ?1 AND user_id = ?2").bind(id, userId),
  ]);
}

/** One of the person's accounts, with legacy balance/statement computed in its book. */
export async function getAccount(ctx: FinanceContext, id: string): Promise<Account> {
  await requireFinance(ctx);
  const row = await ctx.env.DB.prepare("SELECT * FROM finance_accounts WHERE id = ?1 AND user_id = ?2")
    .bind(id, ctx.userId)
    .first<AccRow>();
  if (!row) throw new FinanceError("not_found");
  return accParaCliente(ctx.env.DB, ctx.env, row, await movimento(ctx.env.DB, ctx.userId, row.book_id));
}
