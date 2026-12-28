import type { TaskSyncDocument } from "../../../../shared/tasks/sync";
import type { PendingTaskChange } from "./store";

export interface TaskRecoveryReview {
  operation: PendingTaskChange;
  canonical: TaskSyncDocument | null;
  intended: TaskSyncDocument | null;
  subsequent: PendingTaskChange[];
  /** Ties the decision to the encrypted queue and to the canonical versions shown. */
  token: string;
}

export type TaskRecoveryResolution = { token: string; choice: "canonical" | "local" };

const rejected = new Set(["not_found", "not_tasks", "invalid_sync_operation", "resource_id_unavailable"]);

export function canRecoverTaskOperation(entry: PendingTaskChange): boolean {
  return (
    entry.receiptVersion === null &&
    !!entry.problem &&
    (entry.problem === "conflict" ||
      rejected.has(entry.problem) ||
      (entry.problem === "recovery_dependency" && entry.wire === null))
  );
}
