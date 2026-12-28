import type { WritingSyncDocument } from "../../../../shared/writing/sync";
import type { PendingWritingChange } from "./store";

export interface WritingRecoveryReview {
  operation: PendingWritingChange;
  canonical: WritingSyncDocument | null;
  intended: WritingSyncDocument | null;
  subsequent: PendingWritingChange[];
  token: string;
}

export type WritingRecoveryResolution = {
  token: string;
  choice: "canonical" | "local";
};

const rejected = new Set(["not_found", "invalid_sync_operation", "resource_id_unavailable"]);

export function canRecoverWritingOperation(entry: PendingWritingChange): boolean {
  return (
    entry.receiptVersion === null &&
    !!entry.problem &&
    (entry.problem === "conflict" ||
      rejected.has(entry.problem) ||
      (entry.problem === "recovery_dependency" && entry.wire === null))
  );
}
