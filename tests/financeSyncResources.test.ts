import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { PLAN_KEY } from "../worker/lib/entitlements";
import type { Book, Overview } from "../shared/finance/contracts";
import type {
  FinanceSyncOperation,
  FinanceSyncPage,
  FinanceSyncResource,
  FinanceSyncResult,
} from "../shared/finance/sync";

let h: Harness, user: TestUser, other: TestUser;
let defaultBook: string, otherBook: string, otherAccount: string;

beforeAll(async () => {
  h = await makeHarness({ CONTENT_KEK: randomBytes(32).toString("base64") });
  user = await h.createUser("Recursos sincronizados sintéticos");
  other = await h.createUser("Outro dono sintético");
  for (const owner of [user, other]) {
    await h.db
      .prepare("INSERT INTO entitlements(id,user_id,key,source) VALUES(?1,?2,?3,'test')")
      .bind(randomUUID(), owner.id, PLAN_KEY)
      .run();
  }
  const books = await h.request<{ books: Book[] }>(user.token, "GET", "/api/finance/books");
  expect(books.status).toBe(200);
  expect(books.json.books).toHaveLength(1);
  defaultBook = books.json.books[0]!.id;
  const otherBooks = await h.request<{ books: Book[] }>(other.token, "GET", "/api/finance/books");
  expect(otherBooks.status).toBe(200);
  otherBook = otherBooks.json.books[0]!.id;
  const bank = await h.request(other.token, "POST", "/api/finance/accounts", {
    book_id: otherBook,
    kind: "cash",
    name: "Caixa do outro dono",
    opening_cents: 77_700,
  });
  expect(bank.status).toBe(201);
  otherAccount = bank.json.account.id;
});
afterAll(async () => {
  await h?.dispose();
});

async function pull(token = user.token) {
  const result = await h.request<FinanceSyncPage>(token, "POST", "/api/finance/sync/pull", { limit: 100 });
  expect(result.status).toBe(200);
  expect(result.json.has_more).toBe(false);
  expect(result.json.after).toBe(result.json.until);
  return result.json;
}

async function apply(operation: FinanceSyncOperation) {
  const result = await h.request<FinanceSyncResult>(user.token, "POST", "/api/finance/sync/push", operation);
  expect(result.status).toBe(200);
  expect(result.json).toEqual({
    status: "applied",
    operation_id: operation.operation_id,
    resource: operation.type.split(".")[0],
    id: operation.id,
    version: expect.any(Number),
    duplicate: false,
  });
  if (result.json.status !== "applied") throw new Error("expected_applied");
  expect(Number.isSafeInteger(result.json.version)).toBe(true);
  expect(result.json.version).toBeGreaterThan(operation.base_version ?? 0);
  return result.json;
}

async function expectCash(book: string, account: string, balance: number, token = user.token) {
  const result = await h.request<Overview>(token, "GET", `/api/finance/overview?book=${book}`);
  expect(result.status).toBe(200);
  expect(result.json.accounts.find((row) => row.id === account)).toMatchObject({
    kind: "cash",
    balance_cents: balance,
    invoice_cents: null,
  });
}

// A journey in dependency order, with one harness and a budget per operation.
describe.sequential("sync HTTP · books, accounts, subscriptions and transactions", () => {
  const ids = { book: randomUUID(), account: randomUUID(), subscription: randomUUID(), transaction: randomUUID() };
  const versions: Record<FinanceSyncResource, number> = { book: 0, account: 0, subscription: 0, transaction: 0 };
  const expected: Record<FinanceSyncResource, Record<string, unknown>> = {
    book: {
      id: ids.book,
      name: "Livro sintético",
      currency: "BRL",
      is_default: false,
      position: 1,
      created_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/),
    },
    account: {
      id: ids.account,
      book_id: ids.book,
      kind: "cash",
      name: "Dinheiro sintético",
      institution: "Carteira sintética",
      last4: null,
      opening_cents: 100_000,
      limit_cents: null,
      closing_day: null,
      due_day: null,
      pay_from_id: null,
      color: "2",
      archived: false,
      statements: [],
      position: 1,
      created_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/),
    },
    subscription: {
      id: ids.subscription,
      name: "Serviço sintético",
      amount_cents: 3_500,
      currency: "BRL",
      period: "monthly",
      charge_kind: "bill",
      next_charge: "2026-09-10",
      card_label: "Apelido sintético",
      note: "Nota da assinatura",
      active: true,
      book_id: ids.book,
      account_id: ids.account,
      category: "subscriptions",
      paid_charges: [],
      ends_on: null,
      total_cents: null,
      created_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/),
    },
    transaction: {
      id: ids.transaction,
      book_id: ids.book,
      kind: "expense",
      amount_cents: 3_500,
      occurred_on: "2026-09-05",
      account_id: ids.account,
      dest_account_id: null,
      category: "subscriptions",
      party: "Fornecedor sintético",
      note: "Nota da movimentação",
      repeat_period: "monthly",
      repeat_next: "2026-10-05",
      subscription_id: ids.subscription,
      created_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/),
    },
  };
  const creations: FinanceSyncOperation[] = [
    {
      type: "book.create",
      operation_id: randomUUID(),
      id: ids.book,
      base_version: null,
      data: { name: "Livro sintético", currency: "BRL" },
    },
    {
      type: "account.create",
      operation_id: randomUUID(),
      id: ids.account,
      base_version: null,
      data: {
        book_id: ids.book,
        kind: "cash",
        name: "Dinheiro sintético",
        institution: "Carteira sintética",
        opening_cents: 100_000,
        color: "2",
      },
    },
    {
      type: "subscription.create",
      operation_id: randomUUID(),
      id: ids.subscription,
      base_version: null,
      data: {
        book_id: ids.book,
        account_id: ids.account,
        name: "Serviço sintético",
        amount_cents: 3_500,
        currency: "BRL",
        period: "monthly",
        charge_kind: "bill",
        next_charge: "2026-09-10",
        card_label: "Apelido sintético",
        note: "Nota da assinatura",
        category: "subscriptions",
      },
    },
    {
      type: "transaction.create",
      operation_id: randomUUID(),
      id: ids.transaction,
      base_version: null,
      data: {
        book_id: ids.book,
        account_id: ids.account,
        subscription_id: ids.subscription,
        kind: "expense",
        amount_cents: 3_500,
        occurred_on: "2026-09-05",
        category: "subscriptions",
        party: "Fornecedor sintético",
        note: "Nota da movimentação",
        repeat_period: "monthly",
        repeat_next: "2026-10-05",
      },
    },
  ];
  it.each(creations)("$type keeps the stable ID, the document and the balance", async (operation) => {
    const receipt = await apply(operation);
    versions[receipt.resource] = receipt.version;
    const documents = (await pull()).documents;
    expect(documents.filter((row) => row.resource === receipt.resource && row.id === receipt.id)).toEqual([
      {
        resource: receipt.resource,
        id: receipt.id,
        version: receipt.version,
        deleted: false,
        data: expected[receipt.resource],
      },
    ]);
    if (receipt.resource !== "book") {
      // A subscription alone is not an expense and does not reduce cash.
      await expectCash(ids.book, ids.account, receipt.resource === "transaction" ? 96_500 : 100_000);
    }
  });

  it("rejects collisions of the four resources with another owner without effects or receipts", async () => {
    // The links of each attempt belong to the requester: only the ID of the new resource collides, without
    // anticipating the error through validation of a foreign FK.
    const collisions: FinanceSyncOperation[] = [
      {
        type: "book.create",
        operation_id: randomUUID(),
        id: ids.book,
        base_version: null,
        data: { name: "Livro do outro dono", currency: "USD" },
      },
      {
        type: "account.create",
        operation_id: randomUUID(),
        id: ids.account,
        base_version: null,
        data: { book_id: otherBook, kind: "cash", name: "Conta do outro dono", opening_cents: 1 },
      },
      {
        type: "subscription.create",
        operation_id: randomUUID(),
        id: ids.subscription,
        base_version: null,
        data: {
          book_id: otherBook,
          account_id: otherAccount,
          name: "Assinatura do outro dono",
          amount_cents: 1,
          currency: "USD",
          period: "annual",
        },
      },
      {
        type: "transaction.create",
        operation_id: randomUUID(),
        id: ids.transaction,
        base_version: null,
        data: {
          book_id: otherBook,
          account_id: otherAccount,
          kind: "expense",
          amount_cents: 1,
          occurred_on: "2026-09-05",
        },
      },
    ];
    const ownerBefore = await pull(),
      otherBefore = await pull(other.token);
    for (const operation of collisions) {
      const result = await h.request(other.token, "POST", "/api/finance/sync/push", operation);
      expect.soft(result.status, operation.type).toBe(409);
      expect.soft(result.json, operation.type).toEqual({ error: "resource_id_unavailable" });
      expect(
        await h.db
          .prepare("SELECT 1 FROM finance_sync_receipts WHERE user_id=?1 AND operation_id=?2")
          .bind(other.id, operation.operation_id)
          .first(),
      ).toBeNull();
    }
    // Includes versions, content and feed clock: an error must not leave a partial effect.
    expect(await pull()).toEqual(ownerBefore);
    expect(await pull(other.token)).toEqual(otherBefore);
    await expectCash(ids.book, ids.account, 96_500);
    await expectCash(otherBook, otherAccount, 77_700, other.token);
  });

  const updates = [
    { type: "book.update", id: ids.book, data: { name: "Livro renomeado", currency: "EUR" } },
    { type: "account.update", id: ids.account, data: { institution: null, color: null } },
    {
      type: "transaction.update",
      id: ids.transaction,
      data: {
        amount_cents: 2_000,
        party: null,
        note: null,
        category: null,
        repeat_period: null,
        repeat_next: null,
        subscription_id: null,
      },
    },
    {
      type: "subscription.update",
      id: ids.subscription,
      data: {
        next_charge: null,
        card_label: null,
        note: null,
        category: null,
        account_id: null,
        book_id: null,
        active: false,
      },
    },
  ] as const;
  it.each(updates)("$type preserves omitted fields, clears null and keeps the balance correct", async (operation) => {
    const updated = {
      book: { ...expected.book, name: "Livro renomeado", currency: "EUR" },
      account: { ...expected.account, institution: null, color: null },
      transaction: {
        ...expected.transaction,
        amount_cents: 2_000,
        party: null,
        note: null,
        category: null,
        repeat_period: null,
        repeat_next: null,
        subscription_id: null,
      },
      // Domain rule: book_id:null adopts the default; account_id:null detaches the account.
      subscription: {
        ...expected.subscription,
        next_charge: null,
        card_label: null,
        note: null,
        category: null,
        account_id: null,
        book_id: defaultBook,
        active: false,
      },
    };
    const resource = operation.type.split(".")[0] as FinanceSyncResource;
    const receipt = await apply({ ...operation, operation_id: randomUUID(), base_version: versions[resource] });
    versions[receipt.resource] = receipt.version;
    const document = (await pull()).documents.find((row) => row.resource === receipt.resource && row.id === receipt.id);
    expect(document).toEqual({
      resource: receipt.resource,
      id: receipt.id,
      version: receipt.version,
      deleted: false,
      data: updated[receipt.resource],
    });
    await expectCash(ids.book, ids.account, resource === "book" || resource === "account" ? 96_500 : 98_000);
  });

  it.each(["transaction", "subscription", "account", "book"] as const)(
    "%s.delete delivers a tombstone in reverse order",
    async (resource) => {
      const receipt = await apply({
        type: `${resource}.delete`,
        operation_id: randomUUID(),
        id: ids[resource],
        base_version: versions[resource],
      });
      versions[resource] = receipt.version;
      expect((await pull()).documents.find((row) => row.resource === resource && row.id === ids[resource])).toEqual({
        resource,
        id: ids[resource],
        version: receipt.version,
        deleted: true,
        data: null,
      });
      if (resource === "transaction" || resource === "subscription") await expectCash(ids.book, ids.account, 100_000);
    },
  );
  it("keeps the default book, the 12 complete receipts and the other owner's cash", async () => {
    const final = await pull();
    expect(final.documents.filter((row) => !row.deleted).map((row) => row.id)).toEqual([defaultBook]);
    expect(final.documents.filter((row) => row.deleted)).toHaveLength(4);
    const overview = await h.request<Overview>(user.token, "GET", `/api/finance/overview?book=${defaultBook}`);
    expect(overview.status).toBe(200);
    expect(overview.json.accounts).toEqual([]);
    expect(overview.json.transactions).toEqual([]);
    expect(overview.json.subscriptions).toEqual([]);
    expect(
      await h.db
        .prepare("SELECT COUNT(*) AS n FROM finance_sync_receipts WHERE user_id=?1 AND version IS NOT NULL")
        .bind(user.id)
        .first(),
    ).toEqual({ n: 12 });
    await expectCash(otherBook, otherAccount, 77_700, other.token);
  });
});
