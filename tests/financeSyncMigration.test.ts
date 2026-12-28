import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { applyMigrations, makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { PLAN_KEY } from "../worker/lib/entitlements";
import { __resetCryptoCachesForTests } from "../worker/lib/contentCrypto";
import type { Account, Book, Overview, Subscription, Transaction } from "../shared/finance/contracts";
import type { FinanceSyncPage, FinanceSyncResource } from "../shared/finance/sync";

const tables = {
  book: "finance_books",
  account: "finance_accounts",
  transaction: "finance_transactions",
  subscription: "finance_subscriptions",
} as const;
type RawRow = Record<string, unknown>;
type RawRows = Record<FinanceSyncResource, RawRow[]>;
interface VersionRow {
  user_id: string;
  resource: FinanceSyncResource;
  id: string;
  version: number;
  deleted: number;
}
interface Fixture {
  user: TestUser;
  defaultBook: Book;
  book: Book;
  checking: Account;
  card: Account;
  subscription: Subscription;
  legacy: Subscription;
  expense: Transaction;
  transfer: Transaction;
}

let h: Harness;
let first: Fixture, second: Fixture;
let before: { fixture: Fixture; raw: RawRows; view: Awaited<ReturnType<typeof canonical>>; keys: RawRow[] }[];
const kek = randomBytes(32).toString("base64");

async function post<T>(user: TestUser, resource: string, key: string, data: object): Promise<T> {
  const result = await h.request<Record<string, T>>(user.token, "POST", `/api/finance/${resource}`, data);
  expect(result.status, `POST ${resource}`).toBe(201);
  return result.json[key]!;
}

async function seed(label: string): Promise<Fixture> {
  const user = await h.createUser(`Migração sintética ${label}`);
  await h.db
    .prepare("INSERT INTO entitlements(id,user_id,key,source) VALUES(?1,?2,?3,'test')")
    .bind(randomUUID(), user.id, PLAN_KEY)
    .run();
  const books = await h.request<{ books: Book[] }>(user.token, "GET", "/api/finance/books");
  expect(books.status).toBe(200);
  const defaultBook = books.json.books[0]!;
  const book = await post<Book>(user, "books", "book", { name: `Livro sintético ${label}`, currency: "BRL" });
  const checking = await post<Account>(user, "accounts", "account", {
    book_id: book.id,
    kind: "checking",
    name: `Conta sintética ${label}`,
    institution: `Banco sintético ${label}`,
    opening_cents: 100000,
  });
  const card = await post<Account>(user, "accounts", "account", {
    book_id: book.id,
    kind: "card",
    name: `Cartão sintético ${label}`,
    institution: `Emissor sintético ${label}`,
    last4: "4242",
    limit_cents: 200000,
    closing_day: 5,
    due_day: 12,
    pay_from_id: checking.id,
  });
  const subscription = await post<Subscription>(user, "subscriptions", "subscription", {
    book_id: book.id,
    account_id: checking.id,
    name: `Serviço sintético ${label}`,
    amount_cents: 3500,
    currency: "BRL",
    period: "monthly",
    next_charge: "2026-10-05",
    category: "subscriptions",
    card_label: `Apelido sintético ${label}`,
    note: `Observação sintética ${label}`,
  });
  const expense = await post<Transaction>(user, "transactions", "transaction", {
    book_id: book.id,
    account_id: card.id,
    subscription_id: subscription.id,
    kind: "expense",
    amount_cents: 3500,
    occurred_on: "2026-09-05",
    category: "subscriptions",
    party: `Fornecedor sintético ${label}`,
    note: `Compra sintética ${label}`,
  });
  const transfer = await post<Transaction>(user, "transactions", "transaction", {
    book_id: book.id,
    account_id: checking.id,
    dest_account_id: card.id,
    kind: "transfer",
    amount_cents: 1000,
    occurred_on: "2026-09-06",
    party: `Pagamento sintético ${label}`,
    note: `Transferência sintética ${label}`,
  });
  const legacy = await post<Subscription>(user, "subscriptions", "subscription", {
    name: `Legada sintética ${label}`,
    amount_cents: 900,
    currency: "BRL",
    period: "annual",
    card_label: `Legado sintético ${label}`,
    note: `Preservar legado ${label}`,
  });
  await h.db
    .prepare("UPDATE finance_subscriptions SET book_id=NULL,account_id=NULL WHERE id=?1 AND user_id=?2")
    .bind(legacy.id, user.id)
    .run();
  await h.db
    .prepare(
      "INSERT INTO assistant_mutations(user_id,idempotency_key,tool_name,resource_id,input_hash) VALUES(?1,?2,'finance_create_transaction',?3,'synthetic-hash')",
    )
    .bind(user.id, randomUUID(), expense.id)
    .run();
  return { user, defaultBook, book, checking, card, subscription, legacy, expense, transfer };
}

async function raw(user: TestUser): Promise<RawRows> {
  return Object.fromEntries(
    await Promise.all(
      Object.entries(tables).map(async ([resource, table]) => [
        resource,
        (await h.db.prepare(`SELECT * FROM ${table} WHERE user_id=?1 ORDER BY id`).bind(user.id).all<RawRow>()).results,
      ]),
    ),
  ) as RawRows;
}

async function canonical(f: Fixture) {
  // Reading the named book keeps the legacy NULL until the explicit adoption test.
  const [overview, subscriptions] = await Promise.all([
    h.request<Overview>(f.user.token, "GET", `/api/finance/overview?book=${f.book.id}&month=2026-09`),
    h.request<{ subscriptions: Subscription[] }>(f.user.token, "GET", "/api/finance/subscriptions"),
  ]);
  expect(overview.status).toBe(200);
  expect(subscriptions.status).toBe(200);
  return { overview: overview.json, subscriptions: subscriptions.json.subscriptions };
}

async function versions(user: TestUser) {
  return (
    await h.db
      .prepare("SELECT * FROM finance_sync_versions WHERE user_id=?1 ORDER BY resource,id")
      .bind(user.id)
      .all<VersionRow>()
  ).results;
}

async function clock() {
  return (await h.db
    .prepare("SELECT version,retained_from FROM finance_sync_clock WHERE singleton=1")
    .first<{ version: number; retained_from: number }>())!;
}

async function pull(user: TestUser, after = 0): Promise<FinanceSyncPage> {
  const result = await h.request<FinanceSyncPage>(user.token, "POST", "/api/finance/sync/pull", { after, limit: 100 });
  expect(result.status).toBe(200);
  expect(result.json.has_more).toBe(false);
  expect(result.json.after).toBe(result.json.until);
  return result.json;
}

const ordered = <T extends { resource: string; id: string }>(rows: T[]) =>
  [...rows].sort((a, b) => `${a.resource}:${a.id}`.localeCompare(`${b.resource}:${b.id}`));

beforeAll(async () => {
  h = await makeHarness({ CONTENT_KEK: kek }, { migrationThrough: 53 });
  [first, second] = await Promise.all([seed("A"), seed("B")]);
  before = await Promise.all(
    [first, second].map(async (fixture) => {
      const [rows, view, keys] = await Promise.all([
        raw(fixture.user),
        canonical(fixture),
        h.db.prepare("SELECT * FROM content_keys WHERE user_id=?1 ORDER BY scope").bind(fixture.user.id).all<RawRow>(),
      ]);
      return { fixture, raw: rows, view, keys: keys.results };
    }),
  );
});
afterAll(async () => {
  await h?.dispose();
});

describe.sequential("0054 over existing, encrypted finance data", () => {
  it("rolls back DDL, clock and bootstrap if a later statement fails in the same batch", async () => {
    // The collision happens after creating/filling versions, before installing the triggers.
    await h.db.prepare("CREATE TABLE finance_sync_receipts(sentinel TEXT)").run();
    try {
      await expect(applyMigrations(h.db, { after: 53, through: 54 })).rejects.toThrow(/already exists/);
      const installed = await h.db
        .prepare(
          "SELECT name FROM sqlite_master WHERE name LIKE 'finance_sync_%' OR name LIKE 'sync_finance_%' ORDER BY name",
        )
        .all<{ name: string }>();
      expect(installed.results).toEqual([{ name: "finance_sync_receipts" }]);
      for (const snapshot of before) expect(await raw(snapshot.fixture.user)).toEqual(snapshot.raw);
    } finally {
      await h.db.prepare("DROP TABLE finance_sync_receipts").run();
    }
  });

  it("preserves fields/IDs/encryption/balances and captures the legacy write concurrent with installation", async () => {
    const [, racingBook] = await Promise.all([
      applyMigrations(h.db, { after: 53 }),
      post<Book>(first.user, "books", "book", { name: "Livro concorrente sintético", currency: "EUR" }),
    ]);
    __resetCryptoCachesForTests(); // The next read reopens the persisted envelopes.
    const fields = {
      book: ["name"],
      account: ["name", "institution"],
      transaction: ["party", "note"],
      subscription: ["name", "card_label", "note"],
    };
    for (const snapshot of before) {
      const { fixture: f } = snapshot;
      const rows = await raw(f.user);
      const legacyShape = {
        ...rows,
        book: rows.book.filter((row) => row.id !== racingBook.id),
        account: rows.account.map(({ statements: _statements, ...row }) => row),
        subscription: rows.subscription.map(
          ({ charge_kind: _kind, paid_charges: _payments, ends_on: _end, total_cents: _total, ...row }) => row,
        ),
      };
      expect(legacyShape).toEqual(snapshot.raw);
      expect(rows.subscription.every((row) => row.charge_kind === "subscription")).toBe(true);
      expect(
        (await h.db.prepare("SELECT * FROM content_keys WHERE user_id=?1 ORDER BY scope").bind(f.user.id).all())
          .results,
      ).toEqual(snapshot.keys);
      for (const resource of Object.keys(tables) as FinanceSyncResource[]) {
        for (const row of snapshot.raw[resource]) {
          if (resource === "book" && row.id === f.defaultBook.id) continue;
          expect(row.enc).toBe(1);
          for (const field of fields[resource]) {
            expect(row[field]).toBe("");
            expect(row[`${field}_enc`]).toMatch(/^eutc\d\./);
          }
        }
      }
      const view = await canonical(f);
      expect({
        ...view,
        overview: { ...view.overview, books: view.overview.books.filter((book) => book.id !== racingBook.id) },
      }).toEqual(snapshot.view);
      expect(view.overview.accounts.find((account) => account.id === f.checking.id)?.balance_cents).toBe(99000);
      expect(view.overview.accounts.find((account) => account.id === f.card.id)?.invoice_cents).toBe(2500);

      const ownedVersions = await versions(f.user);
      expect(ownedVersions).toHaveLength(Object.values(rows).flat().length);
      expect(ordered(ownedVersions.map(({ resource, id, deleted }) => ({ resource, id, deleted })))).toEqual(
        ordered(
          Object.entries(rows).flatMap(([resource, entries]) =>
            entries.map((row) => ({ resource, id: row.id as string, deleted: 0 })),
          ),
        ),
      );
      const page = await pull(f.user);
      const expected = [
        ...view.overview.books.map((data) => ({
          resource: "book",
          id: data.id,
          deleted: false,
          data: { ...data, created_at: rows.book.find((row) => row.id === data.id)!.created_at },
        })),
        ...view.overview.accounts.map(({ balance_cents: _balance, invoice_cents: _invoice, ...account }) => ({
          resource: "account",
          id: account.id,
          deleted: false,
          data: {
            ...account,
            position: rows.account.find((row) => row.id === account.id)!.position,
            created_at: rows.account.find((row) => row.id === account.id)!.created_at,
          },
        })),
        ...view.overview.transactions.map((data) => ({
          resource: "transaction",
          id: data.id,
          deleted: false,
          data: { ...data, created_at: rows.transaction.find((row) => row.id === data.id)!.created_at },
        })),
        ...view.subscriptions.map((data) => ({ resource: "subscription", id: data.id, deleted: false, data })),
      ];
      expect(ordered(page.documents.map(({ version: _version, ...doc }) => doc))).toEqual(ordered(expected));
      for (const doc of page.documents) {
        expect(doc.version).toBe(
          ownedVersions.find((row) => row.resource === doc.resource && row.id === doc.id)!.version,
        );
      }
    }
    const all = [...(await versions(first.user)), ...(await versions(second.user))];
    // One row per resource whether the INSERT wins before the bootstrap or after the triggers.
    expect(all.map((row) => row.version).sort((a, b) => a - b)).toEqual(
      Array.from({ length: all.length }, (_, i) => i + 1),
    );
    expect(await clock()).toEqual({ version: all.length, retained_from: 0 });
  });

  it("versions the adoption on read without changing the other user's legacy data", async () => {
    const after = (await clock()).version;
    const legacyBefore = (await raw(first.user)).subscription.find((row) => row.id === first.legacy.id)!;
    expect(legacyBefore).toMatchObject({ book_id: null, account_id: null });
    const overview = await h.request<Overview>(
      first.user.token,
      "GET",
      `/api/finance/overview?book=${first.defaultBook.id}`,
    );
    expect(overview.status).toBe(200);
    const page = await pull(first.user, after);
    expect(page.documents).toHaveLength(1);
    expect(page.documents[0]).toMatchObject({
      resource: "subscription",
      id: first.legacy.id,
      deleted: false,
      data: { book_id: first.defaultBook.id, account_id: null, name: "Legada sintética A" },
    });
    expect(page.documents[0]!.version).toBeGreaterThan(after);
    expect((await raw(first.user)).subscription.find((row) => row.id === first.legacy.id)).toEqual({
      ...legacyBefore,
      book_id: first.defaultBook.id,
    });
    expect((await pull(second.user, after)).documents).toEqual([]);
    expect((await raw(second.user)).subscription.find((row) => row.id === second.legacy.id)).toMatchObject({
      book_id: null,
      account_id: null,
    });
  });

  it("publishes tombstones of the cascades and versions of the cleared links when deleting account, subscription and book", async () => {
    const neighbor = await versions(second.user);
    const reverse = await post<Transaction>(first.user, "transactions", "transaction", {
      book_id: first.book.id,
      account_id: first.card.id,
      dest_account_id: first.checking.id,
      kind: "transfer",
      amount_cents: 100,
      occurred_on: "2026-09-07",
    });
    let after = (await clock()).version;
    expect((await h.request(first.user.token, "DELETE", `/api/finance/accounts/${first.checking.id}`)).status).toBe(
      200,
    );
    let page = await pull(first.user, after);
    expect(ordered(page.documents.map(({ resource, id, deleted }) => ({ resource, id, deleted })))).toEqual(
      ordered([
        { resource: "account", id: first.checking.id, deleted: true },
        { resource: "account", id: first.card.id, deleted: false },
        { resource: "transaction", id: first.transfer.id, deleted: true },
        { resource: "transaction", id: reverse.id, deleted: true },
        { resource: "subscription", id: first.subscription.id, deleted: false },
      ]),
    );
    expect(page.documents.find((doc) => doc.id === first.card.id)).toMatchObject({ data: { pay_from_id: null } });
    expect(page.documents.find((doc) => doc.id === first.subscription.id)).toMatchObject({
      data: { account_id: null },
    });
    for (const doc of page.documents.filter((doc) => doc.deleted)) expect(doc.data).toBeNull();

    after = page.until;
    expect(
      (await h.request(first.user.token, "DELETE", `/api/finance/subscriptions/${first.subscription.id}`)).status,
    ).toBe(200);
    page = await pull(first.user, after);
    expect(page.documents).toHaveLength(2);
    expect(page.documents.find((doc) => doc.id === first.expense.id)).toMatchObject({
      resource: "transaction",
      deleted: false,
      data: { subscription_id: null },
    });
    expect(page.documents.find((doc) => doc.id === first.subscription.id)).toMatchObject({ deleted: true, data: null });

    const bookSub = await post<Subscription>(first.user, "subscriptions", "subscription", {
      book_id: first.book.id,
      account_id: first.card.id,
      name: "Assinatura do livro excluído",
      amount_cents: 500,
      currency: "BRL",
      period: "monthly",
    });
    after = (await clock()).version;
    expect((await h.request(first.user.token, "DELETE", `/api/finance/books/${first.book.id}`)).status).toBe(200);
    page = await pull(first.user, after);
    expect(ordered(page.documents.map(({ resource, id, deleted, data }) => ({ resource, id, deleted, data })))).toEqual(
      ordered([
        { resource: "book", id: first.book.id, deleted: true, data: null },
        { resource: "account", id: first.card.id, deleted: true, data: null },
        { resource: "transaction", id: first.expense.id, deleted: true, data: null },
        { resource: "subscription", id: bookSub.id, deleted: true, data: null },
      ]),
    );
    expect(await versions(second.user)).toEqual(neighbor);
    expect((await h.db.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
  });

  it("DELETE FROM users removes resources, tombstones and receipts without recreating metadata via FK", async () => {
    // Puts account/transaction back in the remaining book to exercise the four user cascades.
    const account = await post<Account>(first.user, "accounts", "account", {
      book_id: first.defaultBook.id,
      kind: "cash",
      name: "Conta sintética restante",
    });
    await post<Transaction>(first.user, "transactions", "transaction", {
      book_id: first.defaultBook.id,
      account_id: account.id,
      kind: "expense",
      amount_cents: 100,
      occurred_on: "2026-09-05",
    });
    await createReceipt(first);
    const neighborRows = await raw(second.user),
      neighborVersions = await versions(second.user);
    const neighborFeed = (await pull(second.user)).documents;
    await h.db.prepare("DELETE FROM users WHERE id=?1").bind(first.user.id).run();
    await expectPurged(first.user);
    expect(await raw(second.user)).toEqual(neighborRows);
    expect(await versions(second.user)).toEqual(neighborVersions);
    expect((await pull(second.user)).documents).toEqual(neighborFeed);
  });

  it("DELETE /auth/me also purges versions and receipts after the explicit financial DELETEs", async () => {
    await createReceipt(second);
    const last = (await clock()).version;
    const response = await h.request(second.user.token, "DELETE", "/api/auth/me", {});
    expect(response.status).toBe(200);
    await expectPurged(second.user);
    expect((await h.db.prepare("SELECT COUNT(*) AS n FROM finance_sync_versions").first<{ n: number }>())?.n).toBe(0);
    expect((await h.db.prepare("SELECT COUNT(*) AS n FROM finance_sync_receipts").first<{ n: number }>())?.n).toBe(0);
    expect((await clock()).version).toBeGreaterThanOrEqual(last);
  });
});

async function createReceipt(f: Fixture) {
  const base = (await versions(f.user)).find((row) => row.resource === "book" && row.id === f.defaultBook.id)!;
  const result = await h.request(f.user.token, "POST", "/api/finance/sync/push", {
    type: "book.update",
    operation_id: randomUUID(),
    id: f.defaultBook.id,
    base_version: base.version,
    data: { name: "Livro com recibo sintético" },
  });
  expect(result.status).toBe(200);
  expect(result.json).toMatchObject({ status: "applied", duplicate: false });
  expect(
    (
      await h.db
        .prepare("SELECT COUNT(*) AS n FROM finance_sync_receipts WHERE user_id=?1 AND version IS NOT NULL")
        .bind(f.user.id)
        .first<{ n: number }>()
    )?.n,
  ).toBe(1);
}

async function expectPurged(user: TestUser) {
  const ownedTables = [
    ...Object.values(tables),
    "finance_sync_versions",
    "finance_sync_receipts",
    "assistant_mutations",
    "content_keys",
  ];
  const counts = await h.db
    .prepare(
      "SELECT " + ownedTables.map((table) => `(SELECT COUNT(*) FROM ${table} WHERE user_id=?1) AS ${table}`).join(","),
    )
    .bind(user.id)
    .first<Record<string, number>>();
  expect(counts).toEqual(Object.fromEntries(ownedTables.map((table) => [table, 0])));
  expect(await h.db.prepare("SELECT id FROM users WHERE id=?1").bind(user.id).first()).toBeNull();
  expect((await h.db.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
}
