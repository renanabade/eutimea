// F1 input contracts: the extraction preserves current acceptance, limits and PATCH.
import { describe, expect, it } from "vitest";
import {
  createAccountSchema,
  createBookSchema,
  createSubscriptionSchema,
  createTransactionSchema,
  currencySchema,
  updateAccountSchema,
  updateBookSchema,
  updateSubscriptionSchema,
  updateTransactionSchema,
} from "../shared/finance/contracts";

const bookId = "11111111-1111-4111-8111-111111111111";
const accountId = "22222222-2222-4222-8222-222222222222";
const account = { book_id: bookId, kind: "checking", name: "Conta" };
const subscription = { name: "Streaming", amount_cents: 0, currency: "BRL", period: "monthly" };
const transaction = {
  book_id: bookId,
  kind: "expense",
  amount_cents: 0,
  occurred_on: "2026-09-10",
  account_id: accountId,
};

describe("Finance · input contracts", () => {
  it("books keep the name without trim and accept only the available currencies", () => {
    expect(createBookSchema.parse({ name: " ", currency: "BRL", extra: true })).toEqual({ name: " ", currency: "BRL" });
    expect(createBookSchema.safeParse({ name: "", currency: "BRL" }).success).toBe(false);
    expect(createBookSchema.safeParse({ name: "a".repeat(60), currency: "BRL" }).success).toBe(true);
    expect(createBookSchema.safeParse({ name: "a".repeat(61), currency: "BRL" }).success).toBe(false);
    for (const currency of [
      "BRL",
      "USD",
      "EUR",
      "GBP",
      "JPY",
      "ARS",
      "CLP",
      "COP",
      "MXN",
      "PEN",
      "UYU",
      "CAD",
      "AUD",
      "CHF",
      "CNY",
      "INR",
      "KRW",
      "PLN",
      "SEK",
      "NOK",
    ]) {
      expect(createBookSchema.safeParse({ name: "Livro", currency }).success).toBe(true);
      expect(createSubscriptionSchema.safeParse({ ...subscription, currency }).success).toBe(true);
      expect(currencySchema.safeParse(currency).success).toBe(true);
    }
    for (const currency of ["brl", "BTC", "", null]) {
      expect(createBookSchema.safeParse({ name: "Livro", currency }).success).toBe(false);
      expect(createSubscriptionSchema.safeParse({ ...subscription, currency }).success).toBe(false);
      expect(currencySchema.safeParse(currency).success).toBe(false);
    }
  });

  it.each([0, 1, 100_000_000])("accepts %i cents without converting the value", (amount_cents) => {
    expect(createSubscriptionSchema.parse({ ...subscription, amount_cents }).amount_cents).toBe(amount_cents);
    expect(createTransactionSchema.parse({ ...transaction, amount_cents }).amount_cents).toBe(amount_cents);
  });

  it.each([-1, 0.5, 100_000_001, "100"])("rejects invalid cents: %s", (amount_cents) => {
    expect(createSubscriptionSchema.safeParse({ ...subscription, amount_cents }).success).toBe(false);
    expect(createTransactionSchema.safeParse({ ...transaction, amount_cents }).success).toBe(false);
  });

  it("accounts accept the four types, a negative opening balance and a non-negative limit", () => {
    for (const kind of ["checking", "savings", "cash", "card"]) {
      expect(
        createAccountSchema.parse({ ...account, kind, opening_cents: -100_000_000, limit_cents: 0 }),
      ).toMatchObject({ kind, opening_cents: -100_000_000, limit_cents: 0 });
    }
    expect(createAccountSchema.safeParse({ ...account, kind: "investment" }).success).toBe(false);
    expect(createAccountSchema.safeParse({ ...account, opening_cents: -100_000_001 }).success).toBe(false);
    expect(createAccountSchema.safeParse({ ...account, opening_cents: 0.5 }).success).toBe(false);
    expect(createAccountSchema.safeParse({ ...account, limit_cents: -1 }).success).toBe(false);
    expect(createAccountSchema.safeParse({ ...account, limit_cents: 100_000_001 }).success).toBe(false);
  });

  it("optional card fields preserve nulls and the limits of days, last digits and color", () => {
    const fields = { last4: null, closing_day: null, due_day: null, color: null, pay_from_id: null };
    expect(createAccountSchema.parse({ ...account, ...fields })).toMatchObject(fields);
    expect(
      createAccountSchema.safeParse({ ...account, last4: "0042", closing_day: 1, due_day: 31, color: "6" }).success,
    ).toBe(true);
    for (const invalid of [
      { last4: "042" },
      { last4: "00042" },
      { closing_day: 0 },
      { due_day: 32 },
      { closing_day: 1.5 },
      { color: "0" },
      { color: "7" },
      { pay_from_id: "conta" },
    ]) {
      expect(createAccountSchema.safeParse({ ...account, ...invalid }).success).toBe(false);
    }
  });

  it.each([
    ["2028-02-29", true],
    ["2026-02-29", false],
    ["2026-04-31", false],
    ["2026-13-01", false],
    ["2026-00-01", false],
    ["2026-01-00", false],
    ["2026-9-01", false],
    ["2026-09-01T00:00:00Z", false],
    ["0099-01-01", false],
    ["0100-01-01", true],
  ])("financial dates preserve acceptance of %s (%s)", (date, accepted) => {
    expect(createTransactionSchema.safeParse({ ...transaction, occurred_on: date }).success).toBe(accepted);
    expect(createTransactionSchema.safeParse({ ...transaction, repeat_next: date }).success).toBe(accepted);
    expect(createSubscriptionSchema.safeParse({ ...subscription, next_charge: date }).success).toBe(accepted);
  });

  it("an impossible date keeps the error code, message and path", () => {
    const result = createTransactionSchema.safeParse({ ...transaction, occurred_on: "2026-02-30" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toEqual([{ code: "custom", message: "invalid_date", path: ["occurred_on"] }]);
    }
  });

  it("a subscription can be born without a date and without links, including with explicit nulls", () => {
    expect(createSubscriptionSchema.parse(subscription)).toEqual(subscription);
    const fields = { next_charge: null, book_id: null, account_id: null, category: null, card_label: null, note: null };
    expect(createSubscriptionSchema.parse({ ...subscription, ...fields, active: false })).toEqual({
      ...subscription,
      ...fields,
      active: false,
    });
    expect(createSubscriptionSchema.safeParse({ ...subscription, name: "a".repeat(120) }).success).toBe(true);
    expect(createSubscriptionSchema.safeParse({ ...subscription, name: "a".repeat(121) }).success).toBe(false);
    expect(createSubscriptionSchema.safeParse({ ...subscription, period: "annual" }).success).toBe(true);
    expect(createSubscriptionSchema.safeParse({ ...subscription, period: "weekly" }).success).toBe(true);
    expect(createSubscriptionSchema.safeParse({ ...subscription, period: "daily" }).success).toBe(false);
    expect(createSubscriptionSchema.safeParse({ ...subscription, ends_on: "2026-02-30" }).success).toBe(false);
  });

  it("distinguishes a bill to pay from a subscription and accepts a one-time charge", () => {
    expect(createSubscriptionSchema.parse({ ...subscription, charge_kind: "bill", period: "one_time" })).toMatchObject({
      charge_kind: "bill",
      period: "one_time",
    });
    expect(createSubscriptionSchema.safeParse({ ...subscription, charge_kind: "fee" }).success).toBe(false);
  });

  it("transactions keep their enums and leave the transfer destination requirement to the operation", () => {
    for (const kind of ["expense", "income", "transfer"]) {
      expect(createTransactionSchema.safeParse({ ...transaction, kind }).success).toBe(true);
    }
    for (const repeat_period of ["weekly", "monthly", "annual", null]) {
      expect(createTransactionSchema.safeParse({ ...transaction, repeat_period, repeat_next: null }).success).toBe(
        true,
      );
    }
    for (const category of [
      "food",
      "home",
      "transport",
      "subscriptions",
      "leisure",
      "health",
      "education",
      "work",
      "salary",
      "gift",
      "other",
      null,
    ]) {
      expect(createTransactionSchema.safeParse({ ...transaction, category }).success).toBe(true);
      expect(createSubscriptionSchema.safeParse({ ...subscription, category }).success).toBe(true);
    }
    for (const invalid of [
      { kind: "payment" },
      { category: "uncategorized" },
      { repeat_period: "daily" },
      { book_id: null },
      { account_id: "conta" },
      { dest_account_id: "conta" },
      { subscription_id: "assinatura" },
      { occurred_on: null },
    ]) {
      expect(createTransactionSchema.safeParse({ ...transaction, ...invalid }).success).toBe(false);
    }
  });

  it("an empty PATCH is still accepted and book_id is only removed from accounts and transactions", () => {
    for (const schema of [updateBookSchema, updateAccountSchema, updateTransactionSchema, updateSubscriptionSchema]) {
      expect(schema.parse({})).toEqual({});
    }
    expect(updateAccountSchema.parse({ book_id: bookId, name: "Nova" })).toEqual({ name: "Nova" });
    expect(updateTransactionSchema.parse({ book_id: bookId, kind: "transfer" })).toEqual({ kind: "transfer" });
    expect(updateSubscriptionSchema.parse({ book_id: bookId, account_id: null })).toEqual({
      book_id: bookId,
      account_id: null,
    });
    expect(updateBookSchema.parse({ currency: "EUR" })).toEqual({ currency: "EUR" });
    expect(updateTransactionSchema.safeParse({ amount_cents: -1 }).success).toBe(false);
  });
});
