import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { makeHarness, type Harness } from "./helpers/worker";
import { FinanceError, type FinanceContext } from "../worker/finance/access";
import { createAccount, updateAccount, deleteAccount } from "../worker/finance/accounts";
import { createTransaction, updateTransaction, deleteTransaction } from "../worker/finance/transactions";
import {
  createSubscription,
  updateSubscription,
  deleteSubscription,
  listSubscriptions,
} from "../worker/finance/subscriptions";
import { getOverview } from "../worker/finance/queries";
import { PLAN_KEY } from "../worker/lib/entitlements";
import type { CreateSubscription, CreateTransaction, UpdateTransaction } from "../shared/finance/contracts";

let h: Harness;
const KEK = randomBytes(32).toString("base64");
beforeAll(async () => {
  h = await makeHarness({ CONTENT_KEK: KEK });
});
afterAll(async () => {
  await h?.dispose();
});

// D1 real, isolado por cenário. As linhas estrangeiras no mesmo livro simulam vínculos
// legados inválidos: filtrar só book_id não substitui verificar também o dono.
async function fixture(encrypted = true) {
  const user = await h.createUser("Validação financeira");
  const other = await h.createUser("Outro dono");
  const ctx: FinanceContext = {
    userId: user.id,
    env: {
      DB: h.db,
      APP_ENV: "test",
      CONTENT_KEK: encrypted ? KEK : undefined,
      ASSETS: { fetch: async () => new Response("", { status: 404 }) } as Fetcher,
    },
  };
  const book = randomUUID(),
    otherBook = randomUUID(),
    foreignBook = randomUUID();
  const checking = randomUUID(),
    second = randomUUID(),
    away = randomUUID(),
    foreign = randomUUID();
  const savings = randomUUID(),
    cash = randomUUID(),
    card = randomUUID(),
    missing = randomUUID();
  await h.db.batch([
    h.db
      .prepare("INSERT INTO entitlements (id, user_id, key, source) VALUES (?1, ?2, ?3, 'test')")
      .bind(randomUUID(), user.id, PLAN_KEY),
    ...[
      [book, user.id],
      [otherBook, user.id],
      [foreignBook, other.id],
    ].map(([id, owner]) =>
      h.db
        .prepare("INSERT INTO finance_books (id, user_id, currency, is_default) VALUES (?1, ?2, 'BRL', ?3)")
        .bind(id, owner, id === book ? 1 : 0),
    ),
    ...[
      [checking, user.id, book, "checking"],
      [second, user.id, book, "checking"],
      [away, user.id, otherBook, "checking"],
      [foreign, other.id, book, "checking"],
      [savings, user.id, book, "savings"],
      [cash, user.id, book, "cash"],
      [card, user.id, book, "card"],
    ].map(([id, owner, bookId, kind]) =>
      h.db
        .prepare("INSERT INTO finance_accounts (id, user_id, book_id, kind) VALUES (?1, ?2, ?3, ?4)")
        .bind(id, owner, bookId, kind),
    ),
  ]);
  const tx: CreateTransaction = {
    book_id: book,
    account_id: checking,
    kind: "expense",
    amount_cents: 500,
    occurred_on: "2026-09-05",
    party: "Fornecedor",
    note: "Observação",
    category: "food",
  };
  const sub: CreateSubscription = {
    book_id: book,
    account_id: checking,
    name: "Serviço",
    amount_cents: 500,
    currency: "BRL",
    period: "monthly",
    card_label: "Apelido",
    note: "Observação",
  };
  return {
    ctx,
    user,
    other,
    book,
    otherBook,
    foreignBook,
    checking,
    second,
    away,
    foreign,
    savings,
    cash,
    card,
    missing,
    tx,
    sub,
  };
}

async function stored(table: "finance_accounts" | "finance_transactions" | "finance_subscriptions", id: string) {
  return h.db.prepare(`SELECT * FROM ${table} WHERE id = ?1`).bind(id).first();
}

async function rejected(operation: Promise<unknown>, code: FinanceError["code"]) {
  await expect(operation).rejects.toMatchObject({ name: "FinanceError", code });
}

describe("pay_from_id exige conta que não seja cartão do mesmo dono e livro", () => {
  it.each(["missing", "foreign", "away", "card"] as const)("rejeita %s na criação sem gravar conta", async (key) => {
    const f = await fixture();
    const before = await h.db
      .prepare("SELECT COUNT(*) AS n FROM finance_accounts WHERE user_id = ?1")
      .bind(f.user.id)
      .first();
    await rejected(
      createAccount(f.ctx, { book_id: f.book, kind: "card", name: "Novo", pay_from_id: f[key] }),
      "account_not_found",
    );
    expect(
      await h.db.prepare("SELECT COUNT(*) AS n FROM finance_accounts WHERE user_id = ?1").bind(f.user.id).first(),
    ).toEqual(before);
  });

  it.each(["missing", "foreign", "away", "card"] as const)("rejeita %s no PATCH sem alteração parcial", async (key) => {
    const f = await fixture();
    const before = await stored("finance_accounts", f.card);
    await rejected(updateAccount(f.ctx, f.card, { name: "Não gravar", pay_from_id: f[key] }), "account_not_found");
    expect(await stored("finance_accounts", f.card)).toEqual(before);
  });

  it("retém vínculo omitido, limpa null e revalida vínculo legado no estado final", async () => {
    const f = await fixture();
    const card = await createAccount(f.ctx, { book_id: f.book, kind: "card", name: "Cartão", pay_from_id: f.checking });
    expect(await updateAccount(f.ctx, card.id, { name: "Renomeado" })).toMatchObject({ pay_from_id: f.checking });
    await h.db.prepare("UPDATE finance_accounts SET pay_from_id = ?1 WHERE id = ?2").bind(f.foreign, card.id).run();
    await rejected(updateAccount(f.ctx, card.id, { name: "Não gravar" }), "account_not_found");
    expect(await updateAccount(f.ctx, card.id, { pay_from_id: null })).toMatchObject({
      pay_from_id: null,
      name: "Renomeado",
    });
  });

  it.each(["savings", "cash"] as const)("aceita pagamento por %s na criação e no PATCH", async (kind) => {
    const f = await fixture();
    expect(
      await createAccount(f.ctx, { book_id: f.book, kind: "card", name: "Novo", pay_from_id: f[kind] }),
    ).toMatchObject({ pay_from_id: f[kind] });
    expect(await updateAccount(f.ctx, f.card, { pay_from_id: f[kind] })).toMatchObject({ pay_from_id: f[kind] });
  });

  it("reclassifica conta usada para pagamento entre tipos não cartão e só bloqueia virar cartão", async () => {
    const f = await fixture();
    await updateAccount(f.ctx, f.card, { pay_from_id: f.checking });
    expect(await updateAccount(f.ctx, f.checking, { kind: "savings" })).toMatchObject({ kind: "savings" });
    expect(await updateAccount(f.ctx, f.checking, { kind: "cash" })).toMatchObject({ kind: "cash" });
    expect(await updateAccount(f.ctx, f.card, { name: "Renomeado" })).toMatchObject({ pay_from_id: f.checking });
    await rejected(updateAccount(f.ctx, f.checking, { kind: "card" }), "account_not_found");
    expect(await stored("finance_accounts", f.checking)).toMatchObject({ kind: "cash" });
    await updateAccount(f.ctx, f.card, { pay_from_id: null });
    expect(await updateAccount(f.ctx, f.checking, { kind: "card" })).toMatchObject({ kind: "card" });
  });
});

it.each([true, false, undefined])("criação respeita archived=%s", async (archived) => {
  const f = await fixture();
  const account = await createAccount(f.ctx, { book_id: f.book, kind: "cash", name: "Reserva", archived });
  expect(account.archived).toBe(archived === true);
  expect(await stored("finance_accounts", account.id)).toMatchObject({ archived: archived === true ? 1 : 0 });
});

describe("movimentações validam referências e transferência no estado efetivo", () => {
  it.each(["missing", "foreign", "away"] as const)("rejeita origem e destino %s na criação e edição", async (key) => {
    const f = await fixture();
    await rejected(createTransaction(f.ctx, { ...f.tx, account_id: f[key] }), "account_not_found");
    await rejected(
      createTransaction(f.ctx, { ...f.tx, kind: "transfer", dest_account_id: f[key] }),
      "account_not_found",
    );
    const tx = await createTransaction(f.ctx, { ...f.tx, kind: "transfer", dest_account_id: f.second });
    const before = await stored("finance_transactions", tx.id);
    await rejected(updateTransaction(f.ctx, tx.id, { account_id: f[key], note: "Não gravar" }), "account_not_found");
    await rejected(
      updateTransaction(f.ctx, tx.id, { dest_account_id: f[key], note: "Não gravar" }),
      "account_not_found",
    );
    expect(await stored("finance_transactions", tx.id)).toEqual(before);
  });

  it.each(["missing destination", "clear destination", "same destination", "same source"])(
    "rejeita PATCH: %s",
    async (scenario) => {
      const f = await fixture();
      const tx = await createTransaction(
        f.ctx,
        scenario === "missing destination" ? f.tx : { ...f.tx, kind: "transfer", dest_account_id: f.second },
      );
      const patch: UpdateTransaction =
        scenario === "missing destination"
          ? { kind: "transfer" }
          : scenario === "clear destination"
            ? { dest_account_id: null }
            : scenario === "same destination"
              ? { dest_account_id: f.checking }
              : { account_id: f.second };
      const before = await stored("finance_transactions", tx.id);
      await rejected(updateTransaction(f.ctx, tx.id, { ...patch, note: "Não gravar" }), "invalid_transfer");
      expect(await stored("finance_transactions", tx.id)).toEqual(before);
    },
  );

  it("converte gasto em transferência sem categoria, permite trocar ambas as pontas e limpa destino ao sair", async () => {
    const f = await fixture();
    const tx = await createTransaction(f.ctx, f.tx);
    expect(await updateTransaction(f.ctx, tx.id, { kind: "transfer", dest_account_id: f.second })).toMatchObject({
      kind: "transfer",
      account_id: f.checking,
      dest_account_id: f.second,
      category: null,
    });
    expect(
      await updateTransaction(f.ctx, tx.id, { account_id: f.second, dest_account_id: f.checking, category: "food" }),
    ).toMatchObject({
      account_id: f.second,
      dest_account_id: f.checking,
      category: null,
    });
    expect(await updateTransaction(f.ctx, tx.id, { kind: "expense", category: "home" })).toMatchObject({
      kind: "expense",
      dest_account_id: null,
      category: "home",
    });
    expect(await stored("finance_transactions", tx.id)).toMatchObject({ dest_account_id: null, category: "home" });
  });

  it("revalida origem e destino omitidos de registros legados sem gravar PATCH parcial", async () => {
    const f = await fixture();
    const tx = await createTransaction(f.ctx, { ...f.tx, kind: "transfer", dest_account_id: f.second });
    for (const column of ["account_id", "dest_account_id"] as const) {
      await h.db.prepare(`UPDATE finance_transactions SET ${column} = ?1 WHERE id = ?2`).bind(f.foreign, tx.id).run();
      const before = await stored("finance_transactions", tx.id);
      await rejected(updateTransaction(f.ctx, tx.id, { amount_cents: 600 }), "account_not_found");
      expect(await stored("finance_transactions", tx.id)).toEqual(before);
      await updateTransaction(f.ctx, tx.id, { [column]: column === "account_id" ? f.checking : f.second });
    }
  });

  it.each(["missing", "foreign", "away", "unassigned"] as const)(
    "rejeita assinatura %s na criação e no PATCH",
    async (key) => {
      const f = await fixture();
      const subId = randomUUID();
      if (key !== "missing")
        await h.db
          .prepare(
            "INSERT INTO finance_subscriptions (id, user_id, book_id, name, amount_cents, currency, period) VALUES (?1, ?2, ?3, 'Legada', 1, 'BRL', 'monthly')",
          )
          .bind(
            subId,
            key === "foreign" ? f.other.id : f.user.id,
            key === "unassigned" ? null : key === "away" ? f.otherBook : f.book,
          )
          .run();
      await rejected(createTransaction(f.ctx, { ...f.tx, subscription_id: subId }), "not_found");
      const tx = await createTransaction(f.ctx, f.tx);
      const before = await stored("finance_transactions", tx.id);
      await rejected(updateTransaction(f.ctx, tx.id, { subscription_id: subId, note: "Não gravar" }), "not_found");
      expect(await stored("finance_transactions", tx.id)).toEqual(before);
    },
  );

  it("aplica subscription_id sozinho, retém omissão, revalida legado e desliga com null", async () => {
    const f = await fixture();
    const sub = await createSubscription(f.ctx, f.sub);
    const tx = await createTransaction(f.ctx, { ...f.tx, subscription_id: sub.id });
    expect(await updateTransaction(f.ctx, tx.id, { subscription_id: null })).toMatchObject({ subscription_id: null });
    expect(await stored("finance_transactions", tx.id)).toMatchObject({ subscription_id: null });
    expect(await updateTransaction(f.ctx, tx.id, { subscription_id: sub.id })).toMatchObject({
      subscription_id: sub.id,
    });
    expect(await updateTransaction(f.ctx, tx.id, { amount_cents: 600 })).toMatchObject({ subscription_id: sub.id });
    await h.db.prepare("UPDATE finance_subscriptions SET book_id = ?1 WHERE id = ?2").bind(f.otherBook, sub.id).run();
    await rejected(updateTransaction(f.ctx, tx.id, { amount_cents: 700 }), "not_found");
    expect(await updateTransaction(f.ctx, tx.id, { subscription_id: null })).toMatchObject({
      subscription_id: null,
      amount_cents: 600,
    });
  });

  it("aceita vínculo de cobrança apenas em saída e não grava combinações inválidas", async () => {
    const f = await fixture();
    const sub = await createSubscription(f.ctx, f.sub);
    for (const kind of ["income", "transfer"] as const) {
      const before = await h.db
        .prepare("SELECT COUNT(*) AS n FROM finance_transactions WHERE user_id = ?1")
        .bind(f.user.id)
        .first();
      await rejected(
        createTransaction(f.ctx, {
          ...f.tx,
          kind,
          dest_account_id: kind === "transfer" ? f.second : null,
          subscription_id: sub.id,
        }),
        "invalid_charge_payment",
      );
      expect(
        await h.db.prepare("SELECT COUNT(*) AS n FROM finance_transactions WHERE user_id = ?1").bind(f.user.id).first(),
      ).toEqual(before);
    }
    const tx = await createTransaction(f.ctx, { ...f.tx, subscription_id: sub.id });
    const before = await stored("finance_transactions", tx.id);
    await rejected(updateTransaction(f.ctx, tx.id, { kind: "income", note: "Não gravar" }), "invalid_charge_payment");
    expect(await stored("finance_transactions", tx.id)).toEqual(before);
  });
});

describe("assinaturas validam conta e mudança de livro", () => {
  it.each(["missing", "foreign", "away"] as const)("rejeita account_id %s na criação e edição", async (key) => {
    const f = await fixture();
    await rejected(createSubscription(f.ctx, { ...f.sub, account_id: f[key] }), "account_not_found");
    const sub = await createSubscription(f.ctx, f.sub);
    const before = await stored("finance_subscriptions", sub.id);
    await rejected(updateSubscription(f.ctx, sub.id, { account_id: f[key], note: "Não gravar" }), "account_not_found");
    expect(await stored("finance_subscriptions", sub.id)).toEqual(before);
  });

  it.each(["missing", "foreignBook"] as const)("rejeita livro %s sem alteração parcial", async (key) => {
    const f = await fixture();
    const sub = await createSubscription(f.ctx, f.sub);
    const before = await stored("finance_subscriptions", sub.id);
    await rejected(
      updateSubscription(f.ctx, sub.id, { book_id: f[key], account_id: null, note: "Não gravar" }),
      "not_found",
    );
    expect(await stored("finance_subscriptions", sub.id)).toEqual(before);
  });

  it("mudar livro exige substituir ou desligar explicitamente a conta de origem", async () => {
    const f = await fixture();
    const sub = await createSubscription(f.ctx, f.sub);
    const before = await stored("finance_subscriptions", sub.id);
    await rejected(
      updateSubscription(f.ctx, sub.id, { book_id: f.otherBook, note: "Não gravar" }),
      "account_not_found",
    );
    await rejected(
      updateSubscription(f.ctx, sub.id, { book_id: f.otherBook, account_id: f.checking }),
      "account_not_found",
    );
    expect(await stored("finance_subscriptions", sub.id)).toEqual(before);
    expect(await updateSubscription(f.ctx, sub.id, { book_id: f.otherBook, account_id: f.away })).toMatchObject({
      book_id: f.otherBook,
      account_id: f.away,
      note: "Observação",
    });
    expect(await updateSubscription(f.ctx, sub.id, { book_id: f.book, account_id: null })).toMatchObject({
      book_id: f.book,
      account_id: null,
    });
    expect(await updateSubscription(f.ctx, sub.id, { book_id: f.otherBook })).toMatchObject({
      book_id: f.otherBook,
      account_id: null,
    });
    expect(await stored("finance_subscriptions", sub.id)).toMatchObject({ book_id: f.otherBook, account_id: null });
  });

  it.each(["move", "default"])("histórico antigo impede %s e preserva assinatura e lançamento", async (action) => {
    const f = await fixture();
    const sub = await createSubscription(f.ctx, { ...f.sub, book_id: f.otherBook, account_id: f.away });
    const tx = await createTransaction(f.ctx, {
      ...f.tx,
      book_id: f.otherBook,
      account_id: f.away,
      occurred_on: "2001-01-01",
      subscription_id: sub.id,
    });
    const before = await stored("finance_subscriptions", sub.id);
    const beforeTx = await stored("finance_transactions", tx.id);
    await rejected(
      updateSubscription(f.ctx, sub.id, {
        book_id: action === "move" ? f.book : null,
        account_id: null,
        note: "Não gravar",
      }),
      "subscription_book_conflict",
    );
    expect(await stored("finance_subscriptions", sub.id)).toEqual(before);
    expect(await stored("finance_transactions", tx.id)).toEqual(beforeTx);
    expect(await updateSubscription(f.ctx, sub.id, { book_id: f.otherBook, account_id: null })).toMatchObject({
      account_id: null,
    });
    await updateTransaction(f.ctx, tx.id, { subscription_id: null });
    expect(await updateSubscription(f.ctx, sub.id, { book_id: action === "move" ? f.book : null })).toMatchObject({
      book_id: f.book,
    });
  });

  it("null explícito em book_id resolve o padrão imediatamente e valida a conta retida", async () => {
    const f = await fixture();
    const sub = await createSubscription(f.ctx, { ...f.sub, book_id: f.otherBook, account_id: f.away });
    await rejected(updateSubscription(f.ctx, sub.id, { book_id: null }), "account_not_found");
    expect(await updateSubscription(f.ctx, sub.id, { book_id: null, account_id: null })).toMatchObject({
      book_id: f.book,
      account_id: null,
    });
    expect(await stored("finance_subscriptions", sub.id)).toMatchObject({ book_id: f.book, account_id: null });
    expect((await getOverview(f.ctx, {})).subscriptions.find((s) => s.id === sub.id)).toMatchObject({
      book_id: f.book,
    });
    expect(await createSubscription(f.ctx, { ...f.sub, book_id: null })).toMatchObject({ book_id: f.book });
  });

  it("null explícito retém conta e histórico quando já pertencem ao livro padrão", async () => {
    const f = await fixture();
    const sub = await createSubscription(f.ctx, f.sub);
    const tx = await createTransaction(f.ctx, { ...f.tx, subscription_id: sub.id });
    expect(await updateSubscription(f.ctx, sub.id, { book_id: null })).toMatchObject({
      book_id: f.book,
      account_id: f.checking,
    });
    expect(await stored("finance_transactions", tx.id)).toMatchObject({ book_id: f.book, subscription_id: sub.id });
  });

  it("book_id omitido preserva NULL legado; conta exige livro efetivo", async () => {
    const f = await fixture();
    const sub = await createSubscription(f.ctx, f.sub);
    await h.db
      .prepare("UPDATE finance_subscriptions SET book_id = NULL, account_id = NULL WHERE id = ?1")
      .bind(sub.id)
      .run();
    expect(await updateSubscription(f.ctx, sub.id, { name: "Legada" })).toMatchObject({
      book_id: null,
      account_id: null,
    });
    await rejected(updateSubscription(f.ctx, sub.id, { account_id: f.checking }), "account_not_found");
    expect(await updateSubscription(f.ctx, sub.id, { book_id: null, account_id: f.checking })).toMatchObject({
      book_id: f.book,
      account_id: f.checking,
    });
  });

  it("revalida conta omitida de legado e permite repará-la explicitamente", async () => {
    const f = await fixture();
    const sub = await createSubscription(f.ctx, f.sub);
    await h.db.prepare("UPDATE finance_subscriptions SET account_id = ?1 WHERE id = ?2").bind(f.foreign, sub.id).run();
    await rejected(updateSubscription(f.ctx, sub.id, { amount_cents: 700 }), "account_not_found");
    expect(await updateSubscription(f.ctx, sub.id, { account_id: null })).toMatchObject({
      amount_cents: 500,
      account_id: null,
    });
  });
});

describe.each([true, false])("null limpa textos; omissão retém (cifra=%s)", (encrypted) => {
  it("institution", async () => {
    const f = await fixture(encrypted);
    const account = await createAccount(f.ctx, {
      book_id: f.book,
      kind: "checking",
      name: "Conta",
      institution: "Banco",
    });
    expect(await updateAccount(f.ctx, account.id, { name: "Renomeada" })).toMatchObject({ institution: "Banco" });
    expect(await updateAccount(f.ctx, account.id, { institution: null })).toMatchObject({
      name: "Renomeada",
      institution: null,
    });
    expect((await getOverview(f.ctx, { book: f.book })).accounts.find((a) => a.id === account.id)).toMatchObject({
      institution: null,
    });
    expect(await stored("finance_accounts", account.id)).toMatchObject({ institution: "", enc: encrypted ? 1 : 0 });
  });

  it("party e note independentemente", async () => {
    const f = await fixture(encrypted);
    const tx = await createTransaction(f.ctx, f.tx);
    expect(await updateTransaction(f.ctx, tx.id, { note: null })).toMatchObject({ note: null, party: "Fornecedor" });
    expect(await updateTransaction(f.ctx, tx.id, { party: null, note: "Nova" })).toMatchObject({
      party: null,
      note: "Nova",
    });
    expect(await updateTransaction(f.ctx, tx.id, { amount_cents: 600 })).toMatchObject({ party: null, note: "Nova" });
    expect((await getOverview(f.ctx, { book: f.book })).transactions.find((t) => t.id === tx.id)).toMatchObject({
      party: null,
      note: "Nova",
    });
    expect(await stored("finance_transactions", tx.id)).toMatchObject({
      party: "",
      note: encrypted ? "" : "Nova",
      enc: encrypted ? 1 : 0,
    });
  });

  it("card_label e note independentemente", async () => {
    const f = await fixture(encrypted);
    const sub = await createSubscription(f.ctx, f.sub);
    expect(await updateSubscription(f.ctx, sub.id, { note: null })).toMatchObject({
      note: null,
      card_label: "Apelido",
      name: "Serviço",
    });
    expect(await updateSubscription(f.ctx, sub.id, { card_label: null, note: "Nova" })).toMatchObject({
      card_label: null,
      note: "Nova",
      name: "Serviço",
    });
    expect(await updateSubscription(f.ctx, sub.id, { amount_cents: 600 })).toMatchObject({
      card_label: null,
      note: "Nova",
    });
    expect((await listSubscriptions(f.ctx)).find((s) => s.id === sub.id)).toMatchObject({
      card_label: null,
      note: "Nova",
    });
    expect(await stored("finance_subscriptions", sub.id)).toMatchObject({
      card_label: "",
      note: encrypted ? "" : "Nova",
      enc: encrypted ? 1 : 0,
    });
  });
});

it("PATCH vazio continua nothing_to_update nas três operações", async () => {
  const f = await fixture();
  const tx = await createTransaction(f.ctx, f.tx);
  const sub = await createSubscription(f.ctx, f.sub);
  await rejected(updateAccount(f.ctx, f.card, {}), "nothing_to_update");
  await rejected(updateTransaction(f.ctx, tx.id, {}), "nothing_to_update");
  await rejected(updateSubscription(f.ctx, sub.id, {}), "nothing_to_update");
});

it.each([
  "createAccount",
  "updateAccount",
  "deleteAccount",
  "createTransaction",
  "updateTransaction",
  "deleteTransaction",
  "createSubscription",
  "updateSubscription",
  "deleteSubscription",
])("recibo e efeitos de %s têm o mesmo commit/rollback", async (operation) => {
  const f = await fixture();
  await updateAccount(f.ctx, f.card, { pay_from_id: f.checking });
  const sub = await createSubscription(f.ctx, f.sub);
  const tx = await createTransaction(f.ctx, {
    ...f.tx,
    kind: "transfer",
    dest_account_id: f.card,
    subscription_id: null,
  });
  const operations: Record<string, (ctx: FinanceContext) => Promise<string>> = {
    createAccount: async (ctx) =>
      (await createAccount(ctx, { book_id: f.book, kind: "card", name: "Novo", pay_from_id: f.checking })).id,
    updateAccount: async (ctx) => (await updateAccount(ctx, f.checking, { name: "Renomeada" })).id,
    deleteAccount: async (ctx) => {
      await deleteAccount(ctx, f.checking);
      return f.checking;
    },
    createTransaction: async (ctx) => (await createTransaction(ctx, f.tx)).id,
    updateTransaction: async (ctx) => (await updateTransaction(ctx, tx.id, { amount_cents: 800 })).id,
    deleteTransaction: async (ctx) => {
      await deleteTransaction(ctx, tx.id);
      return tx.id;
    },
    createSubscription: async (ctx) => (await createSubscription(ctx, f.sub)).id,
    updateSubscription: async (ctx) => (await updateSubscription(ctx, sub.id, { amount_cents: 800 })).id,
    deleteSubscription: async (ctx) => {
      await deleteSubscription(ctx, sub.id);
      return sub.id;
    },
  };
  const snapshot = async () =>
    Promise.all(
      ["finance_accounts", "finance_transactions", "finance_subscriptions"].map(
        async (table) =>
          (await h.db.prepare(`SELECT * FROM ${table} WHERE user_id = ?1 ORDER BY id`).bind(f.user.id).all()).results,
      ),
    );
  const before = await snapshot();
  const mutation = { key: randomUUID(), tool: operation, inputHash: "synthetic-hash" };
  await h.db
    .prepare(
      "INSERT INTO assistant_mutations (user_id, idempotency_key, tool_name, resource_id, input_hash) VALUES (?1, ?2, ?3, 'previous-resource', ?4)",
    )
    .bind(f.user.id, mutation.key, mutation.tool, mutation.inputHash)
    .run();

  // Exercita o núcleo diretamente: uma corrida pode perder no INSERT único do recibo.
  // Mesmo as limpezas e cascatas anteriores a ele precisam ser revertidas pelo D1.
  await expect(operations[operation]!({ ...f.ctx, mutation })).rejects.toThrow("UNIQUE constraint failed");
  expect(await snapshot()).toEqual(before);
  const fresh = { ...mutation, key: randomUUID() };
  const id = await operations[operation]!({ ...f.ctx, mutation: fresh });
  expect(
    await h.db
      .prepare(
        "SELECT resource_id, input_hash FROM assistant_mutations WHERE user_id = ?1 AND idempotency_key = ?2 AND tool_name = ?3",
      )
      .bind(f.user.id, fresh.key, fresh.tool)
      .first(),
  ).toEqual({ resource_id: id, input_hash: "synthetic-hash" });
  expect(await snapshot()).not.toEqual(before);
  if (operation === "deleteAccount") {
    expect(await stored("finance_accounts", f.checking)).toBeNull();
    expect(await stored("finance_accounts", f.card)).toMatchObject({ pay_from_id: null });
    expect(await stored("finance_subscriptions", sub.id)).toMatchObject({ account_id: null });
    expect(await stored("finance_transactions", tx.id)).toBeNull();
  } else if (operation === "deleteSubscription") {
    expect(await stored("finance_transactions", tx.id)).toMatchObject({ subscription_id: null });
  }
});

it("deleteAccount não limpa vínculos nem grava recibo se o alvo desaparece antes do batch", async () => {
  const f = await fixture();
  await updateAccount(f.ctx, f.card, { pay_from_id: f.checking });
  const sub = await createSubscription(f.ctx, f.sub);
  const mutation = { key: randomUUID(), tool: "deleteAccount", inputHash: "synthetic-hash" };
  // Intercala uma exclusão real entre a leitura de autorização e o batch real do D1.
  const db = {
    prepare: h.db.prepare.bind(h.db),
    batch: async (statements: D1PreparedStatement[]) => {
      await h.db
        .prepare("DELETE FROM finance_accounts WHERE id = ?1 AND user_id = ?2")
        .bind(f.checking, f.user.id)
        .run();
      return h.db.batch(statements);
    },
  } as D1Database;
  await rejected(deleteAccount({ ...f.ctx, env: { ...f.ctx.env, DB: db }, mutation }, f.checking), "not_found");
  expect(await stored("finance_accounts", f.card)).toMatchObject({ pay_from_id: f.checking });
  expect(await stored("finance_subscriptions", sub.id)).toMatchObject({ account_id: f.checking });
  expect(
    await h.db
      .prepare("SELECT 1 FROM assistant_mutations WHERE user_id = ?1 AND idempotency_key = ?2")
      .bind(f.user.id, mutation.key)
      .first(),
  ).toBeNull();
});
