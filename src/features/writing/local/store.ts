import { replicaBaseline, replicaDelta, type ReplicaBaseline } from "@/lib/replicaDocs";
import { Dexie } from "dexie";
import type { User } from "../../../../shared/types";
import {
  writingSyncOperationSchema,
  type WritingLocalChange,
  type WritingSyncDocument,
  type WritingSyncOperation,
  type WritingSyncResult,
} from "../../../../shared/writing/sync";
import { applyWritingLocalChange, liveWritingPages } from "./model";
import { writingHttpTransport, WritingLocalError, type WritingSyncTransport } from "./transport";
import { openWritingVault, writingLocalNamespace, type WritingEnvelope } from "./vault";
import { canRecoverWritingOperation, type WritingRecoveryResolution, type WritingRecoveryReview } from "./recovery";
export type { WritingLocalChange } from "../../../../shared/writing/sync";
type Row = { id: string; value: WritingEnvelope };
type Queue = { sequence?: number; operationId: string; id: string; value: WritingEnvelope };
type Meta = Row;
type Checkpoint = { after: number; until?: number; ready: boolean; accessible: string[] };
export type PendingWritingChange = {
  operationId: string;
  change: WritingLocalChange;
  at: string;
  problem: string | null;
  baseVersion: number | null;
  dependsOn: string | null;
  wire: WritingSyncOperation | null;
  receiptVersion: number | null;
  current?: WritingSyncDocument | null;
};

export async function openWritingLocal(options: {
  userId: string;
  deviceId: string;
  transport?: WritingSyncTransport;
}) {
  if (!globalThis.indexedDB || !globalThis.crypto?.subtle) throw new WritingLocalError("local_storage_unsupported");
  const transport = options.transport ?? writingHttpTransport(options.userId),
    namespace = await writingLocalNamespace(options.userId, options.deviceId),
    db = new Dexie(namespace, { chromeTransactionDurability: "strict" });
  db.version(1).stores({ meta: "id", docs: "id", outbox: "++sequence,&operationId,id" });
  await db.open();
  const vault = await openWritingVault(namespace);
  const docs = db.table<Row, string>("docs"),
    outbox = db.table<Queue, number>("outbox"),
    meta = db.table<Meta, string>("meta");
  let closed = false,
    running: Promise<void> | undefined;
  const lifetime = new AbortController();
  const lock = async <T>(fn: () => Promise<T>) =>
    navigator.locks ? navigator.locks.request(`${namespace}:local`, fn) : fn();
  const syncLock = async <T>(fn: () => Promise<T>) =>
    navigator.locks ? navigator.locks.request(`${namespace}:sync`, fn) : fn();
  const check = () => {
    if (closed) throw new WritingLocalError("closed");
  };
  const readMeta = async <T>(id: string) => {
    const row = await meta.get(id);
    return row ? vault.decrypt<T>(row.value, "meta", id) : null;
  };
  const writeMeta = async (id: string, value: unknown) =>
    meta.put({ id, value: await vault.encrypt(value, "meta", id) });
  const readDocs = async () =>
    Promise.all((await docs.toArray()).map((row) => vault.decrypt<WritingSyncDocument>(row.value, "docs", row.id)));
  const readQueue = async () =>
    Promise.all(
      (await outbox.orderBy("sequence").toArray()).map(async (row) => ({
        row,
        entry: await vault.decrypt<PendingWritingChange>(row.value, "outbox", row.operationId),
      })),
    );
  const checkpoint = async () =>
    (await readMeta<Checkpoint>("checkpoint")) ?? { after: 0, ready: false, accessible: [] };
  const docKey = (doc: WritingSyncDocument) => doc.id;
  const saveDocs = async (values: WritingSyncDocument[], baseline?: ReplicaBaseline) => {
    const delta = replicaDelta(values, docKey, baseline);
    const rows = await Promise.all(
      delta.changed.map(async (value) => ({ id: value.id, value: await vault.encrypt(value, "docs", value.id) })),
    );
    await db.transaction("rw", docs, async () => {
      if (!delta.removed) await docs.clear();
      else if (delta.removed.length) await docs.bulkDelete(delta.removed);
      if (rows.length) await docs.bulkPut(rows);
    });
    delta.commit();
  };
  const projected = async () => {
    let result = await readDocs();
    for (const { entry } of await readQueue())
      if (!entry.problem) result = applyWritingLocalChange(result, entry.change, options.userId);
    return result;
  };
  async function pullAll() {
    let state = await checkpoint(),
      canonical = await readDocs(),
      baseline = replicaBaseline(canonical, docKey);
    for (let pages = 0; ;) {
      if (++pages > 1000) throw new WritingLocalError("sync_page_limit");
      const page = await transport.pull({ after: state.after, until: state.until, limit: 100 }, lifetime.signal);
      check();
      if (
        page.documents.length > 100 ||
        page.after < state.after ||
        page.until < page.after ||
        (state.until !== undefined && page.until !== state.until) ||
        (page.has_more && page.after === state.after)
      )
        throw new WritingLocalError("invalid_pull_response");
      const map = new Map(canonical.map((doc) => [doc.id, doc]));
      for (const doc of page.documents) map.set(doc.id, doc);
      if (!page.has_more) {
        for (const queued of await readQueue()) {
          if (queued.entry.receiptVersion === null) continue;
          const confirmed = map.get(queued.entry.change.id);
          if (confirmed && confirmed.version >= queued.entry.receiptVersion) await outbox.delete(queued.row.sequence!);
        }
      }
      canonical = page.has_more
        ? [...map.values()]
        : [...map.values()].filter((doc) => page.accessible_page_ids.includes(doc.id));
      state = {
        after: page.after,
        until: page.has_more ? page.until : undefined,
        ready: !page.has_more,
        accessible: page.accessible_page_ids,
      };
      await saveDocs(canonical, baseline);
      await writeMeta("checkpoint", state);
      if (!page.has_more) return;
    }
  }
  // Crypto runs outside IDB. A short transaction compares the encrypted snapshot again,
  // so checkpoint, freeze and receipts exclude one another even without Web Locks.
  const sameEnvelope = (a: WritingEnvelope | undefined, b: WritingEnvelope | undefined) => {
    if (!a || !b) return a === b;
    const equal = (x: Uint8Array, y: Uint8Array) => x.length === y.length && x.every((byte, i) => byte === y[i]);
    return equal(a.iv, b.iv) && equal(new Uint8Array(a.body), new Uint8Array(b.body));
  };
  const readSnapshot = () =>
    db.transaction("r", docs, outbox, meta, async () => ({
      documents: await docs.toArray(),
      queue: await outbox.orderBy("sequence").toArray(),
      checkpoint: await meta.get("checkpoint"),
    }));
  type Snapshot = Awaited<ReturnType<typeof readSnapshot>>;
  const unchanged = (a: Snapshot, b: Snapshot) =>
    sameEnvelope(a.checkpoint?.value, b.checkpoint?.value) &&
    a.documents.length === b.documents.length &&
    a.queue.length === b.queue.length &&
    a.documents.every((row, i) => row.id === b.documents[i].id && sameEnvelope(row.value, b.documents[i].value)) &&
    a.queue.every(
      (row, i) =>
        row.sequence === b.queue[i].sequence &&
        row.operationId === b.queue[i].operationId &&
        sameEnvelope(row.value, b.queue[i].value),
    );
  async function atomicQueue<T>(prepare: (snapshot: Snapshot) => Promise<{ put?: Queue[]; add?: Queue; result: T }>) {
    return lock(async () => {
      for (;;) {
        check();
        const before = await readSnapshot(),
          plan = await prepare(before);
        check();
        const committed = await db.transaction("rw", docs, outbox, meta, async () => {
          check();
          if (!unchanged(before, await readSnapshot())) return false;
          if (plan.put?.length) await outbox.bulkPut(plan.put);
          if (plan.add) await outbox.add(plan.add);
          return true;
        });
        // Dexie's transaction promise resolves on completion, not on request success.
        if (committed) return plan.result;
      }
    });
  }
  const decodeSnapshot = async (snapshot: Snapshot) => ({
    canonical: await Promise.all(
      snapshot.documents.map((row) => vault.decrypt<WritingSyncDocument>(row.value, "docs", row.id)),
    ),
    entries: await Promise.all(
      snapshot.queue.map(async (row) => ({
        row: { ...row },
        entry: await vault.decrypt<PendingWritingChange>(row.value, "outbox", row.operationId),
      })),
    ),
  });
  async function enqueue(change: WritingLocalChange, tailId?: string) {
    return atomicQueue(async (snapshot) => {
      const state = snapshot.checkpoint
        ? await vault.decrypt<Checkpoint>(snapshot.checkpoint.value, "meta", "checkpoint")
        : null;
      if (!state?.ready) throw new WritingLocalError("initial_sync_required");
      const { canonical, entries } = await decodeSnapshot(snapshot);
      let projected = canonical;
      for (const { entry } of entries)
        if (!entry.problem) projected = applyWritingLocalChange(projected, entry.change, options.userId);
      const updated = applyWritingLocalChange(projected, change, options.userId).find((doc) => doc.id === change.id);
      const tail = entries.at(-1);
      const mutable =
        tailId &&
        tail?.entry.operationId === tailId &&
        tail.entry.change.id === change.id &&
        tail.entry.change.type === "page.update" &&
        Object.keys(tail.entry.change.data).every((key) => key === "title" || key === "body") &&
        !tail.entry.wire &&
        tail.entry.receiptVersion === null &&
        !tail.entry.problem &&
        !tail.entry.current &&
        !entries.some(({ entry }) => entry.dependsOn === tailId);
      const previous = entries.filter(({ entry }) => entry.change.id === change.id).at(-1)?.entry;
      const master = canonical.find((doc) => doc.id === change.id);
      const operationId = mutable ? tail.entry.operationId : crypto.randomUUID();
      const entry: PendingWritingChange = mutable
        ? { ...tail.entry, change }
        : {
            operationId,
            change,
            at: new Date().toISOString(),
            problem: null,
            baseVersion: change.type === "page.create" ? null : (previous?.receiptVersion ?? master?.version ?? null),
            dependsOn: previous && previous.receiptVersion === null ? previous.operationId : null,
            wire: null,
            receiptVersion: null,
          };
      const row: Queue = {
        ...(mutable ? tail.row : {}),
        operationId,
        id: change.id,
        value: await vault.encrypt(entry, "outbox", operationId),
      };
      return {
        ...(mutable ? { put: [row] } : { add: row }),
        result: { operation_id: operationId, id: change.id, page: updated && !updated.deleted ? updated.data : null },
      };
    });
  }
  async function write(change: WritingLocalChange) {
    return enqueue(change);
  }
  async function checkpointContent(id: string, data: { title: string; body: string }, tailId?: string) {
    // Full content snapshots only. Structure keeps the ordinary append-only path.
    return enqueue({ type: "page.update", id, data: { title: data.title, body: data.body } }, tailId);
  }
  async function pushOne() {
    const first = await atomicQueue(async (snapshot) => {
      const { entries } = await decodeSnapshot(snapshot);
      const first = entries.find(({ entry }) => !entry.problem && entry.receiptVersion === null && !entry.dependsOn);
      if (!first) return { result: null };
      if (first.entry.wire) return { result: first };
      first.entry.wire = writingSyncOperationSchema.parse({
        ...first.entry.change,
        operation_id: first.entry.operationId,
        base_version: first.entry.change.type === "page.create" ? null : first.entry.baseVersion,
      });
      first.row.value = await vault.encrypt(first.entry, "outbox", first.entry.operationId);
      return { put: [first.row], result: first };
    });
    if (!first) return false;
    let result: WritingSyncResult;
    try {
      result = await transport.push(first.entry.wire!, lifetime.signal);
    } catch (error) {
      check();
      if (!(error instanceof WritingLocalError) || ![400, 403, 404, 409, 422].includes(error.status ?? 0)) throw error;
      await markProblem(first.entry.operationId, error.code);
      return true;
    }
    check();
    if (result.status === "conflict") {
      await markProblem(first.entry.operationId, "conflict", result.current);
      return true;
    }
    await atomicQueue(async (snapshot) => {
      const { entries } = await decodeSnapshot(snapshot),
        current = entries.find(({ entry }) => entry.operationId === first.entry.operationId);
      if (!current) return { result: undefined };
      current.entry.receiptVersion = result.version;
      const changed = [current];
      for (const successor of entries)
        if (successor.entry.dependsOn === current.entry.operationId) {
          successor.entry.dependsOn = null;
          successor.entry.baseVersion = result.version;
          changed.push(successor);
        }
      for (const queued of changed)
        queued.row.value = await vault.encrypt(queued.entry, "outbox", queued.entry.operationId);
      return { put: changed.map((queued) => queued.row), result: undefined };
    });
    return true;
  }
  async function markProblem(operationId: string, problem: string, current?: WritingSyncDocument | null) {
    await atomicQueue(async (snapshot) => {
      const { entries } = await decodeSnapshot(snapshot),
        queued = entries.find(({ entry }) => entry.operationId === operationId);
      if (!queued) return { result: undefined };
      queued.entry.problem = problem;
      if (current !== undefined) queued.entry.current = current;
      queued.row.value = await vault.encrypt(queued.entry, "outbox", operationId);
      return { put: [queued.row], result: undefined };
    });
  }
  function sync() {
    if (running) return running;
    const run = async () => {
      check();
      if ((await transport.authenticate(lifetime.signal)) !== options.userId)
        throw new WritingLocalError("account_mismatch");
      await pullAll();
      const resumed = (await checkpoint()).until !== undefined;
      let pushed = false;
      while (await pushOne()) {
        pushed = true;
        await pullAll();
      }
      if (pushed || resumed) await pullAll();
    };
    running = syncLock(run).finally(() => {
      running = undefined;
    });
    return running;
  }

  const recoveryHead = (entries: Awaited<ReturnType<typeof readQueue>>, operationId: string) => {
    const selected = entries.find((entry) => entry.entry.operationId === operationId);
    if (!selected || !canRecoverWritingOperation(selected.entry)) throw new WritingLocalError("recovery_not_rejected");
    if (selected.entry.dependsOn) throw new WritingLocalError("pending_dependency");
    return selected;
  };

  async function localRecoveryReview(operationId: string): Promise<WritingRecoveryReview> {
    const entries = await readQueue(),
      selected = recoveryHead(entries, operationId),
      canonical = await readDocs();
    const current = canonical.find((doc) => doc.id === selected.entry.change.id) ?? null;
    let intended: WritingSyncDocument | null = null;
    try {
      intended =
        applyWritingLocalChange(canonical, selected.entry.change, options.userId).find(
          (doc) => doc.id === selected.entry.change.id,
        ) ?? null;
    } catch {
      /* The local version stays stored even when it can no longer be reapplied. */
    }
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(
        JSON.stringify([operationId, entries.map(({ entry }) => entry), canonical.map((doc) => [doc.id, doc.version])]),
      ),
    );
    const token = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    return {
      operation: selected.entry,
      canonical: current,
      intended,
      subsequent: entries.slice(entries.indexOf(selected) + 1).map((entry) => entry.entry),
      token,
    };
  }

  async function reviewRecovery(operationId: string): Promise<WritingRecoveryReview> {
    if ((await transport.authenticate(lifetime.signal)) !== options.userId)
      throw new WritingLocalError("account_mismatch");
    await pullAll();
    return lock(() => localRecoveryReview(operationId));
  }

  async function resolveRecovery(input: {
    operationId: string;
    resolution: WritingRecoveryResolution;
  }): Promise<{ operation_id: string | null }> {
    if ((await transport.authenticate(lifetime.signal)) !== options.userId)
      throw new WritingLocalError("account_mismatch");
    await pullAll();
    return lock(async () => {
      const review = await localRecoveryReview(input.operationId);
      if (!input.resolution?.token || input.resolution.token !== review.token)
        throw new WritingLocalError("stale_recovery_review");
      if (input.resolution.choice !== "canonical" && input.resolution.choice !== "local")
        throw new WritingLocalError("invalid_recovery_choice");
      const entries = await readQueue(),
        selected = recoveryHead(entries, input.operationId);
      const following = entries.filter((entry) => entry !== selected);
      const affected = new Set([selected.entry.operationId]);
      for (const queued of following)
        if (queued.entry.dependsOn && affected.has(queued.entry.dependsOn)) affected.add(queued.entry.operationId);

      let state = await readDocs();
      let replacement: { row: Queue; entry: PendingWritingChange } | null = null;
      if (input.resolution.choice === "local") {
        const current = review.canonical;
        if (!current || current.deleted || selected.entry.change.type === "page.create")
          throw new WritingLocalError("recovery_local_unavailable");
        const operationId = crypto.randomUUID();
        const parsed = writingSyncOperationSchema.parse({
          ...selected.entry.change,
          operation_id: operationId,
          base_version: current.version,
        });
        const { operation_id: _operation, base_version: _base, ...change } = parsed;
        state = applyWritingLocalChange(state, change, options.userId);
        const entry: PendingWritingChange = {
          operationId,
          change,
          at: selected.entry.at,
          baseVersion: current.version,
          dependsOn: null,
          wire: null,
          problem: null,
          receiptVersion: null,
        };
        replacement = {
          entry,
          row: {
            ...selected.row,
            operationId,
            id: change.id,
            value: await vault.encrypt(entry, "outbox", operationId),
          },
        };
      }

      for (const queued of following) {
        if (!affected.has(queued.entry.operationId)) continue;
        if (queued.entry.wire || queued.entry.receiptVersion !== null)
          throw new WritingLocalError("recovery_unknown_dependency");
        if (queued.entry.dependsOn === selected.entry.operationId) {
          queued.entry.dependsOn = replacement?.entry.operationId ?? null;
          queued.entry.baseVersion = review.canonical?.version ?? null;
        }
        queued.entry.problem = null;
        delete queued.entry.current;
        try {
          state = applyWritingLocalChange(state, queued.entry.change, options.userId);
        } catch {
          queued.entry.problem = "recovery_dependency";
        }
        queued.row.value = await vault.encrypt(queued.entry, "outbox", queued.entry.operationId);
      }

      const archiveId = `recovery:${selected.entry.operationId}`;
      const archiveValue = await vault.encrypt(
        {
          operation: selected.entry,
          canonical: review.canonical,
          choice: input.resolution.choice,
          at: new Date().toISOString(),
          replacementOperationId: replacement?.entry.operationId ?? null,
        },
        "meta",
        archiveId,
      );
      await db.transaction("rw", outbox, meta, async () => {
        await meta.put({ id: archiveId, value: archiveValue });
        await outbox.delete(selected.row.sequence!);
        if (replacement) await outbox.put(replacement.row);
        if (following.length) await outbox.bulkPut(following.map((entry) => entry.row));
      });
      return { operation_id: replacement?.entry.operationId ?? null };
    });
  }

  return {
    write,
    checkpointContent,
    sync,
    reviewRecovery,
    resolve: resolveRecovery,
    async documents() {
      return lock(projected);
    },
    async pages() {
      return liveWritingPages(await this.documents());
    },
    async pending() {
      return (await readQueue()).map(({ entry }) => entry);
    },
    async status() {
      const state = await checkpoint(),
        queue = await readQueue();
      return {
        ready: state.ready,
        pending: queue.length,
        blocked: queue.filter(({ entry }) => !!entry.problem).length,
      };
    },
    async rememberSession(user: User) {
      await writeMeta("session", user);
    },
    async close() {
      closed = true;
      lifetime.abort();
      db.close();
    },
  };
}
export type WritingLocalStore = Awaited<ReturnType<typeof openWritingLocal>>;
export { WritingLocalError } from "./transport";
