// Input schemas and canonical responses of Finance.
import { z } from "zod";
import { patchSchema } from "../patchSchema";
import { CURRENCY_CODES } from "../currency";
import { isoDateStr } from "../dateSchema";

export { CURRENCY_CODES, currencySchema } from "../currency";
export type { Currency } from "../currency";

// Categories are product keys; names supplied by the person remain data.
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

// The period says whether the charge is one-off, weekly, monthly or yearly.
export const FINANCE_PERIODS = ["one_time", "weekly", "monthly", "annual"] as const;
export type FinancePeriod = (typeof FINANCE_PERIODS)[number];
export const FINANCE_CHARGE_KINDS = ["bill", "subscription"] as const;
export type FinanceChargeKind = (typeof FINANCE_CHARGE_KINDS)[number];

/** Integer cents, capped at 1 million in the currency. */
const centsSchema = z.number().int().min(0).max(100_000_000);

export const createSubscriptionSchema = z.object({
  name: z.string().min(1).max(120),
  amount_cents: z.number().int().min(0).max(100_000_000), // integer cents; cap of 1 million
  currency: z.enum(CURRENCY_CODES),
  period: z.enum(FINANCE_PERIODS),
  // Absent preserves older clients; the canonical operation adopts "subscription".
  charge_kind: z.enum(FINANCE_CHARGE_KINDS).optional(),
  // The charge date may be unknown.
  next_charge: isoDateStr.nullable().optional(),
  // Card nickname; never the full number, CVV or expiry.
  card_label: z.string().max(60).nullable().optional(),
  note: z.string().max(400).nullable().optional(),
  active: z.boolean().optional(),
  // Optional links preserve old subscriptions, adopted into the default book.
  book_id: z.string().uuid().nullable().optional(),
  account_id: z.string().uuid().nullable().optional(),
  category: z.enum(FINANCE_CATEGORIES).nullable().optional(),
  paid_charges: z
    .array(z.object({ charge_on: isoDateStr, paid_on: isoDateStr, amount_cents: centsSchema }))
    .max(240)
    .optional(),
  // Last charge of a recurring one (installments, contract with an end). Absent preserves older clients.
  ends_on: isoDateStr.nullable().optional(),
  // Total of an installment purchase: amount_cents is the installment and the last takes the leftover cents.
  total_cents: centsSchema.nullable().optional(),
});
export type CreateSubscription = z.infer<typeof createSubscriptionSchema>;

export const updateSubscriptionSchema = patchSchema(createSubscriptionSchema);
export type UpdateSubscription = z.infer<typeof updateSubscriptionSchema>;

export const FINANCE_ACCOUNT_KINDS = ["checking", "savings", "cash", "card"] as const;
export type FinanceAccountKind = (typeof FINANCE_ACCOUNT_KINDS)[number];

/** A transfer moves money; it is neither expense nor income. */
export const FINANCE_TX_KINDS = ["expense", "income", "transfer"] as const;
export type FinanceTxKind = (typeof FINANCE_TX_KINDS)[number];

/** Period of the recurring charge; it does not materialize future entries. */
export const FINANCE_REPEATS = ["weekly", "monthly", "annual"] as const;
export type FinanceRepeat = (typeof FINANCE_REPEATS)[number];

const dayOfMonthSchema = z.number().int().min(1).max(31).nullable().optional();

/**
 * A card month's statement: amount entered by the person (null uses the sum of entries) and payment
 *  date. Paying does not change the amount.
 */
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

// Changing the display currency does not convert stored values.
export const updateBookSchema = patchSchema(createBookSchema);
export type UpdateBook = z.infer<typeof updateBookSchema>;

export const createAccountSchema = z.object({
  book_id: z.string().uuid(),
  kind: z.enum(FINANCE_ACCOUNT_KINDS),
  name: z.string().min(1).max(60),
  institution: z.string().max(60).nullable().optional(),
  // Only the last four digits; never the full number, CVV or expiry.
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
  // Absent preserves older clients; the canonical operation adopts [].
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
  dest_account_id: z.string().uuid().nullable().optional(), // required for transfers (worker)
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
  /** Empty identifies the default book, whose name is translated by the screen. */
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
  /** Statements entered or paid, by due month. */
  statements: StatementEntry[];
  /** account: money available today. card: null. */
  balance_cents: number | null;
  /** card: open statement. account: null. */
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
  /** History of confirmations, without creating an outflow or changing the balance by itself. */
  paid_charges: Array<{ charge_on: string; paid_on: string; amount_cents: number }>;
  /** Last charge; null = no end. */
  ends_on?: string | null;
  /** Total of the installment purchase; null = ordinary recurring charge. */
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
