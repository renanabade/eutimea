// Contrato HTTP de Finanças. Regras, acesso e persistência vivem em worker/finance.
import { Hono, type Context } from "hono";
import { zValidator } from "../lib/validator";
import {
  createAccountSchema,
  createBookSchema,
  createSubscriptionSchema,
  createTransactionSchema,
  updateAccountSchema,
  updateBookSchema,
  updateSubscriptionSchema,
  updateTransactionSchema,
} from "../../shared/finance/contracts";
import type { AppBindings } from "../env";
import { FinanceError, type FinanceContext, type FinanceErrorCode } from "../finance/access";
import { listBooks, createBook, updateBook, deleteBook, livroPadrao } from "../finance/books";
import { createAccount, updateAccount, deleteAccount } from "../finance/accounts";
import { createTransaction, updateTransaction, deleteTransaction } from "../finance/transactions";
import {
  listSubscriptions,
  createSubscription,
  updateSubscription,
  deleteSubscription,
} from "../finance/subscriptions";
import { getOverview } from "../finance/queries";
import {
  financeSyncOperationSchema,
  financeSyncPullSchema,
  financeSyncSnapshotSchema,
} from "../../shared/finance/sync";
import { applyFinanceOperation, pullFinance, snapshotFinance } from "../finance/sync";
import { budgetsSchema } from "../../shared/finance/budget";
import { readBudgets, saveBudgets } from "../finance/budgets";

export type { Book, Account, Transaction, Subscription } from "../../shared/finance/contracts";

export const financeRoutes = new Hono<AppBindings>();

const errorStatus = {
  premium_required: 402,
  not_found: 404,
  limit_reached: 422,
  last_book: 422,
  account_not_found: 422,
  invalid_transfer: 422,
  invalid_charge_payment: 422,
  nothing_to_update: 400,
  idempotency_conflict: 409,
  subscription_book_conflict: 422,
  invalid_sync_operation: 400,
  invalid_cursor: 400,
  reset_required: 410,
  snapshot_changed: 409,
  resource_id_unavailable: 409,
  account_mismatch: 409,
  // 422: a operação fica para revisão na fila offline, em vez de travar o envio como um 402.
  preview_limit: 422,
} as const satisfies Record<FinanceErrorCode, number>;

financeRoutes.onError((error, c) => {
  if (error instanceof FinanceError) {
    return c.json({ error: error.code, ...error.details }, errorStatus[error.code]);
  }
  // Cifra indisponível e falhas inesperadas mantêm o tratamento global do Worker.
  throw error;
});

function context(c: Context<AppBindings>): FinanceContext {
  return { env: c.env, userId: c.var.userId };
}

// O dispositivo identifica a conta esperada; a sessão continua sendo a autoridade.
// Uma troca de login entre /auth/me e o envio não pode escrever na conta nova.
financeRoutes.use("*", async (c, next) => {
  const expected = c.req.header("X-Finance-Account");
  if (expected && expected !== c.var.userId) throw new FinanceError("account_mismatch");
  await next();
});

// GET nunca cria nada. O livro padrão vira linha na PRIMEIRA ESCRITA: toda rota que grava (e o
// push do sync) o materializa antes, com o mesmo id que as leituras já devolviam.
const FINANCE_READS = new Set(["/sync/pull", "/sync/snapshot"]);
financeRoutes.use("*", async (c, next) => {
  const path = new URL(c.req.url).pathname.replace(/^.*\/finance/, "");
  if (c.req.method !== "GET" && c.req.method !== "HEAD" && !FINANCE_READS.has(path)) await livroPadrao(context(c));
  await next();
});

financeRoutes.post("/sync/pull", zValidator("json", financeSyncPullSchema), async (c) => {
  return c.json(await pullFinance(context(c), c.req.valid("json")));
});

financeRoutes.post("/sync/push", zValidator("json", financeSyncOperationSchema), async (c) => {
  return c.json(await applyFinanceOperation(context(c), c.req.valid("json")));
});

financeRoutes.post("/sync/snapshot", zValidator("json", financeSyncSnapshotSchema), async (c) => {
  return c.json(await snapshotFinance(context(c), c.req.valid("json")));
});

financeRoutes.get("/books", async (c) => {
  return c.json({ books: await listBooks(context(c)) });
});

financeRoutes.post("/books", zValidator("json", createBookSchema), async (c) => {
  return c.json({ book: await createBook(context(c), c.req.valid("json")) }, 201);
});

financeRoutes.patch("/books/:id", zValidator("json", updateBookSchema), async (c) => {
  return c.json({ book: await updateBook(context(c), c.req.param("id"), c.req.valid("json")) });
});

// Orçamento por categoria: fora do documento do livro na sincronização (clientes antigos).
financeRoutes.get("/books/:id/budgets", async (c) => {
  return c.json({ budgets: await readBudgets(context(c), c.req.param("id")) });
});

financeRoutes.put("/books/:id/budgets", zValidator("json", budgetsSchema), async (c) => {
  return c.json({ budgets: await saveBudgets(context(c), c.req.param("id"), c.req.valid("json").budgets) });
});

financeRoutes.delete("/books/:id", async (c) => {
  await deleteBook(context(c), c.req.param("id"));
  return c.json({ deleted: true });
});

financeRoutes.post("/accounts", zValidator("json", createAccountSchema), async (c) => {
  return c.json({ account: await createAccount(context(c), c.req.valid("json")) }, 201);
});

financeRoutes.patch("/accounts/:id", zValidator("json", updateAccountSchema), async (c) => {
  return c.json({ account: await updateAccount(context(c), c.req.param("id"), c.req.valid("json")) });
});

financeRoutes.delete("/accounts/:id", async (c) => {
  await deleteAccount(context(c), c.req.param("id"));
  return c.json({ deleted: true });
});

financeRoutes.post("/transactions", zValidator("json", createTransactionSchema), async (c) => {
  return c.json({ transaction: await createTransaction(context(c), c.req.valid("json")) }, 201);
});

financeRoutes.patch("/transactions/:id", zValidator("json", updateTransactionSchema), async (c) => {
  return c.json({ transaction: await updateTransaction(context(c), c.req.param("id"), c.req.valid("json")) });
});

financeRoutes.delete("/transactions/:id", async (c) => {
  await deleteTransaction(context(c), c.req.param("id"));
  return c.json({ deleted: true });
});

financeRoutes.get("/overview", async (c) => {
  return c.json(await getOverview(context(c), { book: c.req.query("book"), month: c.req.query("month") }));
});

financeRoutes.get("/subscriptions", async (c) => {
  return c.json({ subscriptions: await listSubscriptions(context(c)) });
});

financeRoutes.post("/subscriptions", zValidator("json", createSubscriptionSchema), async (c) => {
  return c.json({ subscription: await createSubscription(context(c), c.req.valid("json")) }, 201);
});

financeRoutes.patch("/subscriptions/:id", zValidator("json", updateSubscriptionSchema), async (c) => {
  return c.json({ subscription: await updateSubscription(context(c), c.req.param("id"), c.req.valid("json")) });
});

financeRoutes.delete("/subscriptions/:id", async (c) => {
  await deleteSubscription(context(c), c.req.param("id"));
  return c.json({ deleted: true });
});
