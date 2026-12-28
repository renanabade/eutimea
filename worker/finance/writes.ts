import { FinanceError, type FinanceContext, type FinanceErrorCode } from "./access";
import type { FinanceSyncResource } from "../../shared/finance/sync";

/** The validated device ID goes in BEFORE encryption; it does not change existing IDs/AAD. */
export function financeCreateId(ctx: FinanceContext, resource: FinanceSyncResource): string {
  if (!ctx.sync) return crypto.randomUUID();
  if (ctx.sync.resource !== resource || ctx.sync.baseVersion !== null) throw new FinanceError("invalid_sync_operation");
  return ctx.sync.id;
}

export async function recordedFinanceMutation(ctx: FinanceContext): Promise<string | null> {
  if (!ctx.mutation) return null;
  const { key, tool, inputHash } = ctx.mutation;
  const row = await ctx.env.DB.prepare(
    "SELECT resource_id, input_hash FROM assistant_mutations WHERE user_id=?1 AND idempotency_key=?2 AND tool_name=?3",
  )
    .bind(ctx.userId, key, tool)
    .first<{ resource_id: string; input_hash: string | null }>();
  if (!row) return null;
  if (row.input_hash !== inputHash) throw new FinanceError("idempotency_conflict");
  return row.resource_id;
}

/** The single receipt and all changes share the same commit/rollback, including under concurrency. */
export async function commitFinanceWrite(
  ctx: FinanceContext,
  resource: FinanceSyncResource,
  id: string,
  statements: D1PreparedStatement[],
  unchangedError: FinanceErrorCode = "not_found",
): Promise<D1Result[]> {
  const receipt = ctx.mutation;
  const sync = ctx.sync;
  if (!statements.length || (sync && (sync.resource !== resource || sync.id !== id || receipt)))
    throw new FinanceError("invalid_sync_operation");
  const reservation = sync
    ? [
        ctx.env.DB.prepare(
          `INSERT INTO finance_sync_receipts(user_id,operation_id,resource,id,input_hash,base_version)
     VALUES(?1,?2,?3,?4,?5,?6)`,
        ).bind(ctx.userId, sync.operationId, resource, id, sync.inputHash, sync.baseVersion),
      ]
    : [];
  let results: D1Result[];
  try {
    results = await ctx.env.DB.batch([
      ...reservation,
      ...statements,
      ...(receipt
        ? [
            ctx.env.DB.prepare(
              "INSERT INTO assistant_mutations (user_id,idempotency_key,tool_name,resource_id,input_hash) SELECT ?1,?2,?3,?4,?5 WHERE changes() > 0",
            ).bind(ctx.userId, receipt.key, receipt.tool, id, receipt.inputHash),
          ]
        : []),
      ...(sync
        ? [
            ctx.env.DB.prepare(
              `UPDATE finance_sync_receipts SET version=CASE WHEN changes()>0 THEN COALESCE((SELECT version FROM finance_sync_versions
         WHERE user_id=?1 AND resource=?2 AND id=?3),0) ELSE 0 END
       WHERE user_id=?1 AND operation_id=?4`,
            ).bind(ctx.userId, resource, id, sync.operationId),
          ]
        : []),
    ]);
  } catch (error) {
    if (error instanceof Error && error.message.includes("finance_sync_effect_required"))
      throw new FinanceError(unchangedError);
    throw error;
  }
  // The last statement must change the main resource. Do not confirm a target deleted between validation and the
  // batch. Earlier cleanups must use the same condition as the target.
  const effects = results.slice(reservation.length, reservation.length + statements.length);
  if (effects[statements.length - 1]?.meta.changes === 0) throw new FinanceError(unchangedError);
  return effects;
}
