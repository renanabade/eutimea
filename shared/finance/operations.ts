// Finance domain operations used alike by the screen (local queue + sync) and by the Assistant
// (Worker). They compute what to write; writing is still done by each resource's operation.

import type {
  Account,
  CreateAccount,
  CreateSubscription,
  CreateTransaction,
  FinanceCategory,
  StatementEntry,
  Subscription,
  UpdateSubscription,
} from "./contracts";
import { installmentAmounts, installmentEnd, togglePaidCharge, withStatement } from "./month";

export const MAX_INSTALLMENTS = 48;

/** Account used for off-card expenses and income: the first active account that is not a card. */
export function cashAccountId(
  accounts: Pick<Account, "id" | "kind" | "archived" | "book_id">[],
  bookId: string,
): string | null {
  return accounts.find((a) => a.book_id === bookId && a.kind !== "card" && !a.archived)?.id ?? null;
}

// Stored name of the implicit account. It is stored as data (in the creator's language), so it lives
// here and not in i18n: the screen and the Assistant must create exactly the same account.
const CASH_ACCOUNT_NAME: Record<string, string> = {
  pt: "Pix, débito e dinheiro",
  en: "Debit, transfer and cash",
  es: "Débito, transferencia y efectivo",
  de: "Girokarte, Überweisung und Bargeld",
  fr: "Débit, virement et espèces",
  it: "Bancomat, bonifico e contanti",
};

export function cashAccountName(locale: string | null | undefined): string {
  return CASH_ACCOUNT_NAME[(locale ?? "pt").slice(0, 2).toLowerCase()] ?? CASH_ACCOUNT_NAME.pt!;
}

/** Creation of the implicit off-card expense account. */
export function cashAccountCreate(bookId: string, locale: string | null | undefined): CreateAccount {
  return { book_id: bookId, kind: "cash", name: cashAccountName(locale), color: "2" };
}

export interface ExpenseInput {
  book_id: string;
  amount_cents: number;
  occurred_on: string;
  /** Card used; null = Pix, debit or cash. */
  card_id: string | null;
  /** Card installments (1 = in full). amount_cents is always the total of the purchase. */
  installments?: number;
  party?: string | null;
  category?: FinanceCategory | null;
  note?: string | null;
  currency: string;
  /** Name of the installment purchase when the person did not describe it (translated by the caller). */
  fallbackName: string;
}

export type ExpensePlan =
  | { kind: "installments"; subscription: CreateSubscription }
  | { kind: "transaction"; transaction: Omit<CreateTransaction, "account_id"> & { account_id: string | null } };

/**
 * Expense: paid in full becomes an entry (without card, in the implicit account); in card installments it becomes a
 *  monthly charge on the card that ends by itself at the last installment.
 */
export function planExpense(input: ExpenseInput): ExpensePlan {
  const parcelas = Math.max(1, Math.min(MAX_INSTALLMENTS, Math.trunc(input.installments ?? 1)));
  if (input.card_id && parcelas > 1) {
    return {
      kind: "installments",
      subscription: {
        book_id: input.book_id,
        name: (input.party?.trim() || input.fallbackName).slice(0, 120),
        amount_cents: installmentAmounts(input.amount_cents, parcelas).each,
        total_cents: input.amount_cents,
        currency: input.currency as CreateSubscription["currency"],
        period: "monthly",
        charge_kind: "subscription",
        next_charge: input.occurred_on,
        ends_on: installmentEnd(input.occurred_on, parcelas),
        account_id: input.card_id,
        category: input.category ?? null,
        note: input.note ?? null,
      },
    };
  }
  return {
    kind: "transaction",
    transaction: {
      book_id: input.book_id,
      kind: "expense",
      amount_cents: input.amount_cents,
      occurred_on: input.occurred_on,
      account_id: input.card_id,
      dest_account_id: null,
      category: input.category ?? null,
      party: input.party?.trim() || null,
      note: input.note?.trim() || null,
      repeat_period: null,
      repeat_next: null,
      subscription_id: null,
    },
  };
}

/** Check (or uncheck) the charge as paid in the month, with the month's amount when it differs. */
export function chargePaidPatch(
  sub: Subscription,
  month: string,
  on: string | null,
  today: string,
  paid: boolean,
  amount?: number,
): UpdateSubscription {
  return { paid_charges: togglePaidCharge(sub, month, on, today, paid, amount) };
}

/** Entered amount and/or payment of the month's statement. Preserves the other months. */
export function statementPatch(
  card: Pick<Account, "statements">,
  month: string,
  patch: Partial<Omit<StatementEntry, "month">>,
): { statements: StatementEntry[] } {
  return { statements: withStatement(card, month, patch) };
}
