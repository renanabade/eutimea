// Subscriptions, including optional legacy links.
import { FinanceError, requireFinance, type FinanceContext } from "./access";
import type { Env } from "../env";
import { LIMITS } from "../../shared/limits";
import { abrir, fechar, CIFRADOS, T_SUB } from "./crypto";
import { livroDe } from "./books";
import { contaDoLivro } from "./accounts";
import { commitFinanceWrite, financeCreateId } from "./writes";
import type { Subscription, CreateSubscription, UpdateSubscription } from "../../shared/finance/contracts";

export interface SubRow {
  id: string;
  user_id: string;
  name: string;
  name_enc: string | null;
  card_label: string;
  card_label_enc: string | null;
  note: string;
  note_enc: string | null;
  enc: number;
  amount_cents: number;
  currency: string;
  period: Subscription["period"];
  charge_kind: NonNullable<Subscription["charge_kind"]>;
  next_charge: string | null;
  active: number;
  book_id: string | null;
  account_id: string | null;
  category: Subscription["category"];
  paid_charges: string | Subscription["paid_charges"];
  ends_on?: string | null;
  total_cents?: number | null;
  created_at: string;
  updated_at: string;
}

async function supportsChargeKind(db: D1Database): Promise<boolean> {
  const columns = await db.prepare("PRAGMA table_info(finance_subscriptions)").all<{ name: string }>();
  return columns.results.some((column) => column.name === "charge_kind");
}

export async function subParaCliente(db: D1Database, env: Env, r: SubRow): Promise<Subscription> {
  const texto = await abrir(db, env, T_SUB, r);
  return {
    id: r.id,
    name: texto.name ?? "",
    amount_cents: r.amount_cents,
    currency: r.currency,
    period: r.period,
    charge_kind: r.charge_kind ?? "subscription",
    next_charge: r.next_charge,
    card_label: texto.card_label || null,
    note: texto.note || null,
    active: r.active === 1,
    book_id: r.book_id,
    account_id: r.account_id,
    category: r.category,
    paid_charges: Array.isArray(r.paid_charges) ? r.paid_charges : JSON.parse(r.paid_charges || "[]"),
    ends_on: r.ends_on ?? null,
    total_cents: r.total_cents ?? null,
    created_at: r.created_at,
  };
}

export async function listSubscriptions(ctx: FinanceContext): Promise<Subscription[]> {
  await requireFinance(ctx);

  const res = await ctx.env.DB.prepare(
    `SELECT * FROM finance_subscriptions WHERE user_id = ?1
     ORDER BY active DESC, next_charge IS NULL, next_charge, created_at`,
  )
    .bind(ctx.userId)
    .all<SubRow>();

  const subscriptions = await Promise.all(res.results.map((r) => subParaCliente(ctx.env.DB, ctx.env, r)));
  return subscriptions;
}

export async function createSubscription(ctx: FinanceContext, body: CreateSubscription): Promise<Subscription> {
  await requireFinance(ctx);

  const userId = ctx.userId;

  const total = await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM finance_subscriptions WHERE user_id = ?1")
    .bind(userId)
    .first<{ n: number }>();
  if ((total?.n ?? 0) >= LIMITS.financeSubscriptions) {
    throw new FinanceError("limit_reached", { limit: "financeSubscriptions" });
  }

  const livro = await livroDe(ctx, body.book_id ?? undefined);
  if (!livro) throw new FinanceError("not_found");

  if (body.account_id != null && !(await contaDoLivro(ctx.env.DB, userId, livro.id, body.account_id))) {
    throw new FinanceError("account_not_found");
  }

  const id = financeCreateId(ctx, "subscription");
  const { claro, cifra, enc } = await fechar(ctx.env.DB, ctx.env, T_SUB, userId, id, {
    name: body.name,
    card_label: body.card_label ?? "",
    note: body.note ?? "",
  });

  const withKind = await supportsChargeKind(ctx.env.DB);
  const insert = withKind
    ? ctx.env.DB.prepare(
        `INSERT INTO finance_subscriptions
       (id, user_id, name, name_enc, card_label, card_label_enc, note, note_enc, enc,
        amount_cents, currency, period, charge_kind, next_charge, active, book_id, account_id, category)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)`,
      ).bind(
        id,
        userId,
        claro.name ?? "",
        cifra.name ?? null,
        claro.card_label ?? "",
        cifra.card_label ?? null,
        claro.note ?? "",
        cifra.note ?? null,
        enc,
        body.amount_cents,
        body.currency,
        body.period,
        body.charge_kind ?? "subscription",
        body.next_charge ?? null,
        body.active === false ? 0 : 1,
        livro.id,
        body.account_id ?? null,
        body.category ?? null,
      )
    : ctx.env.DB.prepare(
        `INSERT INTO finance_subscriptions
       (id, user_id, name, name_enc, card_label, card_label_enc, note, note_enc, enc,
        amount_cents, currency, period, next_charge, active, book_id, account_id, category)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)`,
      ).bind(
        id,
        userId,
        claro.name ?? "",
        cifra.name ?? null,
        claro.card_label ?? "",
        cifra.card_label ?? null,
        claro.note ?? "",
        cifra.note ?? null,
        enc,
        body.amount_cents,
        body.currency,
        body.period,
        body.next_charge ?? null,
        body.active === false ? 0 : 1,
        livro.id,
        body.account_id ?? null,
        body.category ?? null,
      );
  // The columns are born NULL; only an end and total sent on creation need the extra write.
  const fim = body.ends_on
    ? [
        ctx.env.DB.prepare("UPDATE finance_subscriptions SET ends_on = ?1 WHERE id = ?2 AND user_id = ?3").bind(
          body.ends_on,
          id,
          userId,
        ),
      ]
    : [];
  if (body.total_cents != null) {
    fim.push(
      ctx.env.DB.prepare("UPDATE finance_subscriptions SET total_cents = ?1 WHERE id = ?2 AND user_id = ?3").bind(
        body.total_cents,
        id,
        userId,
      ),
    );
  }
  await commitFinanceWrite(ctx, "subscription", id, [insert, ...fim]);

  const row = await ctx.env.DB.prepare("SELECT * FROM finance_subscriptions WHERE id = ?1 AND user_id = ?2")
    .bind(id, userId)
    .first<SubRow>();
  return subParaCliente(ctx.env.DB, ctx.env, row!);
}

export async function updateSubscription(
  ctx: FinanceContext,
  id: string,
  body: UpdateSubscription,
): Promise<Subscription> {
  await requireFinance(ctx);

  const userId = ctx.userId;

  const atual = await ctx.env.DB.prepare("SELECT * FROM finance_subscriptions WHERE id = ?1 AND user_id = ?2")
    .bind(id, userId)
    .first<SubRow>();
  if (!atual) throw new FinanceError("not_found");

  // book_id:null resolves to the default, as on creation; omitting it preserves even a legacy NULL. Persisting an
  // explicit NULL would be unstable: the overview would adopt the subscription on the next read. Changing the book
  // never implicitly swaps or removes the account (account_id:null unlinks it).
  let bookId = atual.book_id;
  if (body.book_id !== undefined) {
    const livro = await livroDe(ctx, body.book_id ?? undefined);
    if (!livro) throw new FinanceError("not_found");
    bookId = livro.id;
  } else if (bookId !== null && !(await livroDe(ctx, bookId))) {
    throw new FinanceError("not_found");
  }
  const accountId = body.account_id === undefined ? atual.account_id : body.account_id;
  if (accountId !== null && (bookId === null || !(await contaDoLivro(ctx.env.DB, userId, bookId, accountId)))) {
    throw new FinanceError("account_not_found");
  }
  if (bookId !== atual.book_id) {
    // Do not cut by month/date: any linked entry keeps its original book.
    const historicoIncompativel = await ctx.env.DB.prepare(
      "SELECT 1 FROM finance_transactions WHERE subscription_id = ?1 AND user_id = ?2 AND book_id IS NOT ?3 LIMIT 1",
    )
      .bind(id, userId, bookId)
      .first();
    if (historicoIncompativel) throw new FinanceError("subscription_book_conflict");
  }

  const sets: string[] = ["updated_at = datetime('now')"];
  const vals: unknown[] = [];
  let n = 1;

  // Text: the three are re-encrypted TOGETHER when any one changes. Writing one new field and leaving `enc` lying
  // about the others is how data gets silently corrupted (same pact as categories).
  const mudouTexto = body.name !== undefined || body.card_label !== undefined || body.note !== undefined;
  if (mudouTexto) {
    const antes = await abrir(ctx.env.DB, ctx.env, T_SUB, atual);
    const { claro, cifra, enc } = await fechar(ctx.env.DB, ctx.env, T_SUB, userId, id, {
      name: body.name ?? antes.name ?? "",
      card_label: (body.card_label === undefined ? antes.card_label : body.card_label) ?? "",
      note: (body.note === undefined ? antes.note : body.note) ?? "",
    });
    for (const campo of CIFRADOS[T_SUB]) {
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

  if (body.amount_cents !== undefined) {
    sets.push(`amount_cents = ?${n}`);
    vals.push(body.amount_cents);
    n++;
  }
  if (body.currency !== undefined) {
    sets.push(`currency = ?${n}`);
    vals.push(body.currency);
    n++;
  }
  if (body.period !== undefined) {
    sets.push(`period = ?${n}`);
    vals.push(body.period);
    n++;
  }
  if (body.charge_kind !== undefined) {
    sets.push(`charge_kind = ?${n}`);
    vals.push(body.charge_kind);
    n++;
  }
  if (body.next_charge !== undefined) {
    sets.push(`next_charge = ?${n}`);
    vals.push(body.next_charge);
    n++;
  }
  if (body.active !== undefined) {
    sets.push(`active = ?${n}`);
    vals.push(body.active ? 1 : 0);
    n++;
  }
  if (body.book_id !== undefined) {
    sets.push(`book_id = ?${n}`);
    vals.push(bookId);
    n++;
  }
  if (body.account_id !== undefined) {
    sets.push(`account_id = ?${n}`);
    vals.push(body.account_id);
    n++;
  }
  if (body.category !== undefined) {
    sets.push(`category = ?${n}`);
    vals.push(body.category);
    n++;
  }
  if (body.paid_charges !== undefined) {
    sets.push(`paid_charges = ?${n}`);
    vals.push(JSON.stringify(body.paid_charges));
    n++;
  }
  if (body.ends_on !== undefined) {
    sets.push(`ends_on = ?${n}`);
    vals.push(body.ends_on);
    n++;
  }
  if (body.total_cents !== undefined) {
    sets.push(`total_cents = ?${n}`);
    vals.push(body.total_cents);
    n++;
  }

  if (sets.length === 1) throw new FinanceError("nothing_to_update");

  await commitFinanceWrite(ctx, "subscription", id, [
    ctx.env.DB.prepare(
      `UPDATE finance_subscriptions SET ${sets.join(", ")} WHERE id = ?${n} AND user_id = ?${n + 1}`,
    ).bind(...vals, id, userId),
  ]);

  const row = await ctx.env.DB.prepare("SELECT * FROM finance_subscriptions WHERE id = ?1 AND user_id = ?2")
    .bind(id, userId)
    .first<SubRow>();
  return subParaCliente(ctx.env.DB, ctx.env, row!);
}

export async function deleteSubscription(ctx: FinanceContext, id: string): Promise<void> {
  await requireFinance(ctx);

  const userId = ctx.userId;

  const dono = await ctx.env.DB.prepare("SELECT 1 FROM finance_subscriptions WHERE id = ?1 AND user_id = ?2")
    .bind(id, userId)
    .first();
  if (!dono) throw new FinanceError("not_found");

  await commitFinanceWrite(ctx, "subscription", id, [
    ctx.env.DB.prepare("DELETE FROM finance_subscriptions WHERE id = ?1 AND user_id = ?2").bind(id, userId),
  ]);
}
