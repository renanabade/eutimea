import { describe, expect, it } from "vitest";
import {
  FINANCE_SYNC_RESOURCES,
  financeSyncOperationSchema,
  financeSyncPullSchema,
  type FinanceSyncOperation,
} from "../shared/finance/sync";

const identity = {
  operation_id: "11111111-1111-4111-8111-111111111111",
  id: "22222222-2222-4222-8222-222222222222",
};
const bookId = "33333333-3333-4333-8333-333333333333";
const accountId = "44444444-4444-4444-8444-444444444444";
const book = { name: "Livro", currency: "BRL" };
const account = { book_id: bookId, kind: "checking", name: "Conta" } as const;
const transaction = {
  book_id: bookId,
  account_id: accountId,
  kind: "expense",
  amount_cents: 0,
  occurred_on: "2026-09-05",
} as const;
const subscription = { name: "Serviço", amount_cents: 0, currency: "BRL", period: "monthly" } as const;
const operations = [
  { ...identity, type: "book.create", base_version: null, data: book },
  { ...identity, type: "book.update", base_version: 1, data: { currency: "EUR" } },
  { ...identity, type: "book.delete", base_version: 1 },
  { ...identity, type: "account.create", base_version: null, data: account },
  { ...identity, type: "account.update", base_version: 1, data: { opening_cents: -100_000_000 } },
  { ...identity, type: "account.delete", base_version: 1 },
  { ...identity, type: "transaction.create", base_version: null, data: transaction },
  { ...identity, type: "transaction.update", base_version: 1, data: { amount_cents: 100_000_000 } },
  { ...identity, type: "transaction.delete", base_version: 1 },
  { ...identity, type: "subscription.create", base_version: null, data: subscription },
  { ...identity, type: "subscription.update", base_version: 1, data: { active: false } },
  { ...identity, type: "subscription.delete", base_version: 1 },
] satisfies FinanceSyncOperation[];

describe("Finance · sync contract", () => {
  it.each(operations)("accepts $type preserving IDs and data", (operation) => {
    expect(financeSyncOperationSchema.parse(operation)).toEqual(operation);
  });

  it.each(operations)("$type rejects forged external fields and read-only data", (operation) => {
    for (const field of ["user_id", "version", "resource", "deleted", "extra"]) {
      expect(financeSyncOperationSchema.safeParse({ ...operation, [field]: identity.id }).success).toBe(false);
    }
    if (!("data" in operation)) {
      for (const data of [{}, null, undefined]) {
        expect(financeSyncOperationSchema.safeParse({ ...operation, data }).success).toBe(false);
      }
      return;
    }
    for (const field of [
      "id",
      "user_id",
      "version",
      "created_at",
      "updated_at",
      "is_default",
      "position",
      "balance_cents",
      "invoice_cents",
      "extra",
    ]) {
      expect(
        financeSyncOperationSchema.safeParse({
          ...operation,
          data: { ...operation.data, [field]: 1 },
        }).success,
      ).toBe(false);
    }
  });

  it.each(operations)("$type requires the appropriate base version without coercion or precision loss", (operation) => {
    const create = operation.type.endsWith(".create");
    const invalid: unknown[] = [undefined, "1", true, -1, 0, 1.5, Number.MAX_SAFE_INTEGER + 1, Infinity, NaN];
    invalid.push(create ? 1 : null);
    for (const base_version of invalid) {
      expect(financeSyncOperationSchema.safeParse({ ...operation, base_version }).success).toBe(false);
    }
    if (!create) {
      expect(
        financeSyncOperationSchema.safeParse({
          ...operation,
          base_version: Number.MAX_SAFE_INTEGER,
        }).success,
      ).toBe(true);
    }
  });

  it.each(["operation_id", "id"])("requires a valid UUID in %s for all variants", (field) => {
    for (const operation of operations) {
      for (const value of [undefined, null, 1, "", "client-id", "g1111111-1111-4111-8111-111111111111"]) {
        expect(financeSyncOperationSchema.safeParse({ ...operation, [field]: value }).success).toBe(false);
      }
    }
  });

  it.each([
    ["book.create", account],
    ["account.create", transaction],
    ["transaction.create", subscription],
    ["subscription.create", book],
    ["book.update", { amount_cents: 1 }],
    ["account.update", { currency: "BRL" }],
    ["transaction.update", { name: "Outro" }],
    ["subscription.update", { opening_cents: 1 }],
    ["account.update", { book_id: bookId }],
    ["transaction.update", { book_id: bookId }],
  ] as const)("%s rejects data from another resource or an immutable link", (type, data) => {
    expect(
      financeSyncOperationSchema.safeParse({
        ...identity,
        type,
        base_version: type.endsWith(".create") ? null : 1,
        data,
      }).success,
    ).toBe(false);
  });

  it("rejects unknown types, missing data and a PATCH with no change", () => {
    for (const type of ["note.create", "book.upsert", "book", null, undefined]) {
      expect(financeSyncOperationSchema.safeParse({ ...identity, type, base_version: null, data: book }).success).toBe(
        false,
      );
    }
    for (const resource of FINANCE_SYNC_RESOURCES) {
      for (const action of ["create", "update"]) {
        expect(
          financeSyncOperationSchema.safeParse({
            ...identity,
            type: `${resource}.${action}`,
            base_version: action === "create" ? null : 1,
          }).success,
        ).toBe(false);
      }
      for (const data of [{}, { [resource === "transaction" ? "note" : "name"]: undefined }]) {
        expect(
          financeSyncOperationSchema.safeParse({
            ...identity,
            type: `${resource}.update`,
            base_version: 1,
            data,
          }).success,
        ).toBe(false);
      }
    }
  });

  it.each([
    [
      "account.update",
      {
        institution: null,
        last4: null,
        limit_cents: null,
        closing_day: null,
        due_day: null,
        pay_from_id: null,
        color: null,
      },
    ],
    [
      "transaction.update",
      {
        dest_account_id: null,
        category: null,
        party: null,
        note: null,
        repeat_period: null,
        repeat_next: null,
        subscription_id: null,
      },
    ],
    [
      "subscription.update",
      { next_charge: null, card_label: null, note: null, book_id: null, account_id: null, category: null },
    ],
  ] as const)("%s keeps explicit null without filling omitted fields", (type, data) => {
    expect(financeSyncOperationSchema.parse({ ...identity, type, base_version: 1, data })).toEqual({
      ...identity,
      type,
      base_version: 1,
      data,
    });
  });

  it.each([
    ["book.create", { ...book, name: " " }, true],
    ["book.update", { name: "a".repeat(61) }, false],
    ["account.create", { ...account, last4: "0042" }, true],
    ["account.update", { last4: "042" }, false],
    ["transaction.create", { ...transaction, kind: "transfer" }, true],
    ["transaction.update", { occurred_on: "2026-02-30" }, false],
    ["transaction.update", { amount_cents: "100" }, false],
    ["subscription.create", { ...subscription, next_charge: "2028-02-29" }, true],
    ["subscription.update", { period: "weekly" }, true],
    ["subscription.update", { period: "daily" }, false],
  ] as const)("%s keeps the existing input rules (%j → %s)", (type, data, accepted) => {
    expect(
      financeSyncOperationSchema.safeParse({
        ...identity,
        type,
        base_version: type.endsWith(".create") ? null : 1,
        data,
      }).success,
    ).toBe(accepted);
  });
});

describe("Finance · pull input", () => {
  it("applies defaults without inventing until and preserves an explicit window", () => {
    expect(financeSyncPullSchema.parse({})).toEqual({ after: 0, limit: 50 });
    expect(financeSyncPullSchema.parse({ after: 7, until: 25, limit: 1 })).toEqual({ after: 7, until: 25, limit: 1 });
    expect(financeSyncPullSchema.parse({ after: 0, until: 0, limit: 100 })).toEqual({ after: 0, until: 0, limit: 100 });
    expect(financeSyncPullSchema.parse({ after: Number.MAX_SAFE_INTEGER, until: Number.MAX_SAFE_INTEGER })).toEqual({
      after: Number.MAX_SAFE_INTEGER,
      until: Number.MAX_SAFE_INTEGER,
      limit: 50,
    });
  });

  it.each(["after", "until"])("%s rejects an invalid cursor without coercion", (field) => {
    for (const value of [-1, 0.5, "0", null, true, Number.MAX_SAFE_INTEGER + 1, Infinity, NaN]) {
      expect(financeSyncPullSchema.safeParse({ [field]: value }).success).toBe(false);
    }
  });

  it.each([0, -1, 101, 1.5, "50", null, true, Number.MAX_SAFE_INTEGER + 1])("rejects an invalid limit: %s", (limit) => {
    expect(financeSyncPullSchema.safeParse({ limit }).success).toBe(false);
  });
});
