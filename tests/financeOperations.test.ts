import { livroPadrao } from "../worker/finance/books";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import type { FinanceContext } from "../worker/finance/access";
import { listBooks, createBook, updateBook, deleteBook } from "../worker/finance/books";
import { createAccount, updateAccount, deleteAccount } from "../worker/finance/accounts";
import { createTransaction, updateTransaction, deleteTransaction } from "../worker/finance/transactions";
import {
  listSubscriptions,
  createSubscription,
  updateSubscription,
  deleteSubscription,
} from "../worker/finance/subscriptions";
import { getOverview } from "../worker/finance/queries";
import { PLAN_KEY } from "../worker/lib/entitlements";
import { __resetCryptoCachesForTests } from "../worker/lib/contentCrypto";

let h: Harness;
const KEK = randomBytes(32).toString("base64");
beforeAll(async () => {
  h = await makeHarness({ CONTENT_KEK: KEK });
});
afterAll(async () => {
  await h?.dispose();
});

function context(user: TestUser): FinanceContext {
  return {
    userId: user.id,
    env: {
      DB: h.db,
      APP_ENV: "test",
      CONTENT_KEK: KEK,
      ASSETS: { fetch: async () => new Response("", { status: 404 }) } as Fetcher,
    },
  };
}

async function subscriber() {
  const user = await h.createUser("Operações financeiras");
  await h.db
    .prepare("INSERT INTO entitlements (id, user_id, key, source) VALUES (?1, ?2, ?3, 'test')")
    .bind(randomUUID(), user.id, PLAN_KEY)
    .run();
  return user;
}

describe("Finance without HTTP context", () => {
  it("confirms a charge with no account or transaction", async () => {
    const user = await subscriber();
    const ctx = context(user);
    const sub = await createSubscription(ctx, {
      name: "Acompanhamento",
      amount_cents: 2_500,
      currency: "BRL",
      period: "monthly",
      next_charge: "2026-09-12",
    });
    const paid = await updateSubscription(ctx, sub.id, {
      paid_charges: [{ charge_on: "2026-09-12", paid_on: "2026-09-12", amount_cents: 2_500 }],
      next_charge: "2026-10-12",
    });
    expect(paid).toMatchObject({
      account_id: null,
      paid_charges: [{ charge_on: "2026-09-12", paid_on: "2026-09-12", amount_cents: 2_500 }],
    });
    const count = await h.db
      .prepare("SELECT count(*) AS n FROM finance_transactions WHERE user_id = ?1")
      .bind(user.id)
      .first<{ n: number }>();
    expect(count?.n).toBe(0);
  });

  it("operates on the same encrypted data and returns the same overview as the API", async () => {
    const user = await subscriber();
    const ctx = context(user);
    const book = await createBook(ctx, { name: "Viagem", currency: "BRL" });
    const account = await createAccount(ctx, {
      book_id: book.id,
      kind: "checking",
      name: "Reserva",
      opening_cents: 10000,
    });
    const transaction = await createTransaction(ctx, {
      book_id: book.id,
      account_id: account.id,
      kind: "expense",
      amount_cents: 3500,
      occurred_on: "2026-09-05",
      party: "Almoço",
      note: "Preservar observação",
    });
    const subscription = await createSubscription(ctx, {
      book_id: book.id,
      account_id: account.id,
      name: "Serviço",
      amount_cents: 1000,
      currency: "BRL",
      period: "monthly",
      card_label: "Cartão anotado",
      note: "Preservar assinatura",
    });

    await updateBook(ctx, book.id, { name: "Férias" });
    await updateAccount(ctx, account.id, { name: "Conta da viagem" });
    expect(await updateTransaction(ctx, transaction.id, { amount_cents: 4000 })).toMatchObject({
      amount_cents: 4000,
      party: "Almoço",
      note: "Preservar observação",
    });
    expect(await updateSubscription(ctx, subscription.id, { amount_cents: 1200 })).toMatchObject({
      name: "Serviço",
      card_label: "Cartão anotado",
      note: "Preservar assinatura",
    });

    const overview = await getOverview(ctx, { book: book.id, month: "2026-09" });
    const http = await h.request(user.token, "GET", `/api/finance/overview?book=${book.id}&month=2026-09`);
    expect(http.status).toBe(200);
    expect(http.json).toEqual(overview);
    expect(overview.accounts[0]?.balance_cents).toBe(6000);
    expect(overview.book.name).toBe("Férias");
    const stored = await h.db
      .prepare("SELECT party, party_enc, note, note_enc, enc FROM finance_transactions WHERE id = ?1")
      .bind(transaction.id)
      .first<{ party: string; party_enc: string; note: string; note_enc: string; enc: number }>();
    expect(stored).toMatchObject({ party: "", note: "", enc: 1 });
    expect(stored?.party_enc).toMatch(/^eutc/);
    expect(stored?.note_enc).toMatch(/^eutc/);

    // Simulates another instance/deploy: no DEK is loaded in memory yet.
    __resetCryptoCachesForTests();
    const unavailable = await h.requestWithEnv(
      { CONTENT_KEK: undefined },
      user.token,
      "GET",
      `/api/finance/overview?book=${book.id}`,
    );
    expect(unavailable.status).toBe(503);
    expect(unavailable.json).toEqual({ error: "encrypted_content_unavailable" });
    expect((await getOverview(ctx, { book: book.id })).transactions[0]?.note).toBe("Preservar observação");

    await deleteTransaction(ctx, transaction.id);
    await deleteSubscription(ctx, subscription.id);
    await deleteAccount(ctx, account.id);
    await createBook(ctx, { name: "Outro livro", currency: "BRL" });
    await deleteBook(ctx, book.id);
    expect((await listBooks(ctx)).map((b) => b.id)).not.toContain(book.id);
    expect(await listSubscriptions(ctx)).toEqual([]);
  });

  it("without a plan, the core applies the current month preview before creating or changing data", async () => {
    const user = await h.createUser("Sem direito financeiro");
    const ctx = context(user);
    const id = randomUUID();
    // Outside the preview: another book and an entry of another month stop before any write.
    await expect(createBook(ctx, { name: "Livro", currency: "BRL" })).rejects.toMatchObject({
      code: "preview_limit",
      details: { feature: "finance", limit: "finance_books" },
    });
    await expect(
      createTransaction(ctx, {
        book_id: id,
        account_id: id,
        kind: "expense",
        amount_cents: 1,
        occurred_on: "2020-09-05",
      }),
    ).rejects.toMatchObject({ code: "preview_limit", details: { feature: "finance", limit: "finance_month" } });
    await expect(getOverview(context(user), { month: "2020-09" })).rejects.toMatchObject({ code: "preview_limit" });
    // Inside it, reads answer with the session's account.
    expect(await listSubscriptions(context(user))).toEqual([]);
    expect(await listBooks(context(user))).toHaveLength(1);
    for (const table of ["finance_accounts", "finance_transactions", "finance_subscriptions"]) {
      const count = await h.db
        .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?1`)
        .bind(user.id)
        .first<{ n: number }>();
      expect(count?.n).toBe(0);
    }
  });

  it("calling the core directly does not allow querying or changing another user's resources", async () => {
    const owner = context(await subscriber());
    const other = context(await subscriber());
    const book = await createBook(owner, { name: "Privado", currency: "BRL" });
    const account = await createAccount(owner, { book_id: book.id, kind: "cash", name: "Carteira" });
    const tx = await createTransaction(owner, {
      book_id: book.id,
      account_id: account.id,
      kind: "income",
      amount_cents: 500,
      occurred_on: "2026-09-05",
    });
    const sub = await createSubscription(owner, {
      book_id: book.id,
      name: "Privada",
      currency: "BRL",
      amount_cents: 1,
      period: "monthly",
    });
    const operations = [
      () => getOverview(other, { book: book.id }),
      () => updateBook(other, book.id, { name: "Intrusão" }),
      () => deleteBook(other, book.id),
      () => createAccount(other, { book_id: book.id, kind: "cash", name: "Intrusão" }),
      () => updateAccount(other, account.id, { name: "Intrusão" }),
      () => deleteAccount(other, account.id),
      () => updateTransaction(other, tx.id, { amount_cents: 1 }),
      () => deleteTransaction(other, tx.id),
      () => updateSubscription(other, sub.id, { name: "Intrusão" }),
      () => deleteSubscription(other, sub.id),
    ];
    for (const operation of operations) await expect(operation()).rejects.toMatchObject({ code: "not_found" });
    const unchanged = await getOverview(owner, { book: book.id, month: "2026-09" });
    expect(unchanged.book.name).toBe("Privado");
    expect(unchanged.accounts[0]?.balance_cents).toBe(500);
    expect(unchanged.subscriptions[0]?.name).toBe("Privada");
    expect(await listSubscriptions(other)).toEqual([]);
  });

  it("keeps the legacy adoption, the read limit without a month and the balance of the whole history", async () => {
    const user = await subscriber();
    const ctx = context(user);
    const legacyId = randomUUID();
    await h.db
      .prepare(
        "INSERT INTO finance_subscriptions (id, user_id, name, amount_cents, currency, period) VALUES (?1, ?2, 'Legada', 100, 'BRL', 'monthly')",
      )
      .bind(legacyId, user.id)
      .run();
    // The read does not create the default book: it is born on the first write, and the adoption of the legacy
    // subscription (book_id NULL) happens on the next read.
    await livroPadrao(ctx);
    const first = await getOverview(ctx, {});
    expect(first.book.is_default).toBe(true);
    expect(first.subscriptions[0]).toMatchObject({ id: legacyId, book_id: first.book.id });
    expect(await listBooks(ctx)).toHaveLength(1);
    const account = await createAccount(ctx, { book_id: first.book.id, kind: "cash", name: "Histórico" });
    await h.db.batch(
      Array.from({ length: 202 }, (_, i) =>
        h.db
          .prepare(
            "INSERT INTO finance_transactions (id, user_id, book_id, account_id, kind, amount_cents, occurred_on) VALUES (?1, ?2, ?3, ?4, 'income', 100, ?5)",
          )
          .bind(randomUUID(), user.id, first.book.id, account.id, i === 0 ? "2026-08-31" : "2026-09-05"),
      ),
    );
    const recent = await getOverview(ctx, {});
    const month = await getOverview(ctx, { month: "2026-09" });
    expect(recent.month).toBeNull();
    expect(recent.transactions).toHaveLength(200);
    expect(month.transactions).toHaveLength(201);
    expect(month.accounts[0]?.balance_cents).toBe(20200);
  });

  it("preserves validation precedence and domain errors in the HTTP adapter", async () => {
    const free = await h.createUser("Validação antes do plano");
    const invalid = await h.request(free.token, "POST", "/api/finance/books", {});
    expect(invalid.status).toBe(400);
    expect(invalid.json.success).toBe(false);
    expect(invalid.json.error.issues.map((issue: { path: string[] }) => issue.path)).toEqual([["name"], ["currency"]]);

    const user = await subscriber();
    const [book] = await listBooks(context(user));
    const empty = await h.request(user.token, "PATCH", `/api/finance/books/${book!.id}`, {});
    expect(empty.status).toBe(400);
    expect(empty.json).toEqual({ error: "nothing_to_update" });
    const last = await h.request(user.token, "DELETE", `/api/finance/books/${book!.id}`);
    expect(last.status).toBe(422);
    expect(last.json).toEqual({ error: "last_book" });
  });
});
