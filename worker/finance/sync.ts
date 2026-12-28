// Protocolo financeiro: paginação por versão e aplicação pelas operações existentes.
import type { z } from "zod";
import {
  financeSyncPullSchema,
  type FinanceSyncDocument,
  type FinanceSyncOperation,
  type FinanceSyncPage,
  type FinanceSyncResource,
  type FinanceSyncResult,
  type FinanceSyncSnapshotRequest,
  type FinanceSyncSnapshotPage,
} from "../../shared/finance/sync";
import { FinanceError, requireFinance, type FinanceContext } from "./access";
import { bookParaCliente, createBook, updateBook, deleteBook, type BookRow } from "./books";
import { accParaCliente, createAccount, updateAccount, deleteAccount, type AccRow } from "./accounts";
import { txParaCliente, createTransaction, updateTransaction, deleteTransaction, type TxRow } from "./transactions";
import {
  subParaCliente,
  createSubscription,
  updateSubscription,
  deleteSubscription,
  type SubRow,
} from "./subscriptions";

interface VersionRow {
  resource: FinanceSyncResource;
  id: string;
  version: number;
  deleted: number;
  payload: string;
}
interface Receipt {
  resource: FinanceSyncResource;
  id: string;
  version: number | null;
  input_hash: string;
}
interface SnapshotClock {
  version: number;
  retained_from: number;
  revision: number;
}
interface SnapshotReceipt extends Receipt {
  operation_id: string;
}

async function operationHash(op: FinanceSyncOperation): Promise<string> {
  // Todos os inputs financeiros são planos. Ordem de propriedades não muda a intenção.
  const data =
    "data" in op ? Object.fromEntries(Object.entries(op.data).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : null;
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify([op.type, op.id, op.base_version, data])),
  );
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function receiptResult(
  row: Receipt | undefined | null,
  op: FinanceSyncOperation,
  inputHash: string,
  duplicate: boolean,
): Extract<FinanceSyncResult, { status: "applied" }> | null {
  if (!row) return null;
  if (row.input_hash !== inputHash || row.resource !== op.type.split(".")[0] || row.id !== op.id) {
    throw new FinanceError("idempotency_conflict");
  }
  if (row.version === null) throw new Error("finance_sync_incomplete_receipt");
  return {
    status: "applied",
    operation_id: op.operation_id,
    resource: row.resource,
    id: row.id,
    version: row.version,
    duplicate,
  };
}

// Versão e conteúdo pertencem à mesma leitura SQL. Não consultar linhas separadamente
// depois de avançar o cursor: outra gravação poderia misturar versões e conteúdo.
const documentsSql = `SELECT v.resource,v.id,v.version,v.deleted,
  CASE v.resource
    WHEN 'book' THEN json_object('id',b.id,'user_id',b.user_id,'name',b.name,'name_enc',b.name_enc,'enc',b.enc,'currency',b.currency,'is_default',b.is_default,'position',b.position,'created_at',b.created_at,'updated_at',b.updated_at)
    WHEN 'account' THEN json_object('id',a.id,'user_id',a.user_id,'book_id',a.book_id,'name',a.name,'name_enc',a.name_enc,'institution',a.institution,'institution_enc',a.institution_enc,'enc',a.enc,'kind',a.kind,'last4',a.last4,'opening_cents',a.opening_cents,'limit_cents',a.limit_cents,'closing_day',a.closing_day,'due_day',a.due_day,'pay_from_id',a.pay_from_id,'color',a.color,'archived',a.archived,'statements',json(a.statements),'position',a.position,'created_at',a.created_at,'updated_at',a.updated_at)
    WHEN 'transaction' THEN json_object('id',t.id,'user_id',t.user_id,'book_id',t.book_id,'party',t.party,'party_enc',t.party_enc,'note',t.note,'note_enc',t.note_enc,'enc',t.enc,'kind',t.kind,'amount_cents',t.amount_cents,'occurred_on',t.occurred_on,'account_id',t.account_id,'dest_account_id',t.dest_account_id,'category',t.category,'repeat_period',t.repeat_period,'repeat_next',t.repeat_next,'subscription_id',t.subscription_id,'created_at',t.created_at,'updated_at',t.updated_at)
    WHEN 'subscription' THEN json_object('id',s.id,'user_id',s.user_id,'name',s.name,'name_enc',s.name_enc,'card_label',s.card_label,'card_label_enc',s.card_label_enc,'note',s.note,'note_enc',s.note_enc,'enc',s.enc,'amount_cents',s.amount_cents,'currency',s.currency,'period',s.period,'charge_kind',s.charge_kind,'next_charge',s.next_charge,'active',s.active,'book_id',s.book_id,'account_id',s.account_id,'category',s.category,'paid_charges',json(s.paid_charges),'ends_on',s.ends_on,'total_cents',s.total_cents,'created_at',s.created_at,'updated_at',s.updated_at)
  END AS payload
  FROM finance_sync_versions v
  LEFT JOIN finance_books b ON v.resource='book' AND v.deleted=0 AND b.id=v.id AND b.user_id=v.user_id
  LEFT JOIN finance_accounts a ON v.resource='account' AND v.deleted=0 AND a.id=v.id AND a.user_id=v.user_id
  LEFT JOIN finance_transactions t ON v.resource='transaction' AND v.deleted=0 AND t.id=v.id AND t.user_id=v.user_id
  LEFT JOIN finance_subscriptions s ON v.resource='subscription' AND v.deleted=0 AND s.id=v.id AND s.user_id=v.user_id
  WHERE v.user_id=?1 AND `;

/** Prévia gratuita: só lançamentos do mês corrente; exclusões e os demais recursos passam sempre.
 *  `from` é o número do primeiro parâmetro livre da consulta. */
const previewFilter = (from: number) =>
  ` AND (v.deleted=1 OR v.resource<>'transaction' OR (t.occurred_on>=?${from} AND t.occurred_on<?${from + 1}))`;

async function document(ctx: FinanceContext, row: VersionRow): Promise<FinanceSyncDocument> {
  const identity = { id: row.id, version: row.version };
  if (row.deleted) return { ...identity, resource: row.resource, deleted: true, data: null };
  const raw = JSON.parse(row.payload);
  if (raw.id !== row.id || raw.user_id !== ctx.userId) throw new Error("finance_sync_inconsistent_resource");
  switch (row.resource) {
    case "book":
      return {
        ...identity,
        resource: "book",
        deleted: false,
        data: { ...(await bookParaCliente(ctx.env.DB, ctx.env, raw as BookRow)), created_at: raw.created_at },
      };
    case "transaction":
      return {
        ...identity,
        resource: "transaction",
        deleted: false,
        data: { ...(await txParaCliente(ctx.env.DB, ctx.env, raw as TxRow)), created_at: raw.created_at },
      };
    case "subscription":
      return {
        ...identity,
        resource: "subscription",
        deleted: false,
        data: await subParaCliente(ctx.env.DB, ctx.env, raw as SubRow),
      };
    case "account": {
      const {
        balance_cents: _balance,
        invoice_cents: _invoice,
        ...data
      } = await accParaCliente(ctx.env.DB, ctx.env, raw as AccRow, new Map());
      return {
        ...identity,
        resource: "account",
        deleted: false,
        data: { ...data, position: raw.position, created_at: raw.created_at },
      };
    }
  }
}

async function currentDocument(ctx: FinanceContext, resource: FinanceSyncResource, id: string) {
  const row = await ctx.env.DB.prepare(documentsSql + "v.resource=?2 AND v.id=?3")
    .bind(ctx.userId, resource, id)
    .first<VersionRow>();
  return row ? document(ctx, row) : null;
}

export async function pullFinance(
  ctx: FinanceContext,
  query: z.infer<typeof financeSyncPullSchema>,
): Promise<FinanceSyncPage> {
  const access = await requireFinance(ctx);
  const window = access.premium ? "" : previewFilter(5);
  const [clockResult, rowsResult] = await ctx.env.DB.batch<{ version: number; retained_from: number } | VersionRow>([
    ctx.env.DB.prepare("SELECT version,retained_from FROM finance_sync_clock WHERE singleton=1"),
    ctx.env.DB.prepare(
      documentsSql +
        "v.version>?2 AND v.version<=coalesce(?3,(SELECT version FROM finance_sync_clock WHERE singleton=1))" +
        window +
        " ORDER BY v.version LIMIT ?4",
    ).bind(
      ctx.userId,
      query.after,
      query.until ?? null,
      query.limit + 1,
      ...(access.premium ? [] : [access.month.start, access.month.end]),
    ),
  ]);
  const clock = clockResult!.results[0] as { version: number; retained_from: number };
  const until = query.until ?? clock.version;
  if (query.after < clock.retained_from) throw new FinanceError("reset_required");
  if (query.after > until || until > clock.version) throw new FinanceError("invalid_cursor");
  const rows = rowsResult!.results as VersionRow[];
  const has_more = rows.length > query.limit;
  const page = rows.slice(0, query.limit);
  return {
    documents: await Promise.all(page.map((row) => document(ctx, row))),
    after: has_more ? page[page.length - 1]!.version : until,
    until,
    has_more,
    ...(query.with_watermark ? { caught_up: !has_more && until === clock.version } : {}),
    scope: access.scope,
  };
}

/** Leitura apenas: ausência de recibo nunca executa nem altera a identidade da operação. */
export async function snapshotFinance(
  ctx: FinanceContext,
  query: FinanceSyncSnapshotRequest,
): Promise<FinanceSyncSnapshotPage> {
  const access = await requireFinance(ctx);
  const window = access.premium ? "" : previewFilter(4);
  if (query.after > 0 && !query.fence) throw new FinanceError("invalid_cursor");
  const hashes = await Promise.all(query.operations.map(operationHash));
  // Uma transação de leitura por página: relógio, revisão do dono, conteúdo e recibos
  // precisam observar o mesmo estado. Mudanças de outras contas não invalidam a janela.
  const [clockResult, documentsResult, receiptsResult] = await ctx.env.DB.batch<
    SnapshotClock | VersionRow | SnapshotReceipt
  >([
    ctx.env.DB.prepare(
      `SELECT version,retained_from,
      (SELECT coalesce(max(version),0) FROM finance_sync_versions WHERE user_id=?1) AS revision
      FROM finance_sync_clock WHERE singleton=1`,
    ).bind(ctx.userId),
    ctx.env.DB.prepare(documentsSql + "v.deleted=0 AND v.version>?2" + window + " ORDER BY v.version LIMIT ?3").bind(
      ctx.userId,
      query.after,
      query.limit + 1,
      ...(access.premium ? [] : [access.month.start, access.month.end]),
    ),
    ctx.env.DB.prepare(
      `SELECT operation_id,resource,id,version,input_hash FROM finance_sync_receipts
      WHERE user_id=?1 AND operation_id IN (SELECT value FROM json_each(?2))`,
    ).bind(ctx.userId, JSON.stringify(query.operations.map((op) => op.operation_id))),
  ]);
  const clock = clockResult!.results[0] as SnapshotClock | undefined;
  if (!clock) throw new Error("finance_sync_missing_clock");
  const until = query.fence?.until ?? clock.version;
  if (query.after > until || until > clock.version) throw new FinanceError("invalid_cursor");
  if (query.fence && (until < clock.retained_from || query.fence.revision !== clock.revision)) {
    throw new FinanceError("snapshot_changed");
  }
  if (clock.revision > until) throw new FinanceError("invalid_cursor");
  const rows = documentsResult!.results as VersionRow[];
  const receipts = new Map((receiptsResult!.results as SnapshotReceipt[]).map((row) => [row.operation_id, row]));
  const has_more = rows.length > query.limit;
  const page = rows.slice(0, query.limit);
  return {
    documents: await Promise.all(page.map((row) => document(ctx, row))),
    after: has_more ? page[page.length - 1]!.version : until,
    until,
    has_more,
    revision: clock.revision,
    scope: access.scope,
    // Recibos são permanentes neste protocolo, mesmo depois de excluir o recurso.
    receipts: query.operations.map((op, index) => ({
      operation_id: op.operation_id,
      result: receiptResult(receipts.get(op.operation_id), op, hashes[index]!, true),
    })),
  };
}

async function dispatch(ctx: FinanceContext, op: FinanceSyncOperation): Promise<void> {
  switch (op.type) {
    case "book.create":
      await createBook(ctx, op.data);
      break;
    case "book.update":
      await updateBook(ctx, op.id, op.data);
      break;
    case "book.delete":
      await deleteBook(ctx, op.id);
      break;
    case "account.create":
      await createAccount(ctx, op.data);
      break;
    case "account.update":
      await updateAccount(ctx, op.id, op.data);
      break;
    case "account.delete":
      await deleteAccount(ctx, op.id);
      break;
    case "transaction.create":
      await createTransaction(ctx, op.data);
      break;
    case "transaction.update":
      await updateTransaction(ctx, op.id, op.data);
      break;
    case "transaction.delete":
      await deleteTransaction(ctx, op.id);
      break;
    case "subscription.create":
      await createSubscription(ctx, op.data);
      break;
    case "subscription.update":
      await updateSubscription(ctx, op.id, op.data);
      break;
    case "subscription.delete":
      await deleteSubscription(ctx, op.id);
      break;
  }
}

/** Uma operação por request; o cliente ordena dependências e confirma cada recibo. */
export async function applyFinanceOperation(
  context: FinanceContext,
  op: FinanceSyncOperation,
): Promise<FinanceSyncResult> {
  const ctx: FinanceContext = { env: context.env, userId: context.userId };
  await requireFinance(ctx); // Inclusive para reenvio de um recibo já confirmado.
  const resource = op.type.split(".")[0] as FinanceSyncResource;
  const inputHash = await operationHash(op);
  const receipt = async (duplicate: boolean): Promise<FinanceSyncResult | null> => {
    const row = await ctx.env.DB.prepare(
      "SELECT resource,id,version,input_hash FROM finance_sync_receipts WHERE user_id=?1 AND operation_id=?2",
    )
      .bind(ctx.userId, op.operation_id)
      .first<Receipt>();
    return receiptResult(row, op, inputHash, duplicate);
  };
  const replay = await receipt(true);
  if (replay) return replay;
  const conflict = async (): Promise<FinanceSyncResult | null> => {
    const current = await currentDocument(ctx, resource, op.id);
    if ((current?.version ?? null) !== op.base_version || current?.deleted) {
      // Outro envio idêntico pode confirmar entre a consulta do recibo e a da versão.
      return (await receipt(true)) ?? { status: "conflict", operation_id: op.operation_id, current };
    }
    return null;
  };
  const before = await conflict();
  if (before) return before;
  ctx.sync = { operationId: op.operation_id, resource, id: op.id, baseVersion: op.base_version, inputHash };
  try {
    await dispatch(ctx, op);
  } catch (error) {
    const completed = await receipt(true);
    if (completed) return completed;
    const changed = await conflict();
    if (changed) return changed;
    // IDs são globais por tabela. Uma colisão não deve expor o registro de outro usuário.
    const table = {
      book: "finance_books",
      account: "finance_accounts",
      transaction: "finance_transactions",
      subscription: "finance_subscriptions",
    }[resource];
    if (
      op.base_version === null &&
      error instanceof Error &&
      error.message.includes(`UNIQUE constraint failed: ${table}.id`)
    ) {
      throw new FinanceError("resource_id_unavailable");
    }
    throw error;
  }
  const completed = await receipt(false);
  if (!completed) throw new Error("finance_sync_missing_receipt");
  return completed;
}
