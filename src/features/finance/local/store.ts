import { Dexie } from "dexie";
import {
  financeSyncDocumentSchema,
  financeSyncOperationSchema,
  type FinanceSyncDocument,
  type FinanceSyncOperation,
  type FinanceSyncPage,
  type FinanceSyncResource,
  type FinanceSyncResult,
} from "../../../../shared/finance/sync";
import { applyLocalChange, localOverview, resourceKey, type FinanceLocalChange } from "./model";
import { financeHttpTransport, FinanceLocalError, type FinanceSyncTransport } from "./transport";
import { financeLocalNamespace, openFinanceVault, type Envelope } from "./vault";
import { validateFinancePage, readFinanceSnapshot, financePageCaughtUp } from "./pages";
import {
  canRecoverFinanceOperation,
  FINANCE_RECOVERY_PURPOSE,
  type FinanceRecoveryReview,
  type FinanceRecoveryResolution,
  type FinanceRecoveryArchive,
  type FinanceRecoveryBackup,
} from "./recovery";

export type { FinanceLocalChange } from "./model";
export { FinanceLocalError } from "./transport";
export { exportFinanceLocalCiphertext, lockFinanceLocal, deleteFinanceLocal } from "./recovery";
export type {
  FinanceRecoveryReview,
  FinanceRecoveryResolution,
  FinanceRecoveryArchive,
  FinanceRecoveryBackup,
  FinanceCiphertextBackup,
} from "./recovery";

interface DocumentRow {
  key: string;
  value: Envelope;
}
interface QueueRow {
  sequence?: number;
  operationId: string;
  key: string;
  value: Envelope;
}
interface Gate {
  id: "gate";
  locked: boolean;
  epoch: number;
}
/** `scope`: window the replica mirrors ("full" or a month preview). Absent = "full". */
interface Checkpoint {
  id: "checkpoint";
  after: number;
  until?: number;
  ready: boolean;
  scope?: string;
}
interface EncryptedMeta {
  id: string;
  value: Envelope;
}
export interface QueuedChange {
  sequence?: number;
  operationId: string;
  change: FinanceLocalChange;
  before: FinanceSyncDocument | null;
  at: string;
  baseVersion: number | null;
  dependsOn: string | null;
  wire: FinanceSyncOperation | null;
  receiptVersion: number | null;
  problem: string | null;
  current?: FinanceSyncDocument | null;
}

const kind = (change: FinanceLocalChange) => change.type.split(".")[0] as FinanceSyncResource;
const keyOf = (change: FinanceLocalChange) => resourceKey(kind(change), change.id);
const same = (doc: FinanceSyncDocument, change: FinanceLocalChange) =>
  doc.resource === kind(change) && doc.id === change.id;

/** Private finance adapter. Network and encryption never hold an IndexedDB transaction. */
export async function openFinanceLocal(options: {
  userId: string;
  deviceId: string;
  unlock?: boolean;
  transport?: FinanceSyncTransport;
}) {
  if (!globalThis.indexedDB || !globalThis.navigator?.locks || !globalThis.crypto?.subtle)
    throw new FinanceLocalError("local_storage_unsupported");
  const transport = options.transport ?? financeHttpTransport(options.userId);
  const name = await financeLocalNamespace(options.userId, options.deviceId);
  const db = new Dexie(name);
  db.version(1).stores({ meta: "id", docs: "key", outbox: "++sequence,&operationId,key" });
  const docs = db.table<DocumentRow, string>("docs"),
    outbox = db.table<QueueRow, number>("outbox"),
    meta = db.table("meta");
  const exclusive = async <T>(fn: () => Promise<T>): Promise<T> => navigator.locks.request(`${name}:local`, fn);
  const controller = new AbortController();
  let closed = false,
    error: string | null = null,
    openedEpoch = 0;
  db.on("versionchange", () => {
    // Deletion/upgrade must release held sync and permanently invalidate this
    // handle. Dexie's default close permits auto-open, which could recreate a
    // deleted namespace from a stale callback.
    closed = true;
    controller.abort();
    db.close();
    return false;
  });
  const authenticate = async () => {
    if ((await transport.authenticate(controller.signal)) !== options.userId)
      throw new FinanceLocalError("account_mismatch");
  };
  let vault: Awaited<ReturnType<typeof openFinanceVault>>;
  try {
    await db.open();
    const initialGate = (await meta.get("gate")) as Gate | undefined;
    const authorized = !initialGate || options.unlock;
    if (authorized) await authenticate();
    await exclusive(async () => {
      const gate = (await meta.get("gate")) as Gate | undefined;
      if (gate && (initialGate ? gate.epoch !== initialGate.epoch : gate.locked)) throw new FinanceLocalError("locked");
      // Partial metadata loss must not silently restart the cursor over an existing replica.
      if (((await docs.count()) || (await outbox.count())) && (!gate || !(await meta.get("checkpoint")))) {
        throw new FinanceLocalError("missing_local_state");
      }
      if (gate?.locked && !options.unlock) throw new FinanceLocalError("locked");
      if (!gate && !authorized) throw new FinanceLocalError("missing_local_state");
      vault = await openFinanceVault(name, !!gate);
      openedEpoch = gate?.epoch ?? 0;
      if (!gate || options.unlock)
        await meta.put({ id: "gate", locked: false, epoch: gate?.epoch ?? 0 } satisfies Gate);
    });
  } catch (e) {
    db.close();
    throw e;
  }

  const check = async () => {
    if (closed) throw new FinanceLocalError("closed");
    const gate = (await meta.get("gate")) as Gate | undefined;
    if (!gate || gate.locked || gate.epoch !== openedEpoch) throw new FinanceLocalError("locked");
  };
  const local = <T>(fn: () => Promise<T>) =>
    exclusive(async () => {
      await check();
      return fn();
    });
  const checkpoint = async (): Promise<Checkpoint> =>
    (await meta.get("checkpoint")) ?? { id: "checkpoint", after: 0, ready: false };
  const masters = async () =>
    Promise.all((await docs.toArray()).map((row) => vault.decrypt<FinanceSyncDocument>(row.value, "docs", row.key)));
  const queue = async (): Promise<QueuedChange[]> =>
    Promise.all(
      (await outbox.orderBy("sequence").toArray()).map(async (row) => ({
        ...(await vault.decrypt<QueuedChange>(row.value, "outbox", row.operationId)),
        sequence: row.sequence,
      })),
    );
  const encoded = async (entry: QueuedChange): Promise<QueueRow> => ({
    sequence: entry.sequence,
    operationId: entry.operationId,
    key: keyOf(entry.change),
    value: await vault.encrypt(entry, "outbox", entry.operationId),
  });
  const projected = async () => {
    let documents = await masters();
    for (const entry of await queue())
      documents = applyLocalChange(documents, entry.change, entry.at, { validate: false, fallback: entry.before });
    return documents;
  };
  const archive = async (): Promise<FinanceRecoveryArchive[]> =>
    Promise.all(
      ((await meta.toArray()) as EncryptedMeta[])
        .filter((row) => row.id.startsWith("recovery:"))
        .map((row) => vault.decrypt<FinanceRecoveryArchive>(row.value, "meta", row.id)),
    );

  async function write(input: FinanceLocalChange) {
    return local(async () => {
      if (!(await checkpoint()).ready) throw new FinanceLocalError("initial_sync_required");
      const operationId = crypto.randomUUID();
      // The shared wire schema strips nothing: unknown fields and empty updates fail.
      const parsed = financeSyncOperationSchema.parse({
        ...input,
        operation_id: operationId,
        base_version: input.type.endsWith(".create") ? null : 1,
      });
      const { operation_id: _operation, base_version: _base, ...change } = parsed;
      const current = await projected(),
        at = new Date().toISOString().replace("T", " ").slice(0, 19);
      applyLocalChange(current, change, at); // Validate the local result before acknowledging storage.
      const entries = await queue(),
        before = current.find((doc) => same(doc, change)) ?? null;
      const previous = entries.filter((entry) => keyOf(entry.change) === keyOf(change)).at(-1);
      const master = (await masters()).find((doc) => same(doc, change));
      const entry: QueuedChange = {
        operationId,
        change,
        before,
        at,
        baseVersion: previous?.receiptVersion ?? master?.version ?? null,
        dependsOn: previous && previous.receiptVersion === null ? previous.operationId : null,
        wire: null,
        receiptVersion: null,
        problem: null,
      };
      const row = await encoded(entry);
      // The durable intent IS the local change. No success before this append commits.
      await db.transaction("rw", outbox, meta, async () => {
        await check();
        await outbox.add(row);
      });
      return { operation_id: operationId, id: change.id };
    });
  }

  async function receive(page: FinanceSyncPage, requested: Checkpoint) {
    validateFinancePage(page, requested);
    await local(async () => {
      const current = await masters(),
        changed: DocumentRow[] = [];
      for (const doc of page.documents) {
        const key = resourceKey(doc.resource, doc.id),
          old = current.find((value) => resourceKey(value.resource, value.id) === key);
        if (!old || doc.version > old.version) {
          changed.push({ key, value: await vault.encrypt(doc, "docs", key) });
          if (old) current.splice(current.indexOf(old), 1);
          current.push(doc);
        }
      }
      const confirmed = (await queue()).filter(
        (entry) =>
          entry.receiptVersion !== null &&
          current.some((doc) => same(doc, entry.change) && doc.version >= entry.receiptVersion!),
      );
      await db.transaction("rw", docs, outbox, meta, async () => {
        await check();
        await docs.bulkPut(changed);
        await outbox.bulkDelete(confirmed.map((entry) => entry.sequence!));
        await meta.put({
          id: "checkpoint",
          after: page.after,
          until: page.has_more ? page.until : undefined,
          ready: requested.ready || financePageCaughtUp(page),
          ...(requested.scope ? { scope: requested.scope } : {}),
        } satisfies Checkpoint);
      });
    });
  }

  async function pull() {
    // A transactional watermark avoids another empty pull after each confirmed
    // write. Keep following older windows, even if all their records moved away.
    for (let pages = 0; pages < 100; pages++) {
      const before = await local(checkpoint);
      const page = await transport.pull({ after: before.after, until: before.until, limit: 100 }, controller.signal);
      // The plan or the preview month changed: the cursor does not cover what entered or left the window. The
      // replica is rebuilt from the new window's snapshot, with the queue preserved.
      if ((page.scope ?? "full") !== (before.scope ?? "full")) {
        await restoreSnapshot();
        return;
      }
      await receive(page, before);
      if (financePageCaughtUp(page)) return;
    }
    throw new FinanceLocalError("sync_page_limit");
  }

  async function restoreSnapshot() {
    const operations = await local(async () => (await queue()).flatMap((entry) => (entry.wire ? [entry.wire] : [])));
    const snapshot = await readFinanceSnapshot(transport, operations, controller.signal);
    await local(async () => {
      const previous = await checkpoint();
      if (snapshot.until < Math.max(previous.after, previous.until ?? 0))
        throw new FinanceLocalError("invalid_snapshot_response");
      // Re-read after the network wait. Concurrent local edits are never replaced
      // by the queue captured when this recovery started.
      const entries = await queue(),
        confirmed = new Map(snapshot.receipts.map((item) => [item.operation_id, item.result]));
      const removed: number[] = [],
        changed: QueuedChange[] = [];
      for (const operation of operations) {
        const entry = entries.find((item) => item.operationId === operation.operation_id);
        const result = confirmed.get(operation.operation_id);
        if (
          !entry ||
          JSON.stringify(entry.wire) !== JSON.stringify(operation) ||
          (entry.receiptVersion !== null && (!result || entry.receiptVersion !== result.version))
        )
          throw new FinanceLocalError("invalid_snapshot_response");
        if (!result) continue; // Unknown is not rejected: keep the exact wire and its base.
        removed.push(entry.sequence!);
        for (const successor of entries.filter((item) => item.dependsOn === entry.operationId)) {
          if (successor.wire) throw new FinanceLocalError("recovery_unknown_dependency");
          successor.dependsOn = null;
          successor.baseVersion = result.version;
          changed.push(successor);
        }
      }
      const rows = await Promise.all(
        snapshot.documents.map(async (doc) => {
          const key = resourceKey(doc.resource, doc.id);
          return { key, value: await vault.encrypt(doc, "docs", key) };
        }),
      );
      const successors = await Promise.all(changed.map(encoded));
      await db.transaction("rw", docs, outbox, meta, async () => {
        await check();
        await docs.clear();
        await docs.bulkPut(rows);
        await outbox.bulkDelete(removed);
        await outbox.bulkPut(successors);
        await meta.put({
          id: "checkpoint",
          after: snapshot.until,
          ready: true,
          ...(snapshot.scope && snapshot.scope !== "full" ? { scope: snapshot.scope } : {}),
        } satisfies Checkpoint);
      });
      error = null;
    });
  }

  async function pullWithRecovery() {
    try {
      await pull();
    } catch (e) {
      if (!(e instanceof FinanceLocalError) || e.code !== "reset_required") throw e;
      await restoreSnapshot();
    }
  }

  async function prepare(): Promise<QueuedChange | null> {
    return local(async () => {
      const entry = (await queue())[0];
      if (!entry) return null;
      if (entry.problem) throw new FinanceLocalError(entry.problem);
      if (entry.receiptVersion !== null) throw new FinanceLocalError("awaiting_canonical_document");
      if (entry.dependsOn) throw new FinanceLocalError("pending_dependency");
      if (!entry.wire) {
        entry.wire = financeSyncOperationSchema.parse({
          ...entry.change,
          operation_id: entry.operationId,
          base_version: entry.baseVersion,
        });
        await outbox.put(await encoded(entry));
      }
      return entry;
    });
  }

  async function acknowledge(sent: QueuedChange, result: FinanceSyncResult) {
    if (!result || result.operation_id !== sent.operationId) throw new FinanceLocalError("invalid_push_response");
    if (result.status === "applied") {
      if (
        result.resource !== kind(sent.change) ||
        result.id !== sent.change.id ||
        !Number.isSafeInteger(result.version) ||
        result.version <= (sent.wire!.base_version ?? 0) ||
        typeof result.duplicate !== "boolean"
      )
        throw new FinanceLocalError("invalid_push_response");
    } else if (
      result.status !== "conflict" ||
      (result.current !== null &&
        (!financeSyncDocumentSchema.safeParse(result.current).success || !same(result.current, sent.change)))
    )
      throw new FinanceLocalError("invalid_push_response");
    await local(async () => {
      const entries = await queue(),
        entry = entries.find((item) => item.operationId === sent.operationId);
      if (!entry) throw new FinanceLocalError("missing_pending_operation");
      const changed = [entry];
      if (result.status === "applied") {
        entry.receiptVersion = result.version;
        for (const successor of entries.filter((item) => item.dependsOn === entry.operationId)) {
          successor.dependsOn = null;
          successor.baseVersion = result.version;
          changed.push(successor);
        }
      } else {
        entry.problem = "conflict";
        entry.current = result.current;
      }
      const rows = await Promise.all(changed.map(encoded));
      await db.transaction("rw", outbox, meta, async () => {
        await check();
        await outbox.bulkPut(rows);
      });
    });
    if (result.status === "conflict") throw new FinanceLocalError("conflict");
  }

  async function sync() {
    return navigator.locks.request(`${name}:sync`, async () => {
      await local(async () => {});
      error = null;
      try {
        await authenticate();
        if (!(await local(checkpoint)).ready) await transport.initialize(controller.signal);
        await pullWithRecovery(); // Verify auth/retention and recover acknowledgements before any new effect.
        for (let count = 0; count < 50; count++) {
          const entry = await prepare();
          if (!entry) return;
          try {
            await acknowledge(entry, await transport.push(entry.wire!, controller.signal));
          } catch (e) {
            if (
              e instanceof FinanceLocalError &&
              e.code !== "account_mismatch" &&
              [400, 404, 409, 422].includes(e.status ?? 0)
            ) {
              await local(async () => {
                const latest = (await queue()).find((item) => item.operationId === entry.operationId)!;
                latest.problem = e.code;
                await outbox.put(await encoded(latest));
              });
            }
            throw e;
          }
          await pullWithRecovery();
        }
      } catch (e) {
        error =
          e instanceof FinanceLocalError
            ? e.code
            : e instanceof DOMException && e.name === "AbortError"
              ? "cancelled"
              : "sync_unavailable";
        throw e;
      }
    });
  }

  const recoverable = (entries: QueuedChange[], operationId: string) => {
    const entry = entries.find((item) => item.operationId === operationId);
    if (!entry || !canRecoverFinanceOperation(entry)) throw new FinanceLocalError("recovery_not_rejected");
    // Resolve the blocking head first. Predecessors may still have unknown effects.
    if (entry !== entries[0]) throw new FinanceLocalError("pending_dependency");
    return entry;
  };
  async function recoveryReview(operationId: string): Promise<FinanceRecoveryReview> {
    const entries = await queue(),
      operation = recoverable(entries, operationId),
      canonical = await masters();
    const intended =
      applyLocalChange(operation.before ? [operation.before] : [], operation.change, operation.at, {
        validate: false,
        fallback: operation.before,
      }).find((doc) => same(doc, operation.change)) ?? null;
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(
        JSON.stringify([
          operationId,
          entries,
          canonical.map((doc) => [resourceKey(doc.resource, doc.id), doc.version]),
        ]),
      ),
    );
    return {
      operation,
      canonical: canonical.find((doc) => same(doc, operation.change)) ?? null,
      intended,
      subsequent: entries.slice(1),
      token: Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join(""),
    };
  }
  async function refreshRecovery(operationId: string) {
    await local(async () => {
      recoverable(await queue(), operationId);
    });
    await authenticate();
    await pullWithRecovery(); // No push, including when a pending wire has an unknown outcome.
  }
  async function reviewRecovery(operationId: string): Promise<FinanceRecoveryReview> {
    return navigator.locks.request(`${name}:sync`, async () => {
      await refreshRecovery(operationId);
      return local(() => recoveryReview(operationId));
    });
  }
  async function resolve(
    operationId: string,
    resolution: FinanceRecoveryResolution,
  ): Promise<{ operation_id: string | null }> {
    return navigator.locks.request(`${name}:sync`, async () => {
      await refreshRecovery(operationId);
      return local(async () => {
        const review = await recoveryReview(operationId);
        if (!resolution?.token || resolution.token !== review.token)
          throw new FinanceLocalError("stale_recovery_review");
        if (resolution.choice !== "server" && resolution.choice !== "local")
          throw new FinanceLocalError("invalid_recovery_choice");
        const selected = review.operation,
          remaining = review.subsequent;
        let state = await masters(),
          replacement: QueuedChange | null = null;
        if (resolution.choice === "local") {
          const input = resolution.replacement ?? selected.change,
            nextId = crypto.randomUUID();
          // A replacement edits this reviewed resource. Creating a different resource is
          // a separate explicit write, never an implicit resurrection or money duplicate.
          if (keyOf(input) !== keyOf(selected.change)) throw new FinanceLocalError("invalid_recovery_replacement");
          const {
            operation_id: _operation,
            base_version: _base,
            ...change
          } = financeSyncOperationSchema.parse({
            ...input,
            operation_id: nextId,
            base_version: input.type.endsWith(".create") ? null : review.canonical?.version,
          });
          state = applyLocalChange(state, change, selected.at);
          replacement = {
            sequence: selected.sequence,
            operationId: nextId,
            change,
            before: review.canonical,
            at: selected.at,
            baseVersion: change.type.endsWith(".create") ? null : review.canonical!.version,
            dependsOn: null,
            wire: null,
            receiptVersion: null,
            problem: null,
          };
        }
        for (const entry of remaining) {
          if (entry.dependsOn === selected.operationId) {
            if (entry.wire || entry.receiptVersion !== null) throw new FinanceLocalError("recovery_unknown_dependency");
            entry.dependsOn = replacement?.operationId ?? null;
            entry.baseVersion = review.canonical?.version ?? null;
          }
          // Never fix a missing resource/link by silently recreating it. Preserve the
          // later patch and its before-image, but require explicit review before sending.
          if (!entry.wire && entry.receiptVersion === null) {
            try {
              state = applyLocalChange(state, entry.change, entry.at);
            } catch {
              entry.problem = "recovery_dependency";
            }
          } else {
            state = applyLocalChange(state, entry.change, entry.at, { validate: false, fallback: entry.before });
          }
        }
        const archived: FinanceRecoveryArchive = {
          operation: selected,
          canonical: review.canonical,
          choice: resolution.choice,
          at: new Date().toISOString(),
          replacementOperationId: replacement?.operationId ?? null,
        };
        const archiveId = `recovery:${operationId}`,
          value = await vault.encrypt(archived, "meta", archiveId);
        const rows = await Promise.all((replacement ? [replacement, ...remaining] : remaining).map(encoded));
        await db.transaction("rw", outbox, meta, async () => {
          await check();
          await meta.add({ id: archiveId, value } satisfies EncryptedMeta);
          await outbox.delete(selected.sequence!);
          await outbox.bulkPut(rows);
        });
        error = null;
        return { operation_id: replacement?.operationId ?? null };
      });
    });
  }

  /** Refresh an intact cursor or atomically replace an expired replica. Never push. */
  async function recoverCursor(): Promise<void> {
    return navigator.locks.request(`${name}:sync`, async () => {
      await local(async () => {});
      await authenticate();
      await pullWithRecovery();
      error = null;
    });
  }

  async function exportBackup(): Promise<FinanceRecoveryBackup> {
    return local<FinanceRecoveryBackup>(async () => ({
      format: "eutimea-finance-recovery-v1",
      purpose: FINANCE_RECOVERY_PURPOSE,
      namespace: name,
      exportedAt: new Date().toISOString(),
      canonical: await masters(),
      pending: await queue(),
      archive: await archive(),
    }));
  }

  return {
    write,
    sync,
    reviewRecovery,
    resolve,
    recoverCursor,
    exportBackup,
    rememberSession: (value: unknown): Promise<void> =>
      local(async () => {
        const encrypted = await vault.encrypt(value, "meta", "session");
        await meta.put({ id: "session", value: encrypted } satisfies EncryptedMeta);
      }),
    session: (): Promise<unknown | null> =>
      local(async () => {
        const row = (await meta.get("session")) as EncryptedMeta | undefined;
        return row ? vault.decrypt<unknown>(row.value, "meta", "session") : null;
      }),
    documents: () => local(projected),
    overview: (query: { book?: string | null; month?: string | null } = {}) =>
      local(async () => localOverview(await projected(), query)),
    pending: () => local(queue),
    status: () =>
      local(async () => {
        const state = await checkpoint(),
          entries = await queue();
        return {
          ready: state.ready,
          pending: entries.length,
          blocked: entries.filter((entry) => !!entry.problem).length,
          cursor: state.after,
          scope: state.scope ?? "full",
          error: error ?? entries.find((entry) => entry.problem)?.problem ?? null,
        };
      }),
    async close() {
      controller.abort();
      await exclusive(async () => {
        closed = true;
        db.close();
      });
    },
    async lock() {
      controller.abort();
      await local(async () => {
        const gate = (await meta.get("gate")) as Gate;
        await meta.put({ id: "gate", locked: true, epoch: gate.epoch + 1 } satisfies Gate);
        closed = true;
        db.close();
      });
    },
  };
}

export type FinanceLocalStore = Awaited<ReturnType<typeof openFinanceLocal>>;
