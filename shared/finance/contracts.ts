// Schemas de entrada e respostas canônicas do Financeiro.
import { z } from "zod";
import { patchSchema } from "../patchSchema";
import { CURRENCY_CODES } from "../currency";
import { isoDateStr } from "../dateSchema";

export { CURRENCY_CODES, currencySchema } from "../currency";
export type { Currency } from "../currency";

// Categorias são chaves do produto; nomes fornecidos pela pessoa continuam sendo dados.
export const FINANCE_CATEGORIES = [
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
] as const;
export type FinanceCategory = (typeof FINANCE_CATEGORIES)[number];

// O período informa se a cobrança é única, semanal, mensal ou anual.
export const FINANCE_PERIODS = ["one_time", "weekly", "monthly", "annual"] as const;
export type FinancePeriod = (typeof FINANCE_PERIODS)[number];
export const FINANCE_CHARGE_KINDS = ["bill", "subscription"] as const;
export type FinanceChargeKind = (typeof FINANCE_CHARGE_KINDS)[number];

/** Centavos inteiros, com teto de 1 milhão na moeda. */
const centsSchema = z.number().int().min(0).max(100_000_000);

export const createSubscriptionSchema = z.object({
  name: z.string().min(1).max(120),
  amount_cents: z.number().int().min(0).max(100_000_000), // centavos inteiros; teto de 1 milhão
  currency: z.enum(CURRENCY_CODES),
  period: z.enum(FINANCE_PERIODS),
  // Ausente preserva clientes anteriores; a operação canônica adota "subscription".
  charge_kind: z.enum(FINANCE_CHARGE_KINDS).optional(),
  // A data de cobrança pode ser desconhecida.
  next_charge: isoDateStr.nullable().optional(),
  // Apelido do cartão; nunca número completo, CVV ou validade.
  card_label: z.string().max(60).nullable().optional(),
  note: z.string().max(400).nullable().optional(),
  active: z.boolean().optional(),
  // Vínculos opcionais preservam assinaturas antigas, adotadas no livro padrão.
  book_id: z.string().uuid().nullable().optional(),
  account_id: z.string().uuid().nullable().optional(),
  category: z.enum(FINANCE_CATEGORIES).nullable().optional(),
  paid_charges: z
    .array(z.object({ charge_on: isoDateStr, paid_on: isoDateStr, amount_cents: centsSchema }))
    .max(240)
    .optional(),
  // Última cobrança de uma recorrente (parcelas, contrato com fim). Ausente preserva clientes anteriores.
  ends_on: isoDateStr.nullable().optional(),
  // Total de uma compra parcelada: amount_cents é a parcela e a última leva os centavos que sobram.
  total_cents: centsSchema.nullable().optional(),
});
export type CreateSubscription = z.infer<typeof createSubscriptionSchema>;

export const updateSubscriptionSchema = patchSchema(createSubscriptionSchema);
export type UpdateSubscription = z.infer<typeof updateSubscriptionSchema>;

export const FINANCE_ACCOUNT_KINDS = ["checking", "savings", "cash", "card"] as const;
export type FinanceAccountKind = (typeof FINANCE_ACCOUNT_KINDS)[number];

/** Transferência move dinheiro; não é gasto nem receita. */
export const FINANCE_TX_KINDS = ["expense", "income", "transfer"] as const;
export type FinanceTxKind = (typeof FINANCE_TX_KINDS)[number];

/** Período da movimentação recorrente; não materializa lançamentos futuros. */
export const FINANCE_REPEATS = ["weekly", "monthly", "annual"] as const;
export type FinanceRepeat = (typeof FINANCE_REPEATS)[number];

const dayOfMonthSchema = z.number().int().min(1).max(31).nullable().optional();

/** Fatura de um mês do cartão: valor informado pela pessoa (null usa a soma lançada) e data do
 *  pagamento. Pagar não altera o valor. */
export const statementEntrySchema = z
  .object({
    month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
    amount_cents: centsSchema.nullable(),
    paid_on: isoDateStr.nullable(),
  })
  .strict();
export type StatementEntry = z.infer<typeof statementEntrySchema>;

export const createBookSchema = z.object({
  name: z.string().min(1).max(60),
  currency: z.enum(CURRENCY_CODES),
});
export type CreateBook = z.infer<typeof createBookSchema>;

// Alterar a moeda de exibição não converte os valores gravados.
export const updateBookSchema = patchSchema(createBookSchema);
export type UpdateBook = z.infer<typeof updateBookSchema>;

export const createAccountSchema = z.object({
  book_id: z.string().uuid(),
  kind: z.enum(FINANCE_ACCOUNT_KINDS),
  name: z.string().min(1).max(60),
  institution: z.string().max(60).nullable().optional(),
  // Somente os quatro últimos dígitos; nunca número completo, CVV ou validade.
  last4: z
    .string()
    .regex(/^\d{4}$/)
    .nullable()
    .optional(),
  opening_cents: z.number().int().min(-100_000_000).max(100_000_000).optional(),
  limit_cents: centsSchema.nullable().optional(),
  closing_day: dayOfMonthSchema,
  due_day: dayOfMonthSchema,
  pay_from_id: z.string().uuid().nullable().optional(),
  color: z
    .string()
    .regex(/^[1-6]$/)
    .nullable()
    .optional(),
  archived: z.boolean().optional(),
  // Ausente preserva clientes anteriores; a operação canônica adota [].
  statements: z.array(statementEntrySchema).max(240).optional(),
});
export type CreateAccount = z.infer<typeof createAccountSchema>;

export const updateAccountSchema = patchSchema(createAccountSchema.omit({ book_id: true }));
export type UpdateAccount = z.infer<typeof updateAccountSchema>;

export const createTransactionSchema = z.object({
  book_id: z.string().uuid(),
  kind: z.enum(FINANCE_TX_KINDS),
  amount_cents: centsSchema,
  occurred_on: isoDateStr,
  account_id: z.string().uuid(),
  dest_account_id: z.string().uuid().nullable().optional(), // exigido em transferência (worker)
  category: z.enum(FINANCE_CATEGORIES).nullable().optional(),
  party: z.string().max(120).nullable().optional(),
  note: z.string().max(400).nullable().optional(),
  repeat_period: z.enum(FINANCE_REPEATS).nullable().optional(),
  repeat_next: isoDateStr.nullable().optional(),
  subscription_id: z.string().uuid().nullable().optional(),
});
export type CreateTransaction = z.infer<typeof createTransactionSchema>;

export const updateTransactionSchema = patchSchema(createTransactionSchema.omit({ book_id: true }));
export type UpdateTransaction = z.infer<typeof updateTransactionSchema>;

export interface Book {
  id: string;
  /** Vazio identifica o livro padrão, cujo nome é traduzido pela tela. */
  name: string;
  currency: string;
  is_default: boolean;
  position: number;
}

export interface Account {
  id: string;
  book_id: string;
  kind: FinanceAccountKind;
  name: string;
  institution: string | null;
  last4: string | null;
  opening_cents: number;
  limit_cents: number | null;
  closing_day: number | null;
  due_day: number | null;
  pay_from_id: string | null;
  color: string | null;
  archived: boolean;
  /** Faturas informadas ou pagas, por mês de vencimento. */
  statements: StatementEntry[];
  /** conta: dinheiro disponível hoje. cartão: null. */
  balance_cents: number | null;
  /** cartão: fatura em aberto. conta: null. */
  invoice_cents: number | null;
}

export interface Transaction {
  id: string;
  book_id: string;
  kind: FinanceTxKind;
  amount_cents: number;
  occurred_on: string;
  account_id: string;
  dest_account_id: string | null;
  category: FinanceCategory | null;
  party: string | null;
  note: string | null;
  repeat_period: FinanceRepeat | null;
  repeat_next: string | null;
  subscription_id: string | null;
}

export interface Subscription {
  id: string;
  name: string;
  amount_cents: number;
  currency: string;
  period: FinancePeriod;
  charge_kind?: FinanceChargeKind;
  next_charge: string | null;
  card_label: string | null;
  note: string | null;
  active: boolean;
  book_id: string | null;
  account_id: string | null;
  category: FinanceCategory | null;
  /** Histórico de confirmações, sem criar saída nem alterar saldo por si só. */
  paid_charges: Array<{ charge_on: string; paid_on: string; amount_cents: number }>;
  /** Última cobrança; null = sem fim. */
  ends_on?: string | null;
  /** Total da compra parcelada; null = recorrente comum. */
  total_cents?: number | null;
  created_at: string;
}

export interface Overview {
  books: Book[];
  book: Book;
  accounts: Account[];
  transactions: Transaction[];
  subscriptions: Subscription[];
  month: string | null;
}
