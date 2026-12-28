// Books and default book compatibility. Operations receive already validated inputs.
import { FinanceError, requireFinance, type FinanceContext } from "./access";
import { commitFinanceWrite, financeCreateId } from "./writes";
import type { Env } from "../env";
import { LIMITS } from "../../shared/limits";
import { abrir, fechar, T_BOOK } from "./crypto";
import type { Book, CreateBook, UpdateBook } from "../../shared/finance/contracts";

export interface BookRow {
  id: string;
  user_id: string;
  name: string;
  name_enc: string | null;
  enc: number;
  currency: string;
  is_default: number;
  position: number;
  created_at: string;
  updated_at: string;
}

export async function bookParaCliente(db: D1Database, env: Env, r: BookRow): Promise<Book> {
  const { name } = await abrir(db, env, T_BOOK, r);
  return { id: r.id, name, currency: r.currency, is_default: r.is_default === 1, position: r.position };
}

/**
 * The id of an account's default book, stable and derived from the account: it is what a GET returns before the row
 * exists and what the first write stores. This way the old app, which keeps the id received on read, writes to it
 * without knowing the row did not exist yet.
 */
export async function defaultBookId(userId: string): Promise<string> {
  const bytes = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`finance-default-book\n${userId}`)),
  ).slice(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const PRIMEIRO_LIVRO =
  "SELECT * FROM finance_books WHERE user_id = ?1 ORDER BY is_default DESC, position, created_at LIMIT 1";

async function moedaDaConta(ctx: FinanceContext): Promise<string> {
  const perfil = await ctx.env.DB.prepare("SELECT currency FROM users WHERE id = ?1")
    .bind(ctx.userId)
    .first<{ currency: string | null }>();
  return perfil?.currency || "BRL";
}

/**
 * WRITE: the default book, created if the account has none yet; the empty name is translated in the UI. No GET
 * calls this (see `livroParaLeitura`).
 */
export async function livroPadrao(ctx: FinanceContext): Promise<BookRow> {
  const userId = ctx.userId;
  const existente = await ctx.env.DB.prepare(PRIMEIRO_LIVRO).bind(userId).first<BookRow>();
  if (existente) return existente;
  await ctx.env.DB.prepare(
    `INSERT INTO finance_books (id, user_id, name, name_enc, enc, currency, is_default, position)
     SELECT ?1, ?2, '', NULL, 0, ?3, 1, 0
     WHERE NOT EXISTS (SELECT 1 FROM finance_books WHERE user_id = ?2)`,
  )
    .bind(await defaultBookId(userId), userId, await moedaDaConta(ctx))
    .run();
  return (await ctx.env.DB.prepare(PRIMEIRO_LIVRO).bind(userId).first<BookRow>())!;
}

/**
 * READ, no side effects: the requested book or the default that already exists. An account with no book gets the
 * default in memory only (`virtual`), with the id the first write will store.
 */
export async function livroParaLeitura(
  ctx: FinanceContext,
  id: string | undefined,
): Promise<(BookRow & { virtual?: true }) | null> {
  if (id) {
    const row = await ctx.env.DB.prepare("SELECT * FROM finance_books WHERE id = ?1 AND user_id = ?2")
      .bind(id, ctx.userId)
      .first<BookRow>();
    if (row) return row;
    if (id !== (await defaultBookId(ctx.userId))) return null;
  }
  const existente = await ctx.env.DB.prepare(PRIMEIRO_LIVRO).bind(ctx.userId).first<BookRow>();
  if (existente) return id ? null : existente;
  const agora = new Date().toISOString();
  return {
    id: await defaultBookId(ctx.userId),
    user_id: ctx.userId,
    name: "",
    name_enc: null,
    enc: 0,
    currency: await moedaDaConta(ctx),
    is_default: 1,
    position: 0,
    created_at: agora,
    updated_at: agora,
    virtual: true,
  };
}

/**
 * WRITE: the user's book; with no ID, or with the id of the default that does not exist yet, creates the default.
 */
export async function livroDe(ctx: FinanceContext, id: string | undefined): Promise<BookRow | null> {
  if (!id) return livroPadrao(ctx);
  const row = await ctx.env.DB.prepare("SELECT * FROM finance_books WHERE id = ?1 AND user_id = ?2")
    .bind(id, ctx.userId)
    .first<BookRow>();
  if (row) return row;
  if (id !== (await defaultBookId(ctx.userId))) return null;
  const criado = await livroPadrao(ctx);
  return criado.id === id ? criado : null;
}

export async function listBooks(ctx: FinanceContext): Promise<Book[]> {
  await requireFinance(ctx);
  const res = await ctx.env.DB.prepare(
    "SELECT * FROM finance_books WHERE user_id = ?1 ORDER BY is_default DESC, position, created_at",
  )
    .bind(ctx.userId)
    .all<BookRow>();
  // GET does not create: the account always SEES at least one book, but the default only becomes a row on the first
  // write.
  if (!res.results.length) {
    const virtual = (await livroParaLeitura(ctx, undefined))!;
    return [{ id: virtual.id, name: "", currency: virtual.currency, is_default: true, position: 0 }];
  }
  const books = await Promise.all(res.results.map((r) => bookParaCliente(ctx.env.DB, ctx.env, r)));
  return books;
}

export async function createBook(ctx: FinanceContext, body: CreateBook): Promise<Book> {
  // The free preview stays on the default book; another Finance book is Premium.
  if (!(await requireFinance(ctx)).premium)
    throw new FinanceError("preview_limit", { feature: "finance", limit: "finance_books" });
  const userId = ctx.userId;

  const total = await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM finance_books WHERE user_id = ?1")
    .bind(userId)
    .first<{ n: number }>();
  if ((total?.n ?? 0) >= LIMITS.financeBooks) {
    throw new FinanceError("limit_reached", { limit: "financeBooks" });
  }

  const id = financeCreateId(ctx, "book");
  const { claro, cifra, enc } = await fechar(ctx.env.DB, ctx.env, T_BOOK, userId, id, { name: body.name });
  await commitFinanceWrite(ctx, "book", id, [
    ctx.env.DB.prepare(
      `INSERT INTO finance_books (id, user_id, name, name_enc, enc, currency, is_default, position)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, (SELECT COALESCE(MAX(position), 0) + 1 FROM finance_books WHERE user_id = ?2))`,
    ).bind(id, userId, claro.name ?? "", cifra.name ?? null, enc, body.currency),
  ]);

  const row = (await ctx.env.DB.prepare("SELECT * FROM finance_books WHERE id = ?1").bind(id).first<BookRow>())!;
  return bookParaCliente(ctx.env.DB, ctx.env, row);
}

export async function updateBook(ctx: FinanceContext, id: string, body: UpdateBook): Promise<Book> {
  await requireFinance(ctx);
  const userId = ctx.userId;

  const atual = await ctx.env.DB.prepare("SELECT * FROM finance_books WHERE id = ?1 AND user_id = ?2")
    .bind(id, userId)
    .first<BookRow>();
  if (!atual) throw new FinanceError("not_found");

  const sets = ["updated_at = datetime('now')"];
  const vals: unknown[] = [];
  let n = 1;
  if (body.name !== undefined) {
    const { claro, cifra, enc } = await fechar(ctx.env.DB, ctx.env, T_BOOK, userId, id, { name: body.name });
    sets.push(`name = ?${n}`);
    vals.push(claro.name ?? "");
    n++;
    sets.push(`name_enc = ?${n}`);
    vals.push(cifra.name ?? null);
    n++;
    sets.push(`enc = ?${n}`);
    vals.push(enc);
    n++;
  }
  if (body.currency !== undefined) {
    sets.push(`currency = ?${n}`);
    vals.push(body.currency);
    n++;
  }
  if (sets.length === 1) throw new FinanceError("nothing_to_update");

  await commitFinanceWrite(ctx, "book", id, [
    ctx.env.DB.prepare(`UPDATE finance_books SET ${sets.join(", ")} WHERE id = ?${n} AND user_id = ?${n + 1}`).bind(
      ...vals,
      id,
      userId,
    ),
  ]);
  const row = (await ctx.env.DB.prepare("SELECT * FROM finance_books WHERE id = ?1").bind(id).first<BookRow>())!;
  return bookParaCliente(ctx.env.DB, ctx.env, row);
}

export async function deleteBook(ctx: FinanceContext, id: string): Promise<void> {
  await requireFinance(ctx);
  const userId = ctx.userId;

  const dono = await ctx.env.DB.prepare("SELECT 1 FROM finance_books WHERE id = ?1 AND user_id = ?2")
    .bind(id, userId)
    .first();
  if (!dono) throw new FinanceError("not_found");

  const total = await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM finance_books WHERE user_id = ?1")
    .bind(userId)
    .first<{ n: number }>();
  if ((total?.n ?? 0) <= 1) throw new FinanceError("last_book");

  await commitFinanceWrite(
    ctx,
    "book",
    id,
    [
      ctx.env.DB.prepare(
        "DELETE FROM finance_subscriptions WHERE book_id = ?1 AND user_id = ?2 AND (SELECT COUNT(*) FROM finance_books WHERE user_id = ?2) > 1",
      ).bind(id, userId),
      ctx.env.DB.prepare(
        "DELETE FROM finance_books WHERE id = ?1 AND user_id = ?2 AND (SELECT COUNT(*) FROM finance_books WHERE user_id = ?2) > 1",
      ).bind(id, userId),
    ],
    "last_book",
  );
}
