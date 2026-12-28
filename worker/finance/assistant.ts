// Chat adapter: the same schemas, operations, access and encryption used by the interface.
import type { z } from "zod";
import { financeCapabilitySchemas as schemas, financeCapabilityMetadata } from "./assistantCatalog";
import { FinanceError, requireFinanceFull, type FinanceContext } from "./access";
import { recordedFinanceMutation } from "./writes";
import { listBooks, createBook, updateBook, deleteBook } from "./books";
import { createAccount, updateAccount, deleteAccount, getAccount } from "./accounts";
import { createTransaction, updateTransaction, deleteTransaction } from "./transactions";
import { listSubscriptions, createSubscription, updateSubscription, deleteSubscription } from "./subscriptions";
import { getOverview } from "./queries";
import { resumirMes } from "../../shared/finance/calculations";
import { chargeInMonth, monthView, shiftMonth } from "../../shared/finance/month";
import {
  cashAccountCreate,
  cashAccountId,
  chargePaidPatch,
  planExpense,
  statementPatch,
} from "../../shared/finance/operations";
import type { Overview } from "../../shared/finance/contracts";

/**
 * Off-card account of the book; created once, without its own receipt, so that a repeated request reuses it instead
 * of creating another.
 */
async function cashAccount(ctx: FinanceContext, overview: Overview): Promise<string> {
  const existing = cashAccountId(overview.accounts, overview.book.id);
  if (existing) return existing;
  const user = await ctx.env.DB.prepare("SELECT locale FROM users WHERE id = ?1")
    .bind(ctx.userId)
    .first<{ locale: string | null }>();
  return (await createAccount({ env: ctx.env, userId: ctx.userId }, cashAccountCreate(overview.book.id, user?.locale)))
    .id;
}

type Name = keyof typeof schemas;
type Handlers = {
  [K in Name]: (ctx: FinanceContext, args: z.infer<(typeof schemas)[K]>, today: string) => Promise<unknown>;
};
const handlers = {
  finance_list_books: async (ctx) => ({ books: await listBooks(ctx) }),
  finance_list_subscriptions: async (ctx) => ({ subscriptions: await listSubscriptions(ctx) }),
  finance_get_overview: async (ctx, args, today) => {
    const overview = await getOverview(ctx, args);
    const offset = args.offset ?? 0;
    const limit = args.limit ?? 50;
    const total = overview.transactions.length;
    // The summary uses the FULL month before trimming the model's response. Subscriptions in another currency
    // remain visible, but are not added to the book currency.
    const summary = resumirMes(
      overview.transactions,
      overview.accounts,
      overview.subscriptions.filter((sub) => sub.currency === overview.book.currency),
      today,
    );
    // The same calculation as the screen: a statement's period can start up to two months earlier.
    const neighbors = await Promise.all(
      [1, 2].map((n) => getOverview(ctx, { book: args.book, month: shiftMonth(args.month, -n) })),
    );
    const view = monthView({
      month: args.month,
      today,
      currency: overview.book.currency,
      accounts: overview.accounts,
      subscriptions: overview.subscriptions,
      transactions: [...overview.transactions, ...neighbors.flatMap((o) => o.transactions)],
    });
    const month = {
      total_cents: view.total_cents,
      paid_cents: view.paid_cents,
      due_cents: view.due_cents,
      recurring_monthly_cents: view.recurring_monthly_cents,
      card_statements: view.statements.map((s) => ({
        account_id: s.card.id,
        name: s.card.name,
        due_on: s.due_on,
        amount_cents: s.amount_cents,
        computed_cents: s.computed_cents,
        informed_cents: s.informed_cents,
        paid_on: s.paid_on,
      })),
      charges: [...view.recurring, ...view.oneOff].map((l) => ({
        subscription_id: l.sub.id,
        name: l.sub.name,
        on: l.on,
        amount_cents: l.amount_cents,
        status: l.status,
        card_id: l.card_id,
      })),
    };
    return {
      ...overview,
      summary,
      month,
      transactions: overview.transactions.slice(offset, offset + limit),
      transaction_count: total,
      offset,
      next_offset: offset + limit < total ? offset + limit : null,
      scope: {
        transactions: "full_month_totals_with_paged_records",
        balances: "all_history",
        currency: overview.book.currency,
      },
    };
  },
  finance_create_book: (ctx, args) => createBook(ctx, args),
  finance_update_book: (ctx, { id, ...args }) => updateBook(ctx, id, args),
  finance_delete_book: async (ctx, { id }) => {
    await deleteBook(ctx, id);
    return { id, deleted: true };
  },
  finance_create_account: (ctx, args) => createAccount(ctx, args),
  finance_update_account: (ctx, { id, ...args }) => updateAccount(ctx, id, args),
  finance_delete_account: async (ctx, { id }) => {
    await deleteAccount(ctx, id);
    return { id, deleted: true };
  },
  finance_create_transaction: (ctx, args) => createTransaction(ctx, args),
  finance_update_transaction: (ctx, { id, ...args }) => updateTransaction(ctx, id, args),
  finance_delete_transaction: async (ctx, { id }) => {
    await deleteTransaction(ctx, id);
    return { id, deleted: true };
  },
  finance_create_subscription: (ctx, args) => createSubscription(ctx, args),
  finance_update_subscription: (ctx, { id, ...args }) => updateSubscription(ctx, id, args),
  finance_delete_subscription: async (ctx, { id }) => {
    await deleteSubscription(ctx, id);
    return { id, deleted: true };
  },
  finance_log_expense: async (ctx, args) => {
    const overview = await getOverview(ctx, { book: args.book });
    if (args.card_id && !overview.accounts.some((a) => a.id === args.card_id && a.kind === "card"))
      throw new FinanceError("account_not_found");
    const plan = planExpense({
      book_id: overview.book.id,
      amount_cents: args.amount_cents,
      occurred_on: args.occurred_on,
      card_id: args.card_id ?? null,
      installments: args.installments,
      party: args.party,
      category: args.category ?? null,
      note: args.note ?? null,
      currency: overview.book.currency,
      fallbackName: args.party,
    });
    if (plan.kind === "installments") return { installments: await createSubscription(ctx, plan.subscription) };
    const account_id = plan.transaction.account_id ?? (await cashAccount(ctx, overview));
    return { transaction: await createTransaction(ctx, { ...plan.transaction, account_id }) };
  },
  finance_log_income: async (ctx, args) => {
    const overview = await getOverview(ctx, { book: args.book });
    return createTransaction(ctx, {
      book_id: overview.book.id,
      kind: "income",
      amount_cents: args.amount_cents,
      occurred_on: args.occurred_on,
      account_id: await cashAccount(ctx, overview),
      party: args.party ?? null,
      note: args.note ?? null,
    });
  },
  finance_mark_charge_paid: async (ctx, args, today) => {
    const sub = (await listSubscriptions(ctx)).find((s) => s.id === args.subscription_id);
    if (!sub) throw new FinanceError("not_found");
    const charge = chargeInMonth(sub, args.month);
    if (args.paid && !charge) throw new FinanceError("not_found");
    return updateSubscription(
      ctx,
      sub.id,
      chargePaidPatch(sub, args.month, charge?.on ?? null, today, args.paid, args.amount_cents),
    );
  },
  finance_set_card_statement: async (ctx, args, today) => {
    const card = await getAccount(ctx, args.account_id);
    if (card.kind !== "card") throw new FinanceError("account_not_found");
    if (args.amount_cents === undefined && args.paid === undefined) throw new FinanceError("nothing_to_update");
    return updateAccount(
      ctx,
      card.id,
      statementPatch(card, args.month, {
        ...(args.amount_cents !== undefined ? { amount_cents: args.amount_cents } : {}),
        ...(args.paid !== undefined ? { paid_on: args.paid ? (args.paid_on ?? today) : null } : {}),
      }),
    );
  },
} satisfies Handlers;

export function isFinanceCapability(name: string): name is Name {
  return Object.hasOwn(schemas, name);
}

export async function executeFinanceCapability<K extends Name>(
  name: K,
  raw: unknown,
  context: FinanceContext,
  key: string,
  today: string,
): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  const parsed = schemas[name].safeParse(raw);
  if (!parsed.success) return { ok: false, error: "invalid_tool_arguments" };
  const ctx: FinanceContext = { env: context.env, userId: context.userId };
  try {
    await requireFinanceFull(ctx); // The Assistant has no Finance preview. Including before delivering an old receipt.
    if (financeCapabilityMetadata[name].mutates) {
      // All finance arguments are flat; property order does not change the effect.
      const canonical = JSON.stringify(
        Object.fromEntries(Object.entries(parsed.data).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
      );
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
      const inputHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
      ctx.mutation = { key, tool: name, inputHash };
      const id = await recordedFinanceMutation(ctx);
      if (id) return { ok: true, data: { id, duplicate: true } };
    }
    try {
      const handler: Handlers[K] = handlers[name];
      return { ok: true, data: await handler(ctx, parsed.data as z.infer<(typeof schemas)[K]>, today) };
    } catch (error) {
      // Another call may have won between the read and the batch. The losing batch rolled back; even if the winner
      // already deleted the resource, the receipt is the source of the result.
      const id = await recordedFinanceMutation(ctx);
      if (id) return { ok: true, data: { id, duplicate: true } };
      throw error;
    }
  } catch (error) {
    if (error instanceof FinanceError) return { ok: false, error: error.code };
    throw error;
  }
}
