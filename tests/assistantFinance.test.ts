import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { executeFinanceCapability } from "../worker/finance/assistant";
import { financeCapabilitySchemas } from "../worker/finance/assistantCatalog";
import { assistantEffectIdForToolCall, normalizeAssistantToolArguments } from "../worker/lib/assistant";
import { assistantPlanId } from "../worker/lib/assistantReceipt";
import type { FinanceContext } from "../worker/finance/access";
import { listBooks } from "../worker/finance/books";
import { createAccount } from "../worker/finance/accounts";
import { createTransaction } from "../worker/finance/transactions";
import { PLAN_KEY } from "../worker/lib/entitlements";

let h: Harness;
const KEK = randomBytes(32).toString("base64");
beforeAll(async () => {
  h = await makeHarness({ CONTENT_KEK: KEK });
});
afterAll(async () => {
  await h?.dispose();
});
const today = "2026-09-05";
function context(user: TestUser): FinanceContext {
  return {
    userId: user.id,
    env: { DB: h.db, APP_ENV: "test", CONTENT_KEK: KEK, ASSETS: { fetch: async () => new Response() } as Fetcher },
  };
}
async function fixture() {
  const user = await h.createUser();
  await h.db
    .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,?3,'test')")
    .bind(crypto.randomUUID(), user.id, PLAN_KEY)
    .run();
  const ctx = context(user);
  const [book] = await listBooks(ctx);
  const account = await createAccount(ctx, { book_id: book!.id, name: "Carteira", kind: "cash", opening_cents: 10000 });
  return { user, ctx, book: book!, account };
}
type Name = keyof typeof financeCapabilitySchemas;
function call(ctx: FinanceContext, name: Name, args: unknown, key = crypto.randomUUID()) {
  return executeFinanceCapability(name, args, ctx, key, today);
}

describe("Finance assistant over real D1 and encryption", () => {
  it("creates a single default book on concurrent queries", async () => {
    const user = await h.createUser();
    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,?3,'test')")
      .bind(crypto.randomUUID(), user.id, PLAN_KEY)
      .run();
    const replies = await Promise.all(Array.from({ length: 6 }, () => listBooks(context(user))));
    expect(new Set(replies.flat().map((book) => book.id)).size).toBe(1);
    expect(replies.every((books) => books.length === 1)).toBe(true);
  });

  it("simultaneous deletions preserve the last book and its subscriptions", async () => {
    const { ctx, book } = await fixture();
    const created = await call(ctx, "finance_create_book", { name: "Outro", currency: "BRL" });
    const secondId = (created.data as { id: string }).id;
    for (const id of [book.id, secondId])
      await call(ctx, "finance_create_subscription", {
        book_id: id,
        name: "Serviço",
        currency: "BRL",
        amount_cents: 100,
        period: "monthly",
      });
    const results = await Promise.all([book.id, secondId].map((id) => call(ctx, "finance_delete_book", { id })));
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results).toContainEqual({ ok: false, error: "last_book" });
    expect(
      await h.db.prepare("SELECT COUNT(*) AS n FROM finance_books WHERE user_id=?1").bind(ctx.userId).first(),
    ).toEqual({ n: 1 });
    expect(
      await h.db.prepare("SELECT COUNT(*) AS n FROM finance_subscriptions WHERE user_id=?1").bind(ctx.userId).first(),
    ).toEqual({ n: 1 });
    expect(
      await h.db
        .prepare("SELECT COUNT(*) AS n FROM assistant_mutations WHERE user_id=?1 AND tool_name='finance_delete_book'")
        .bind(ctx.userId)
        .first(),
    ).toEqual({ n: 1 });
  });

  it("runs the 12 writes and delivers receipts without reapplying changes or deletions", async () => {
    const { ctx, book } = await fixture();
    async function once(name: Name, args: unknown) {
      const key = crypto.randomUUID();
      const result = await call(ctx, name, args, key);
      expect(result.ok, name + JSON.stringify(result)).toBe(true);
      const id = (result.data as { id: string }).id;
      expect(await call(ctx, name, args, key), name).toEqual({ ok: true, data: { id, duplicate: true } });
      return id;
    }
    const bookId = await once("finance_create_book", { name: "Viagem", currency: "BRL" });
    const accountId = await once("finance_create_account", { book_id: bookId, name: "Dinheiro", kind: "cash" });
    const subscriptionId = await once("finance_create_subscription", {
      book_id: bookId,
      account_id: accountId,
      name: "Serviço",
      amount_cents: 1200,
      currency: "BRL",
      period: "monthly",
    });
    const transactionId = await once("finance_create_transaction", {
      book_id: bookId,
      account_id: accountId,
      subscription_id: subscriptionId,
      kind: "expense",
      amount_cents: 1200,
      occurred_on: today,
      party: "Serviço",
    });
    await once("finance_update_book", { id: bookId, name: "Férias" });
    await once("finance_update_account", { id: accountId, name: "Carteira da viagem" });
    await once("finance_update_transaction", { id: transactionId, amount_cents: 1500, note: "Alterado" });
    await once("finance_update_subscription", { id: subscriptionId, amount_cents: 1500, active: false });
    const rows = await h.db
      .prepare("SELECT party, party_enc, note, note_enc, enc FROM finance_transactions WHERE id=?1")
      .bind(transactionId)
      .first();
    expect(rows).toMatchObject({ party: "", note: "", enc: 1 });
    expect(rows?.party_enc).toBeTruthy();
    await once("finance_delete_transaction", { id: transactionId });
    await once("finance_delete_subscription", { id: subscriptionId });
    await once("finance_delete_account", { id: accountId });
    await once("finance_delete_book", { id: bookId });
    expect(await call(ctx, "finance_list_books", {})).toMatchObject({ ok: true, data: { books: [{ id: book.id }] } });
    expect(await call(ctx, "finance_list_subscriptions", {})).toEqual({ ok: true, data: { subscriptions: [] } });
    expect(
      await h.db.prepare("SELECT COUNT(*) AS n FROM assistant_mutations WHERE user_id=?1").bind(ctx.userId).first(),
    ).toEqual({ n: 12 });
  });

  it("applies an expense once under concurrency and rejects a key with different input", async () => {
    const { ctx, book, account } = await fixture();
    const args = {
      book_id: book.id,
      account_id: account.id,
      kind: "expense",
      amount_cents: 2590,
      occurred_on: today,
      party: "Almoço",
    };
    const key = crypto.randomUUID();
    const results = await Promise.all(
      Array.from({ length: 4 }, () => call(ctx, "finance_create_transaction", args, key)),
    );
    expect(results.every((result) => result.ok)).toBe(true);
    expect(new Set(results.map((result) => (result.data as { id: string }).id)).size).toBe(1);
    expect(
      await h.db
        .prepare("SELECT COUNT(*) AS n, SUM(amount_cents) AS cents FROM finance_transactions WHERE user_id=?1")
        .bind(ctx.userId)
        .first(),
    ).toEqual({ n: 1, cents: 2590 });
    expect(await call(ctx, "finance_create_transaction", { ...args, amount_cents: 3000 }, key)).toEqual({
      ok: false,
      error: "idempotency_conflict",
    });
    // Another send is another legitimate action, even if the values coincide.
    expect((await call(ctx, "finance_create_transaction", args)).ok).toBe(true);
  });

  it("a batch failure leaves no entry or receipt and allows retry", async () => {
    const { ctx, book, account } = await fixture();
    const brokenDb = new Proxy(ctx.env.DB, {
      get(target, prop) {
        if (prop === "batch")
          return (statements: D1PreparedStatement[]) =>
            target.batch([...statements, target.prepare("INSERT INTO deliberately_missing_table VALUES (1)")]);
        const field = Reflect.get(target, prop);
        return typeof field === "function" ? field.bind(target) : field;
      },
    });
    const args = { book_id: book.id, account_id: account.id, kind: "expense", amount_cents: 500, occurred_on: today };
    const key = crypto.randomUUID();
    await expect(
      call({ ...ctx, env: { ...ctx.env, DB: brokenDb } }, "finance_create_transaction", args, key),
    ).rejects.toThrow();
    expect(
      await h.db.prepare("SELECT COUNT(*) AS n FROM finance_transactions WHERE user_id=?1").bind(ctx.userId).first(),
    ).toEqual({ n: 0 });
    expect(
      await h.db.prepare("SELECT COUNT(*) AS n FROM assistant_mutations WHERE user_id=?1").bind(ctx.userId).first(),
    ).toEqual({ n: 0 });
    expect((await call(ctx, "finance_create_transaction", args, key)).ok).toBe(true);
  });

  it("reports complete totals with paginated statement and balance of the whole history", async () => {
    const { ctx, book, account } = await fixture();
    await createTransaction(ctx, {
      book_id: book.id,
      account_id: account.id,
      kind: "income",
      amount_cents: 5000,
      occurred_on: "2026-08-01",
    });
    const statements = Array.from({ length: 205 }, () =>
      h.db
        .prepare(
          "INSERT INTO finance_transactions (id,user_id,book_id,account_id,kind,amount_cents,occurred_on) VALUES (?1,?2,?3,?4,'expense',100,?5)",
        )
        .bind(crypto.randomUUID(), ctx.userId, book.id, account.id, today),
    );
    await h.db.batch(statements);
    const response = await call(ctx, "finance_get_overview", { book: book.id, month: "2026-09", limit: 100 });
    expect(response).toMatchObject({
      ok: true,
      data: {
        transaction_count: 205,
        next_offset: 100,
        summary: { gastou: 20500, entrou: 0, disponivel: -5500 },
        month: { total_cents: 20500, paid_cents: 20500, due_cents: 0 },
        scope: { currency: "BRL", balances: "all_history" },
      },
    });
    const data = response.data as { transactions: Array<{ id: string }> };
    expect(data.transactions).toHaveLength(100);
    const page2 = await call(ctx, "finance_get_overview", { book: book.id, month: "2026-09", limit: 100, offset: 100 });
    expect(new Set([...data.transactions, ...(page2.data as typeof data).transactions].map((tx) => tx.id)).size).toBe(
      200,
    );
    expect(await call(ctx, "finance_get_overview", { book: book.id, month: "2026-13" })).toMatchObject({
      ok: false,
      error: "invalid_tool_arguments",
    });
  });

  it("records an expense without an account like the screen does: creates the implicit account once and does not repeat the effect", async () => {
    const user = await h.createUser();
    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,?3,'test')")
      .bind(crypto.randomUUID(), user.id, PLAN_KEY)
      .run();
    const ctx = context(user);
    const [book] = await listBooks(ctx);
    const args = {
      book: book!.id,
      amount_cents: 4590,
      occurred_on: today,
      party: "Mercado sintético",
      category: "food",
    };
    const key = crypto.randomUUID();
    expect((await call(ctx, "finance_log_expense", args, key)).ok).toBe(true);
    expect(await call(ctx, "finance_log_expense", args, key), "repetição criou outro gasto").toMatchObject({
      ok: true,
      data: { duplicate: true },
    });
    expect((await call(ctx, "finance_log_expense", { ...args, amount_cents: 1000 })).ok).toBe(true);
    const accounts = await h.db
      .prepare("SELECT kind FROM finance_accounts WHERE user_id=?1")
      .bind(user.id)
      .all<{ kind: string }>();
    expect(accounts.results, "cada gasto criava uma conta").toEqual([{ kind: "cash" }]);
    expect(
      await h.db.prepare("SELECT COUNT(*) AS n FROM finance_transactions WHERE user_id=?1").bind(user.id).first(),
    ).toEqual({ n: 2 });
  });

  it("adds a card installment, marks a charge paid in the month and reports the statement without erasing other months", async () => {
    const { ctx, book } = await fixture();
    const card = await createAccount(ctx, { book_id: book.id, name: "Cartão sintético", kind: "card", due_day: 10 });
    const parcelado = await call(ctx, "finance_log_expense", {
      book: book.id,
      amount_cents: 30000,
      occurred_on: "2026-09-20",
      party: "TV sintética",
      card_id: card.id,
      installments: 10,
    });
    expect(parcelado).toMatchObject({
      ok: true,
      data: {
        installments: {
          period: "monthly",
          account_id: card.id,
          ends_on: "2027-06-20",
          amount_cents: 3000,
          total_cents: 30000,
        },
      },
    });

    const luz = await call(ctx, "finance_create_subscription", {
      book_id: book.id,
      name: "Luz sintética",
      currency: "BRL",
      amount_cents: 12000,
      period: "monthly",
      next_charge: "2026-08-15",
    });
    const id = (luz.data as { id: string }).id;
    expect(
      (await call(ctx, "finance_mark_charge_paid", { subscription_id: id, month: "2026-08", paid: true })).ok,
    ).toBe(true);
    const setembro = await call(ctx, "finance_mark_charge_paid", {
      subscription_id: id,
      month: "2026-09",
      paid: true,
      amount_cents: 18000,
    });
    expect(
      (setembro.data as { paid_charges: Array<{ charge_on: string; amount_cents: number }> }).paid_charges.map((p) => [
        p.charge_on,
        p.amount_cents,
      ]),
    ).toEqual([
      ["2026-08-15", 12000],
      ["2026-09-15", 18000],
    ]);

    expect(
      (await call(ctx, "finance_set_card_statement", { account_id: card.id, month: "2026-09", amount_cents: 123400 }))
        .ok,
    ).toBe(true);
    const paga = await call(ctx, "finance_set_card_statement", { account_id: card.id, month: "2026-09", paid: true });
    expect((paga.data as { statements: unknown[] }).statements).toEqual([
      { month: "2026-09", amount_cents: 123400, paid_on: today },
    ]);
    expect(await call(ctx, "finance_set_card_statement", { account_id: card.id, month: "2026-09" })).toMatchObject({
      ok: false,
      error: "nothing_to_update",
    });
  });

  it("denies data and receipts of another account or after losing the plan", async () => {
    const { ctx, book, account } = await fixture();
    const other = await fixture();
    expect(await call(other.ctx, "finance_get_overview", { book: book.id, month: "2026-09" })).toEqual({
      ok: false,
      error: "not_found",
    });
    expect(await call(other.ctx, "finance_delete_account", { id: account.id })).toEqual({
      ok: false,
      error: "not_found",
    });
    const key = crypto.randomUUID();
    const args = { name: "Reserva", currency: "BRL" };
    expect((await call(ctx, "finance_create_book", args, key)).ok).toBe(true);
    await h.db.prepare("DELETE FROM entitlements WHERE user_id=?1").bind(ctx.userId).run();
    expect(await call(ctx, "finance_create_book", args, key)).toEqual({ ok: false, error: "premium_required" });
    expect(await call(ctx, "finance_list_books", {})).toEqual({ ok: false, error: "premium_required" });
  });

  it("the chat resolves Finance, writes through the common operation and keeps the effect on retry", async () => {
    const { user, ctx, book, account } = await fixture();
    const message = "Registre um gasto de R$ 25,90 com Almoço hoje na Carteira do Financeiro padrão.";
    const seen: string[][] = [];
    let round = 0;
    const AI = {
      run: async (
        _model: string,
        input: { response_format?: unknown; tools?: Array<{ function: { name: string } }> },
      ) => {
        if (input.response_format)
          return {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    mode: "write",
                    concept: "finance",
                    explicit_write: true,
                    operation_hints: ["finance_create_transaction"],
                    scope: "focused",
                    enrichment_useful: false,
                    write_request_quote: message,
                    subject: "self",
                    task_kind: "mutate",
                    complexity: "local",
                    missing_fields: [],
                  }),
                },
              },
            ],
          };
        seen.push((input.tools ?? []).map((tool) => tool.function.name));
        const calls = [
          { name: "finance_list_books", arguments: "{}" },
          { name: "finance_get_overview", arguments: JSON.stringify({ book: book.id, month: "2026-09" }) },
          {
            name: "finance_create_transaction",
            arguments: JSON.stringify({
              book_id: book.id,
              account_id: account.id,
              kind: "expense",
              amount_cents: 2590,
              occurred_on: today,
              party: "Almoço",
            }),
          },
        ];
        const next = calls[round++];
        return {
          choices: [
            {
              message: next
                ? { content: null, tool_calls: [{ id: `c${round}`, function: next }] }
                : { content: "Registrei R$ 25,90 de Almoço na Carteira.", tool_calls: [] },
            },
          ],
        };
      },
    };
    const request = { message, request_id: crypto.randomUUID(), viewer_tz: "America/Sao_Paulo" };
    const first = await h.requestWithEnv(
      { AI, ASSISTANT_PREFLIGHT: "1" },
      user.token,
      "POST",
      "/api/assistant/chat",
      request,
    );
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ mutation_confirmed: true, receipt: { outcome: "complete" } });
    expect(seen[0]).toContain("finance_create_transaction");
    expect(seen[0]).not.toContain("create_task");
    round = 0;
    const retry = await h.requestWithEnv(
      { AI, ASSISTANT_PREFLIGHT: "1" },
      user.token,
      "POST",
      "/api/assistant/chat",
      request,
    );
    expect(retry.json).toMatchObject({ mutation_confirmed: true, receipt: { outcome: "already_applied" } });
    expect(
      await h.db.prepare("SELECT COUNT(*) AS n FROM finance_transactions WHERE user_id=?1").bind(ctx.userId).first(),
    ).toEqual({ n: 1 });
    const ui = await h.request(user.token, "GET", `/api/finance/overview?book=${book.id}&month=2026-09`);
    expect(ui.json.transactions).toEqual([expect.objectContaining({ amount_cents: 2590, party: "Almoço" })]);
  });

  it("normalizes text before identity and does not duplicate an equivalent expense", async () => {
    const { user, ctx, book, account } = await fixture();
    const plan = await assistantPlanId(user.id, crypto.randomUUID());
    const name = "finance_create_transaction";
    const message = "Registre um gasto de 25,90 com Almoço hoje.";
    const raw = ["almoço", "Almoço"].map((party) => ({
      book_id: book.id,
      account_id: account.id,
      kind: "expense",
      amount_cents: 2590,
      occurred_on: today,
      party,
    }));
    for (const input of raw) {
      const normalized = normalizeAssistantToolArguments(name, input, message);
      const effect = await assistantEffectIdForToolCall(plan, name, input, message);
      expect((await executeFinanceCapability(name, normalized, ctx, `${plan}:${effect}`, today)).ok).toBe(true);
    }
    expect(
      await h.db
        .prepare("SELECT COUNT(*) AS n, SUM(amount_cents) AS cents FROM finance_transactions WHERE user_id=?1")
        .bind(user.id)
        .first(),
    ).toEqual({ n: 1, cents: 2590 });
  });

  it("a query turn refuses a financial write tool", async () => {
    const { user, ctx } = await fixture();
    let round = 0;
    const AI = {
      run: async (_model: string, input: { response_format?: unknown }) => {
        if (input.response_format)
          return {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    mode: "read",
                    concept: "finance",
                    explicit_write: false,
                    operation_hints: [],
                    scope: "focused",
                    enrichment_useful: false,
                    subject: "self",
                    task_kind: "inspect",
                    complexity: "local",
                    missing_fields: [],
                  }),
                },
              },
            ],
          };
        return {
          choices: [
            {
              message:
                ++round === 1
                  ? {
                      content: null,
                      tool_calls: [
                        {
                          id: "bad",
                          function: {
                            name: "finance_create_book",
                            arguments: JSON.stringify({ name: "Reserva", currency: "BRL" }),
                          },
                        },
                      ],
                    }
                  : { content: "Não fiz alterações.", tool_calls: [] },
            },
          ],
        };
      },
    };
    const result = await h.requestWithEnv({ AI, ASSISTANT_PREFLIGHT: "1" }, user.token, "POST", "/api/assistant/chat", {
      message: "Quais livros financeiros eu tenho?",
      request_id: crypto.randomUUID(),
    });
    expect(result.status).toBe(200);
    expect(result.json.mutation_confirmed).toBe(false);
    expect(
      await h.db.prepare("SELECT COUNT(*) AS n FROM finance_books WHERE user_id=?1").bind(ctx.userId).first(),
    ).toEqual({ n: 1 });
  });
});
