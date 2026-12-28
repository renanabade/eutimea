import { Dexie } from "dexie";
import type { FinanceSyncDocument } from "../../../../shared/finance/sync";
import type { FinanceLocalChange } from "./model";
import type { QueuedChange } from "./store";
import { FinanceLocalError } from "./transport";
import { FINANCE_VAULT, financeLocalNamespace } from "./vault";

export const FINANCE_RECOVERY_PURPOSE = "recovery-only-not-for-import-or-send" as const;
export interface FinanceRecoveryReview {
  operation: QueuedChange;
  canonical: FinanceSyncDocument | null;
  intended: FinanceSyncDocument | null;
  subsequent: QueuedChange[];
  /** Opaque digest of the canonical versions and entire pending queue. */
  token: string;
}
export type FinanceRecoveryResolution = { token: string } & (
  { choice: "server" } | { choice: "local"; replacement?: FinanceLocalChange }
);
export interface FinanceRecoveryArchive {
  operation: QueuedChange;
  canonical: FinanceSyncDocument | null;
  choice: "server" | "local";
  at: string;
  replacementOperationId: string | null;
}
export interface FinanceRecoveryBackup {
  format: "eutimea-finance-recovery-v1";
  purpose: typeof FINANCE_RECOVERY_PURPOSE;
  namespace: string;
  exportedAt: string;
  canonical: FinanceSyncDocument[];
  pending: QueuedChange[];
  archive: FinanceRecoveryArchive[];
}
export interface FinanceCiphertextBackup {
  format: "eutimea-finance-ciphertext-v1";
  purpose: typeof FINANCE_RECOVERY_PURPOSE;
  namespace: string;
  exportedAt: string;
  /** Binary values are { encoding: 'base64', value: string }; contains no CryptoKey. */
  tables: { name: string; rows: unknown[] }[];
}

// Only known rejections from the F5A domain qualify, including persisted F5B queues.
// In particular idempotency_conflict is NOT evidence of a rejected prior effect.
const rejectedRules = new Set([
  "not_found",
  "limit_reached",
  "last_book",
  "account_not_found",
  "invalid_transfer",
  "nothing_to_update",
  "subscription_book_conflict",
  "invalid_sync_operation",
  "resource_id_unavailable",
]);
export function canRecoverFinanceOperation(entry: QueuedChange): boolean {
  return (
    entry.receiptVersion === null &&
    !!entry.problem &&
    (entry.problem === "conflict" ||
      rejectedRules.has(entry.problem) ||
      (entry.problem === "recovery_dependency" && entry.wire === null))
  );
}

/** Standalone rescue: works with a lost key or locked gate. It neither authenticates,
 * decrypts, creates a database nor includes another namespace/the key vault. */
export async function exportFinanceLocalCiphertext(options: {
  userId: string;
  deviceId: string;
}): Promise<FinanceCiphertextBackup> {
  const name = await financeLocalNamespace(options.userId, options.deviceId);
  return navigator.locks.request(`${name}:local`, async () => {
    if (!(await Dexie.exists(name))) throw new FinanceLocalError("missing_local_state");
    const db = await new Dexie(name).open();
    try {
      const tables = await db.transaction("r", db.tables, () =>
        Promise.all(db.tables.map(async (table) => ({ name: table.name, rows: await table.toArray() }))),
      );
      const portable = JSON.parse(
        JSON.stringify(tables, (_, value) => {
          if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
            const bytes =
              value instanceof ArrayBuffer
                ? new Uint8Array(value)
                : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
            let binary = "";
            for (const byte of bytes) binary += String.fromCharCode(byte);
            return { encoding: "base64", value: btoa(binary) };
          }
          return value;
        }),
      ) as FinanceCiphertextBackup["tables"];
      return {
        format: "eutimea-finance-ciphertext-v1",
        purpose: FINANCE_RECOVERY_PURPOSE,
        namespace: name,
        exportedAt: new Date().toISOString(),
        tables: portable,
      };
    } finally {
      db.close();
    }
  });
}

/** Logout must revoke existing handles even if the device key cannot be loaded. */
export async function lockFinanceLocal(options: { userId: string; deviceId: string }): Promise<void> {
  const name = await financeLocalNamespace(options.userId, options.deviceId);
  await navigator.locks.request(`${name}:local`, async () => {
    if (!(await Dexie.exists(name))) return;
    const db = await new Dexie(name).open();
    try {
      const meta = db.table("meta"),
        gate = (await meta.get("gate")) as { epoch: number } | undefined;
      await meta.put({ id: "gate", locked: true, epoch: (gate?.epoch ?? 0) + 1 });
    } finally {
      db.close();
    }
  });
}

/** Call only after the server confirms explicit account deletion. Removes this
 * device namespace (including archive/session) and its key, never other accounts.
 * Safe to retry with a missing database/key. A blocked IDB delete rejects; the
 * browser may finish that delete after the blocking connection eventually closes. */
export async function deleteFinanceLocal(options: { userId: string; deviceId: string }): Promise<void> {
  const name = await financeLocalNamespace(options.userId, options.deviceId);
  await navigator.locks.request(`${name}:local`, async () => {
    if (await Dexie.exists(name)) {
      const db = await new Dexie(name).open();
      try {
        const meta = db.table("meta"),
          gate = (await meta.get("gate")) as { epoch: number } | undefined;
        await meta.put({ id: "gate", locked: true, epoch: (gate?.epoch ?? 0) + 1 });
        await new Promise<void>((resolve, reject) => {
          db.on("blocked", () => {
            reject(new FinanceLocalError("local_delete_blocked"));
            return false;
          });
          void db.delete().then(resolve, reject);
        });
      } finally {
        db.close();
      }
    }
    if (await Dexie.exists(FINANCE_VAULT)) {
      const vault = await new Dexie(FINANCE_VAULT).open();
      try {
        await vault.table("keys").delete(name);
      } finally {
        vault.close();
      }
    }
  });
  // versionchange closes handles and aborts their network request. Waiting for
  // sync BEFORE deleting would prevent that cancellation; waiting while holding
  // local would deadlock acknowledgements which still need to check the gate.
  await navigator.locks.request(`${name}:sync`, async () => {});
}
