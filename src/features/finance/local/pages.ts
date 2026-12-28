import {
  financeSyncDocumentSchema,
  type FinanceSyncPage,
  type FinanceSyncOperation,
  type FinanceSyncSnapshotPage,
} from "../../../../shared/finance/sync";
import { FinanceLocalError, type FinanceSyncTransport } from "./transport";

export function validateFinancePage(page: FinanceSyncPage, requested: { after: number; until?: number }) {
  if (
    !page ||
    !Array.isArray(page.documents) ||
    typeof page.has_more !== "boolean" ||
    !Number.isSafeInteger(page.after) ||
    !Number.isSafeInteger(page.until) ||
    page.after < requested.after ||
    page.after > page.until ||
    (requested.until !== undefined && page.until !== requested.until) ||
    (!page.has_more && page.after !== page.until) ||
    (page.has_more && (!page.documents.length || page.after === requested.after))
  )
    throw new FinanceLocalError("invalid_pull_response");
  if ((page.caught_up !== undefined && typeof page.caught_up !== "boolean") || (page.caught_up && page.has_more)) {
    throw new FinanceLocalError("invalid_pull_response");
  }
  let previous = requested.after;
  for (const doc of page.documents) {
    if (!financeSyncDocumentSchema.safeParse(doc).success || doc.version <= previous || doc.version > page.after) {
      throw new FinanceLocalError("invalid_pull_response");
    }
    previous = doc.version;
  }
  if (page.has_more && page.after !== previous) throw new FinanceLocalError("invalid_pull_response");
}

export const financePageCaughtUp = (page: FinanceSyncPage) =>
  !page.has_more && (page.caught_up === true || (page.caught_up === undefined && page.documents.length === 0));

function receipts(page: FinanceSyncSnapshotPage, operations: FinanceSyncOperation[]) {
  const invalid = () => {
    throw new FinanceLocalError("invalid_snapshot_response");
  };
  if (!Array.isArray(page.receipts) || page.receipts.length !== operations.length) return invalid();
  const found = new Map(page.receipts.map((item) => [item?.operation_id, item]));
  if (found.size !== operations.length) return invalid();
  return operations.map((op) => {
    const item = found.get(op.operation_id);
    if (!item) return invalid();
    const result = item.result;
    if (
      result !== null &&
      (!result ||
        result.status !== "applied" ||
        result.operation_id !== op.operation_id ||
        result.id !== op.id ||
        result.resource !== op.type.split(".")[0] ||
        result.duplicate !== true ||
        !Number.isSafeInteger(result.version) ||
        result.version <= (op.base_version ?? 0) ||
        result.version > page.until)
    )
      return invalid();
    return item;
  });
}

/** Stage a bounded, consistent snapshot without changing local storage or sending
 * writes. A changing account restarts at most twice; another account may keep writing. */
export async function readFinanceSnapshot(
  transport: FinanceSyncTransport,
  operations: FinanceSyncOperation[],
  signal: AbortSignal,
) {
  if (operations.length > 50) throw new FinanceLocalError("snapshot_operation_limit");
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      let after = 0,
        fence: { until: number; revision: number } | undefined;
      let confirmed: FinanceSyncSnapshotPage["receipts"] | undefined;
      const documents: FinanceSyncPage["documents"] = [],
        keys = new Set<string>();
      let scope: string | undefined;
      for (let count = 0; count < 100; count++) {
        const page = await transport.snapshot({ after, fence, limit: 100, operations }, signal);
        validateFinancePage(page, { after, until: fence?.until });
        if (
          !Number.isSafeInteger(page.revision) ||
          page.revision < 0 ||
          page.revision > page.until ||
          (fence && page.revision !== fence.revision) ||
          page.documents.length > 100
        )
          throw new FinanceLocalError("invalid_snapshot_response");
        const next = receipts(page, operations);
        if (confirmed && JSON.stringify(confirmed) !== JSON.stringify(next))
          throw new FinanceLocalError("invalid_snapshot_response");
        confirmed = next;
        // The plan cannot change midway through the pages: restarts like a changed revision.
        if (count > 0 && page.scope !== scope) throw new FinanceLocalError("snapshot_changed");
        scope = page.scope;
        for (const doc of page.documents) {
          const key = `${doc.resource}:${doc.id}`;
          if (doc.deleted || doc.version > page.revision || keys.has(key))
            throw new FinanceLocalError("invalid_snapshot_response");
          keys.add(key);
          documents.push(doc);
        }
        if (!page.has_more) return { documents, receipts: confirmed, until: page.until, scope };
        after = page.after;
        fence = { until: page.until, revision: page.revision };
      }
      throw new FinanceLocalError("sync_page_limit");
    } catch (e) {
      if (!(e instanceof FinanceLocalError) || e.code !== "snapshot_changed" || attempt === 2) throw e;
    }
  }
  throw new FinanceLocalError("snapshot_changed");
}
