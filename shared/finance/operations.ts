// Operações de domínio do Financeiro usadas igualmente pela tela (fila local + sync) e pela
// Assistente (Worker). Calculam o que gravar; quem grava continua sendo a operação de cada recurso.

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

/** Conta usada para gastos e entradas fora do cartão: a primeira conta ativa que não é cartão. */
export function cashAccountId(
  accounts: Pick<Account, "id" | "kind" | "archived" | "book_id">[],
  bookId: string,
): string | null {
  return accounts.find((a) => a.book_id === bookId && a.kind !== "card" && !a.archived)?.id ?? null;
}

// Nome gravado da conta implícita. Fica gravado como dado (no idioma de quem criou), por isso mora
// aqui e não no i18n: a tela e a Assistente precisam criar exatamente a mesma conta.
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

/** Criação da conta implícita de gastos fora do cartão. */
export function cashAccountCreate(bookId: string, locale: string | null | undefined): CreateAccount {
  return { book_id: bookId, kind: "cash", name: cashAccountName(locale), color: "2" };
}

export interface ExpenseInput {
  book_id: string;
  amount_cents: number;
  occurred_on: string;
  /** Cartão usado; null = Pix, débito ou dinheiro. */
  card_id: string | null;
  /** Parcelas no cartão (1 = à vista). amount_cents é sempre o total da compra. */
  installments?: number;
  party?: string | null;
  category?: FinanceCategory | null;
  note?: string | null;
  currency: string;
  /** Nome da compra parcelada quando a pessoa não descreveu (traduzido por quem chama). */
  fallbackName: string;
}

export type ExpensePlan =
  | { kind: "installments"; subscription: CreateSubscription }
  | { kind: "transaction"; transaction: Omit<CreateTransaction, "account_id"> & { account_id: string | null } };

/** Gasto: à vista vira lançamento (sem cartão, na conta implícita); parcelado no cartão vira uma
 *  cobrança mensal no cartão que termina sozinha na última parcela. */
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

/** Marcar (ou desmarcar) a cobrança como paga no mês, com o valor do mês quando difere. */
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

/** Valor informado e/ou pagamento da fatura do mês. Preserva os outros meses. */
export function statementPatch(
  card: Pick<Account, "statements">,
  month: string,
  patch: Partial<Omit<StatementEntry, "month">>,
): { statements: StatementEntry[] } {
  return { statements: withStatement(card, month, patch) };
}
