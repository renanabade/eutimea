// tests/financeMes.test.ts: the math of the MONTH, shared and without React.
//
// An account's balance is summed in SQL (tests/finance.test.ts proves that against the database). Here lives the
// other half: the four numbers at the top of the screen and the "where the money went" bar, which come from the
// month's rows the screen already received.
//
// THE RULE THIS FILE EXISTS TO HOLD: a transfer is neither spending nor income. The credit purchase already counted
// as spending on the day it happened; if paying the statement counts again, the month shows double what the person
// spent. It is an error nobody notices by looking at the code (the three sums look alike) and that the person
// notices immediately, because money is the number they check. That is why it has its own test instead of relying
// on reading the diff.

import { describe, expect, it } from "vitest";
import { isoMais, mesMais, proximaOcorrencia, resumirMes } from "../shared/finance/calculations";
import type { Account, Subscription, Transaction } from "../shared/finance/contracts";

const conta = (over: Partial<Account> = {}): Account => ({
  id: "a1",
  book_id: "b1",
  kind: "checking",
  name: "Corrente",
  institution: null,
  last4: null,
  opening_cents: 0,
  limit_cents: null,
  closing_day: null,
  due_day: null,
  pay_from_id: null,
  color: null,
  archived: false,
  balance_cents: 0,
  invoice_cents: null,
  ...over,
});

const tx = (over: Partial<Transaction> = {}): Transaction => ({
  id: `t${Math.random()}`,
  book_id: "b1",
  kind: "expense",
  amount_cents: 0,
  occurred_on: "2026-09-10",
  account_id: "a1",
  dest_account_id: null,
  category: "food",
  party: null,
  note: null,
  repeat_period: null,
  repeat_next: null,
  subscription_id: null,
  ...over,
});

const assinatura = (over: Partial<Subscription> = {}): Subscription => ({
  id: `s${Math.random()}`,
  name: "Streaming",
  amount_cents: 0,
  currency: "BRL",
  period: "monthly",
  next_charge: null,
  card_label: null,
  note: null,
  active: true,
  book_id: "b1",
  account_id: null,
  category: "subscriptions",
  charge_kind: "subscription",
  paid_charges: [],
  created_at: "2026-09-01",
  ...over,
});

const HOJE = "2026-09-10";

describe("Finance · the month summary", () => {
  it("a TRANSFER does not enter money in or money out", () => {
    const r = resumirMes(
      [
        tx({ kind: "income", amount_cents: 4200_00, category: "salary" }),
        tx({ kind: "expense", amount_cents: 180_00 }),
        // paying the card statement: moves money from one place to another, does not spend again
        tx({ kind: "transfer", amount_cents: 1020_00, dest_account_id: "a2", category: null }),
      ],
      [conta({ balance_cents: 3000_00 })],
      [],
      HOJE,
    );
    expect(r.entrou, "transferência virou receita").toBe(4200_00);
    expect(r.gastou, "transferência virou gasto — o mês conta o mesmo dinheiro duas vezes").toBe(180_00);
    // and it does not show up in "where the money went" either
    expect(r.porCategoria.map((f) => f.category)).toEqual(["food"]);
  });

  it("available sums accounts and IGNORES cards and archived accounts", () => {
    const r = resumirMes(
      [],
      [
        conta({ id: "a1", balance_cents: 2481_00 }),
        conta({ id: "a2", kind: "savings", balance_cents: 5819_00 }),
        // credit limit is not money the person has
        conta({ id: "a3", kind: "card", balance_cents: null, invoice_cents: 1284_00, limit_cents: 6000_00 }),
        conta({ id: "a4", balance_cents: 900_00, archived: true }),
      ],
      [],
      HOJE,
    );
    expect(r.disponivel).toBe(2481_00 + 5819_00);
  });

  it("upcoming charges are 30 days: neither the past nor the whole of next month", () => {
    const r = resumirMes(
      [
        // recurring charge that returns within the window
        tx({
          kind: "expense",
          amount_cents: 1400_00,
          repeat_period: "monthly",
          repeat_next: "2026-10-01",
          category: "home",
        }),
        // recurring charge that only returns after the window
        tx({
          kind: "expense",
          amount_cents: 999_00,
          repeat_period: "annual",
          repeat_next: "2027-01-05",
          category: "other",
        }),
      ],
      [conta()],
      [
        assinatura({ amount_cents: 21_90, next_charge: "2026-09-15" }), // included
        assinatura({ amount_cents: 14_90, next_charge: "2026-09-05" }), // already passed
        assinatura({ amount_cents: 99_00, next_charge: "2026-11-02" }), // too far
        assinatura({ amount_cents: 50_00, next_charge: "2026-09-16", active: false }), // cancelada
      ],
      HOJE,
    );
    expect(r.proximas).toBe(21_90 + 1400_00);
    expect(r.proximasPorMoeda).toEqual({ BRL: 21_90 + 1400_00 });
  });

  it("keeps upcoming charges separate when subscriptions have different currencies", () => {
    const r = resumirMes(
      [],
      [conta()],
      [
        assinatura({ amount_cents: 1000, currency: "BRL", next_charge: "2026-09-15" }),
        assinatura({ amount_cents: 2500, currency: "USD", next_charge: "2026-09-16" }),
      ],
      HOJE,
      "BRL",
    );
    expect(r.proximasPorMoeda).toEqual({ BRL: 1000, USD: 2500 });
    expect(r.proximas).toBe(1000);
  });

  it("separates charged, partial payment and remaining in the selected month", () => {
    const aluguel = assinatura({
      id: "aluguel",
      charge_kind: "bill",
      name: "Aluguel",
      amount_cents: 300_00,
      next_charge: "2026-09-20",
    });
    const r = resumirMes(
      [
        tx({ amount_cents: 100_00, subscription_id: aluguel.id, occurred_on: "2026-09-12", category: "home" }),
        tx({ amount_cents: 90_00, occurred_on: "2026-09-12" }),
      ],
      [conta()],
      [aluguel],
      HOJE,
      "BRL",
      "2026-09",
    );
    expect(r.cobrado).toBe(300_00);
    expect(r.pago).toBe(100_00);
    expect(r.restante).toBe(200_00);
    expect(r.gastou).toBe(190_00);
  });

  it("confirms a charge with no account or expense and preserves the history after the due date advances", () => {
    const assinaturaPaga = assinatura({
      amount_cents: 300_00,
      next_charge: "2026-10-20",
      paid_charges: [{ charge_on: "2026-09-20", paid_on: "2026-09-18", amount_cents: 300_00 }],
    });
    const setembro = resumirMes([], [], [assinaturaPaga], HOJE, "BRL", "2026-09");
    const outubro = resumirMes([], [], [assinaturaPaga], HOJE, "BRL", "2026-10");
    expect(setembro).toMatchObject({ cobrado: 300_00, pago: 300_00, restante: 0, gastou: 0 });
    expect(outubro).toMatchObject({ cobrado: 300_00, pago: 0, restante: 300_00, gastou: 0 });
  });

  it("deducts a partial confirmation without creating a transaction", () => {
    const r = resumirMes(
      [],
      [],
      [
        assinatura({
          amount_cents: 300_00,
          next_charge: "2026-09-20",
          paid_charges: [{ charge_on: "2026-09-20", paid_on: "2026-09-18", amount_cents: 100_00 }],
        }),
      ],
      HOJE,
      "BRL",
      "2026-09",
    );
    expect(r).toMatchObject({ cobrado: 300_00, pago: 100_00, restante: 200_00, gastou: 0 });
  });

  it("accepts the subscription from the cache that predates the payments column", () => {
    const legado = {
      ...assinatura({ amount_cents: 90_00, next_charge: "2026-09-20" }),
      paid_charges: undefined,
    } as unknown as Subscription;
    expect(resumirMes([], [], [legado], HOJE, "BRL", "2026-09")).toMatchObject({
      cobrado: 90_00,
      pago: 0,
      restante: 90_00,
    });
  });

  it("uses the selected month instead of a rolling thirty-day window", () => {
    const setembro = resumirMes(
      [],
      [conta()],
      [
        assinatura({ amount_cents: 100_00, next_charge: "2026-09-30" }),
        assinatura({ amount_cents: 200_00, next_charge: "2026-10-01" }),
      ],
      HOJE,
      "BRL",
      "2026-09",
    );
    expect(setembro.cobrado).toBe(100_00);
    expect(setembro.restante).toBe(100_00);
  });

  it("the bar compares categories with each other, and the largest is the scale: there is no goal", () => {
    const r = resumirMes(
      [
        tx({ amount_cents: 1400_00, category: "home" }),
        tx({ amount_cents: 700_00, category: "food" }),
        tx({ amount_cents: 80_00, category: "food" }),
        tx({ amount_cents: 100_00, category: null }),
      ],
      [conta()],
      [],
      HOJE,
    );
    expect(r.porCategoria.map((f) => [f.category, f.cents])).toEqual([
      ["home", 1400_00],
      ["food", 780_00],
      ["uncategorized", 100_00],
    ]);
    expect(r.porCategoria[0]!.share).toBe(1);
    expect(r.porCategoria[1]!.share).toBeCloseTo(780 / 1400, 5);
  });
});

describe("Finance · dates without time zone", () => {
  it("adding days does not slip a day", () => {
    expect(isoMais("2026-09-10", 30)).toBe("2026-10-10");
    expect(isoMais("2026-12-31", 1)).toBe("2027-01-01");
    // leap year: 2028 has a February 29
    expect(isoMais("2028-02-28", 1)).toBe("2028-02-29");
  });

  it("moving months rolls the year in both directions", () => {
    expect(mesMais("2026-12", 1)).toBe("2027-01");
    expect(mesMais("2026-01", -1)).toBe("2025-12");
    expect(mesMais("2026-09", 12)).toBe("2027-09");
  });

  it("the recurrence on the 31st falls on the last day of a short month, and does not spill into the next", () => {
    // A rent on the 31st in January must not become March 3rd: the date the screen would show would be in a month
    // the person did not choose.
    expect(proximaOcorrencia("2026-01-31", "monthly")).toBe("2026-02-28");
    expect(proximaOcorrencia("2026-03-31", "monthly")).toBe("2026-04-30");
    expect(proximaOcorrencia("2026-09-03", "monthly")).toBe("2026-10-03");
    expect(proximaOcorrencia("2026-09-03", "annual")).toBe("2027-09-03");
    expect(proximaOcorrencia("2026-09-03", "weekly")).toBe("2026-09-10");
  });
});
