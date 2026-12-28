import { replicaBaseline, replicaDelta, type ReplicaBaseline } from "@/lib/replicaDocs";
import { Dexie } from "dexie";
import type { User } from "../../../../shared/types";
import {
  taskSyncOperationSchema,
  type TaskSyncDocument,
  type TaskSyncOperation,
  type TaskSyncResource,
  type TaskSyncSnapshotCursor,
} from "../../../../shared/tasks/sync";
import { applyTaskLocalChange, taskDoneKeys, taskResourceKey, taskSources, type TaskLocalChange } from "./model";
import { taskHttpTransport, TaskLocalError, type TaskSyncTransport } from "./transport";
import { openTaskVault, taskLocalNamespace, type TaskEnvelope } from "./vault";
import { canRecoverTaskOperation, type TaskRecoveryResolution, type TaskRecoveryReview } from "./recovery";

type DocumentRow = { key: string; value: TaskEnvelope };
type QueueRow = { sequence?: number; operationId: string; key: string; value: TaskEnvelope };
type MetaRow = { id: string; value: TaskEnvelope };
type Checkpoint = {
  after: number;
  until?: number;
  ready: boolean;
  accessible: string[];
  snapshot?: TaskSyncSnapshotCursor;
};
export type PendingTaskChange = {
  operationId: string;
  change: TaskLocalChange;
  at: string;
  problem: string | null;
  before: TaskSyncDocument | null;
  baseVersion?: number | null;
  dependsOn: string | null;
  wire: TaskSyncOperation | null;
  receiptVersion: number | null;
  current?: TaskSyncDocument | null;
};

const resourceOf = (change: TaskLocalChange) => change.type.split(".")[0] as TaskSyncResource;
const keyOf = (change: TaskLocalChange) => taskResourceKey(resourceOf(change), change.id);

// Without Web Locks, serializes operations of the same namespace only within this JS context (write/sync). Other
// tabs do not share this Map: sensitive recovery requires native Web Locks (fail-closed).
const fallbackTaskLocks = new Map<string, Promise<void>>();
export async function runTaskExclusive<T>(name: string, action: () => Promise<T>): Promise<T> {
  const locks = globalThis.navigator?.locks;
  if (typeof locks?.request === "function") return locks.request(name, action);

  const previous = fallbackTaskLocks.get(name) ?? Promise.resolve();
  let release!: () => void;
  const settled = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => settled);
  fallbackTaskLocks.set(name, tail);
  return previous.then(action).finally(() => {
    release();
    if (fallbackTaskLocks.get(name) === tail) fallbackTaskLocks.delete(name);
  });
}

function requireWebLocksForRecovery(): LockManager {
  const locks = globalThis.navigator?.locks;
  if (typeof locks?.request !== "function") throw new TaskLocalError("web_locks_required_for_recovery");
  return locks;
}

export async function openTaskLocal(options: { userId: string; deviceId: string; transport?: TaskSyncTransport }) {
  if (!globalThis.indexedDB || !globalThis.crypto?.subtle) throw new TaskLocalError("local_storage_unsupported");
  const transport = options.transport ?? taskHttpTransport(options.userId);
  const namespace = await taskLocalNamespace(options.userId, options.deviceId);
  const db = new Dexie(namespace);
  db.version(1).stores({ meta: "id", docs: "key", outbox: "++sequence,&operationId,key" });
  await db.open();
  const vault = await openTaskVault(namespace);
  const docs = db.table<DocumentRow, string>("docs"),
    outbox = db.table<QueueRow, number>("outbox"),
    meta = db.table<MetaRow, string>("meta");
  let closed = false;
  let synchronization: Promise<void> | undefined;
  // Items edited on this device recently. A pull that replaces them with a version that is not our receipt warns
  // "Updated on another device" (#90 B4). The last to save still wins.
  const recent = new Map<string, number>();
  const RECENT_MS = 10 * 60_000;
  const lock = <T>(fn: () => Promise<T>) => runTaskExclusive(`${namespace}:local`, fn);
  const syncLock = <T>(fn: () => Promise<T>) => runTaskExclusive(`${namespace}:sync`, fn);
  const check = () => {
    if (closed) throw new TaskLocalError("closed");
  };
  const readMeta = async <T>(id: string): Promise<T | null> => {
    const row = await meta.get(id);
    return row ? vault.decrypt<T>(row.value, "meta", id) : null;
  };
  const writeMeta = async (id: string, value: unknown) =>
    meta.put({ id, value: await vault.encrypt(value, "meta", id) });
  const readDocs = async () =>
    Promise.all((await docs.toArray()).map((row) => vault.decrypt<TaskSyncDocument>(row.value, "docs", row.key)));
  const readQueue = async () =>
    Promise.all(
      (await outbox.orderBy("sequence").toArray()).map(async (row) => ({
        row,
        entry: await vault.decrypt<PendingTaskChange>(row.value, "outbox", row.operationId),
      })),
    );
  const docKey = (doc: TaskSyncDocument) => taskResourceKey(doc.resource, doc.id);
  const saveDocs = async (documents: TaskSyncDocument[], baseline?: ReplicaBaseline) => {
    const delta = replicaDelta(documents, docKey, baseline);
    const rows = await Promise.all(
      delta.changed.map(async (document) => {
        const key = docKey(document);
        return { key, value: await vault.encrypt(document, "docs", key) };
      }),
    );
    await db.transaction("rw", docs, async () => {
      if (!delta.removed) await docs.clear();
      else if (delta.removed.length) await docs.bulkDelete(delta.removed);
      if (rows.length) await docs.bulkPut(rows);
    });
    delta.commit();
  };
  const checkpoint = async () =>
    (await readMeta<Checkpoint>("checkpoint")) ?? { after: 0, ready: false, accessible: [] };

  async function projected(canonical?: TaskSyncDocument[], queue?: Awaited<ReturnType<typeof readQueue>>) {
    let result = canonical ?? (await readDocs());
    const accessible = new Set((await checkpoint()).accessible);
    // A rejected intent remains encrypted for recovery, but cannot be projected
    // over a source the account no longer has.  Other sources stay readable.
    for (const { entry } of queue ?? (await readQueue())) {
      if (entry.problem || !accessible.has(entry.change.source_id)) continue;
      result = applyTaskLocalChange(result, entry.change, entry.at, false, options.userId);
    }
    return result;
  }

  async function pullAll() {
    let state = await checkpoint(),
      canonical = await readDocs(),
      baseline = replicaBaseline(canonical, docKey),
      pages = 0;
    for (;;) {
      if (++pages > 1000) throw new TaskLocalError("sync_page_limit");
      const page = await transport.pull({
        after: state.after,
        until: state.until,
        limit: 100,
        snapshot: state.snapshot,
      });
      const snapshotProgressed =
        !!page.snapshot &&
        (!state.snapshot ||
          (page.snapshot.source_id === state.snapshot.source_id &&
            page.snapshot.source_version === state.snapshot.source_version &&
            page.snapshot.after > state.snapshot.after));
      const snapshotFinished = !!state.snapshot && !page.snapshot && page.after >= state.snapshot.source_version;
      if (
        page.documents.length > 100 ||
        page.documents.some((doc) => doc.version > page.until) ||
        page.after < state.after ||
        page.until < page.after ||
        (state.until !== undefined && page.until !== state.until) ||
        (page.has_more && page.after === state.after && !snapshotProgressed && !snapshotFinished) ||
        (!!page.snapshot && !page.has_more)
      )
        throw new TaskLocalError("invalid_pull_response");
      const map = new Map(canonical.map((doc) => [taskResourceKey(doc.resource, doc.id), doc]));
      const own = new Set(
        (await readQueue()).flatMap(({ entry }) =>
          entry.receiptVersion === null ? [] : [`${keyOf(entry.change)}@${entry.receiptVersion}`],
        ),
      );
      let remote = 0;
      for (const doc of page.documents) {
        const key = taskResourceKey(doc.resource, doc.id),
          before = map.get(key),
          edited = recent.get(key);
        if (
          before &&
          doc.version > before.version &&
          edited &&
          Date.now() - edited < RECENT_MS &&
          !own.has(`${key}@${doc.version}`)
        )
          remote++;
        map.set(key, doc);
      }
      if (remote > 0 && typeof window !== "undefined")
        window.dispatchEvent(new CustomEvent("eut:remote-update", { detail: { count: remote } }));
      if (!page.has_more) {
        const allowed = new Set(page.accessible_source_ids);
        canonical = [...map.values()].filter((doc) => allowed.has(doc.source_id));
      } else canonical = [...map.values()];
      state = {
        after: page.after,
        until: page.has_more ? page.until : undefined,
        ready: !page.has_more,
        accessible: page.accessible_source_ids,
        ...(page.snapshot ? { snapshot: page.snapshot } : {}),
      };
      await saveDocs(canonical, baseline);
      await writeMeta("checkpoint", state);
      if (!page.has_more) {
        for (const queued of await readQueue()) {
          if (queued.entry.receiptVersion === null) continue;
          const confirmed = canonical.find(
            (doc) => doc.resource === resourceOf(queued.entry.change) && doc.id === queued.entry.change.id,
          );
          if (confirmed && confirmed.version >= queued.entry.receiptVersion) await outbox.delete(queued.row.sequence!);
        }
      }
      if (!page.has_more) return;
    }
  }

  async function write(change: TaskLocalChange) {
    return lock(async () => {
      check();
      const state = await checkpoint();
      if (!state.ready) throw new TaskLocalError("initial_sync_required");
      const current = await projected(),
        at = new Date().toISOString();
      applyTaskLocalChange(current, change, new Date().toISOString(), true, options.userId);
      const operationId = crypto.randomUUID(),
        entries = await readQueue(),
        resource = resourceOf(change);
      const before = current.find((doc) => doc.resource === resource && doc.id === change.id) ?? null;
      const previous = entries.filter(({ entry }) => keyOf(entry.change) === keyOf(change)).at(-1)?.entry;
      const master = (await readDocs()).find((doc) => doc.resource === resource && doc.id === change.id) ?? null;
      const entry: PendingTaskChange = {
        operationId,
        change,
        at,
        before,
        baseVersion: previous?.receiptVersion ?? master?.version ?? null,
        dependsOn: previous && previous.receiptVersion === null ? previous.operationId : null,
        wire: null,
        problem: null,
        receiptVersion: null,
      };
      await outbox.add({ operationId, key: keyOf(change), value: await vault.encrypt(entry, "outbox", operationId) });
      recent.set(keyOf(change), Date.now());
      return { operation_id: operationId, id: change.id };
    });
  }

  async function blockRejected(first: Awaited<ReturnType<typeof readQueue>>[number], problem: string) {
    const affected = new Set([first.entry.operationId]);
    const changed = [];
    for (const queued of await readQueue()) {
      if (queued.entry.receiptVersion !== null) continue;
      const rejected = queued.entry.operationId === first.entry.operationId;
      const sameUnavailableSource =
        problem === "not_found" && queued.entry.change.source_id === first.entry.change.source_id;
      const dependent = !!queued.entry.dependsOn && affected.has(queued.entry.dependsOn);
      if (!rejected && !sameUnavailableSource && !dependent) continue;
      queued.entry.problem = rejected ? problem : "recovery_dependency";
      affected.add(queued.entry.operationId);
      queued.row.value = await vault.encrypt(queued.entry, "outbox", queued.entry.operationId);
      changed.push(queued.row);
    }
    if (changed.length) await outbox.bulkPut(changed);
  }

  async function pushOne() {
    const first = (await readQueue()).find(
      ({ entry }) => !entry.problem && entry.receiptVersion === null && !entry.dependsOn,
    );
    if (!first) return false;
    if (!first.entry.wire) {
      // Pre-upgrade encrypted entries did not carry a base.  Keep them usable
      // once, while all newly written intents capture theirs at write time.
      if (first.entry.baseVersion === undefined) {
        const resource = resourceOf(first.entry.change);
        first.entry.baseVersion =
          (await readDocs()).find((doc) => doc.resource === resource && doc.id === first.entry.change.id)?.version ??
          null;
      }
      first.entry.wire = taskSyncOperationSchema.parse({
        ...first.entry.change,
        operation_id: first.entry.operationId,
        base_version: first.entry.change.type === "item.create" ? null : first.entry.baseVersion,
      }) as TaskSyncOperation;
      first.row.value = await vault.encrypt(first.entry, "outbox", first.entry.operationId);
      await outbox.put(first.row);
    }
    const operation = first.entry.wire;
    let result;
    try {
      result = await transport.push(operation);
    } catch (error) {
      if (error instanceof TaskLocalError && [400, 404, 409, 422].includes(error.status ?? 0)) {
        await blockRejected(first, error.code);
        return true;
      }
      throw error;
    }
    if (result.status === "conflict") {
      first.entry.current = result.current;
      await blockRejected(first, "conflict");
      first.entry.problem = "conflict";
      first.row.value = await vault.encrypt(first.entry, "outbox", first.entry.operationId);
      await outbox.put(first.row);
      return true;
    }
    await lock(async () => {
      check();
      const entries = await readQueue();
      const current = entries.find(({ entry }) => entry.operationId === first.entry.operationId);
      if (!current || current.entry.receiptVersion !== null) return;
      current.entry.receiptVersion = result.version;
      const changed = [current];
      for (const successor of entries) {
        if (successor.entry.dependsOn !== current.entry.operationId) continue;
        successor.entry.dependsOn = null;
        successor.entry.baseVersion = result.version;
        successor.row.value = await vault.encrypt(successor.entry, "outbox", successor.entry.operationId);
        changed.push(successor);
      }
      current.row.value = await vault.encrypt(current.entry, "outbox", current.entry.operationId);
      await outbox.bulkPut(changed.map((entry) => entry.row));
    });
    return true;
  }

  const recoveryHead = (entries: Awaited<ReturnType<typeof readQueue>>, operationId: string) => {
    const selected = entries.find((entry) => entry.entry.operationId === operationId);
    if (!selected || !canRecoverTaskOperation(selected.entry)) throw new TaskLocalError("recovery_not_rejected");
    if (selected.entry.dependsOn) throw new TaskLocalError("pending_dependency");
    return selected;
  };

  async function localRecoveryReview(operationId: string): Promise<TaskRecoveryReview> {
    const entries = await readQueue(),
      selected = recoveryHead(entries, operationId),
      canonical = await readDocs();
    const resource = resourceOf(selected.entry.change),
      key = taskResourceKey(resource, selected.entry.change.id);
    const canonicalDocument = canonical.find((doc) => taskResourceKey(doc.resource, doc.id) === key) ?? null;
    const basis = canonical.filter((doc) => taskResourceKey(doc.resource, doc.id) !== key);
    if (selected.entry.before) basis.push(selected.entry.before);
    let intended: TaskSyncDocument | null = null;
    try {
      intended =
        applyTaskLocalChange(basis, selected.entry.change, selected.entry.at, false, options.userId).find(
          (doc) => taskResourceKey(doc.resource, doc.id) === key,
        ) ?? null;
    } catch {
      /* The removed source remains reviewable, but cannot be silently recreated. */
    }
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(
        JSON.stringify([
          operationId,
          entries.map(({ entry }) => entry),
          canonical.map((doc) => [taskResourceKey(doc.resource, doc.id), doc.version]),
        ]),
      ),
    );
    const token = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    return {
      operation: selected.entry,
      canonical: canonicalDocument,
      intended,
      subsequent: entries.slice(entries.indexOf(selected) + 1).map((entry) => entry.entry),
      token,
    };
  }

  async function reviewRecovery(operationId: string): Promise<TaskRecoveryReview> {
    const locks = requireWebLocksForRecovery();
    return locks.request(`${namespace}:sync`, async () => {
      if ((await transport.authenticate()) !== options.userId) throw new TaskLocalError("account_mismatch");
      await pullAll();
      return locks.request(`${namespace}:local`, () => localRecoveryReview(operationId));
    });
  }

  async function resolveRecovery(input: {
    operationId: string;
    resolution: TaskRecoveryResolution;
  }): Promise<{ operation_id: string | null }> {
    const locks = requireWebLocksForRecovery();
    return locks.request(`${namespace}:sync`, async () => {
      if ((await transport.authenticate()) !== options.userId) throw new TaskLocalError("account_mismatch");
      await pullAll();
      return locks.request(`${namespace}:local`, async () => {
        const review = await localRecoveryReview(input.operationId);
        if (!input.resolution?.token || input.resolution.token !== review.token)
          throw new TaskLocalError("stale_recovery_review");
        if (input.resolution.choice !== "canonical" && input.resolution.choice !== "local")
          throw new TaskLocalError("invalid_recovery_choice");
        const entries = await readQueue(),
          selected = recoveryHead(entries, input.operationId);
        const following = entries.filter((entry) => entry !== selected);
        const affected = new Set([selected.entry.operationId]);
        for (const queued of following)
          if (queued.entry.dependsOn && affected.has(queued.entry.dependsOn)) affected.add(queued.entry.operationId);

        let state = await readDocs();
        let replacement: { row: QueueRow; entry: PendingTaskChange } | null = null;
        if (input.resolution.choice === "local") {
          const current = review.canonical;
          const canReapplyCompletion = selected.entry.change.type === "completion.set" && !!current;
          if (!current || (current.deleted && !canReapplyCompletion) || selected.entry.change.type === "item.create")
            throw new TaskLocalError("recovery_local_unavailable");
          const operationId = crypto.randomUUID();
          const parsed = taskSyncOperationSchema.parse({
            ...selected.entry.change,
            operation_id: operationId,
            base_version: current.version,
          });
          const { operation_id: _operation, base_version: _base, ...change } = parsed;
          state = applyTaskLocalChange(state, change, selected.entry.at, false, options.userId);
          const entry: PendingTaskChange = {
            operationId,
            change,
            at: selected.entry.at,
            before: current,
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
              key: keyOf(change),
              value: await vault.encrypt(entry, "outbox", operationId),
            },
          };
        }

        for (const queued of following) {
          if (!affected.has(queued.entry.operationId)) continue;
          if (queued.entry.wire || queued.entry.receiptVersion !== null)
            throw new TaskLocalError("recovery_unknown_dependency");
          if (queued.entry.dependsOn === selected.entry.operationId) {
            queued.entry.dependsOn = replacement?.entry.operationId ?? null;
            queued.entry.baseVersion = review.canonical?.version ?? null;
          }
          queued.entry.problem = null;
          delete queued.entry.current;
          try {
            state = applyTaskLocalChange(state, queued.entry.change, queued.entry.at, false, options.userId);
          } catch {
            queued.entry.problem = "recovery_dependency";
          }
          queued.row.value = await vault.encrypt(queued.entry, "outbox", queued.entry.operationId);
        }

        const archiveId = `recovery:${selected.entry.operationId}`;
        const archive = {
          operation: selected.entry,
          canonical: review.canonical,
          choice: input.resolution.choice,
          at: new Date().toISOString(),
          replacementOperationId: replacement?.entry.operationId ?? null,
        };
        const archiveValue = await vault.encrypt(archive, "meta", archiveId);
        await db.transaction("rw", outbox, meta, async () => {
          await meta.put({ id: archiveId, value: archiveValue });
          await outbox.delete(selected.row.sequence!);
          if (replacement) await outbox.put(replacement.row);
          if (following.length) await outbox.bulkPut(following.map((entry) => entry.row));
        });
        return { operation_id: replacement?.entry.operationId ?? null };
      });
    });
  }

  function sync() {
    if (synchronization) return synchronization;
    const run = async () => {
      check();
      if ((await transport.authenticate()) !== options.userId) throw new TaskLocalError("account_mismatch");
      await pullAll();
      // With nothing sent, the initial pull is enough: a second pull per load was just cost (#90 B6).
      const start = await checkpoint(),
        resumed = start.until !== undefined || !!start.snapshot; // resumed window: the next delta comes right away
      let pushed = false;
      while (await pushOne()) {
        pushed = true;
        await pullAll();
      }
      if (pushed || resumed) await pullAll();
    };
    const guarded: Promise<void> = syncLock(run);
    synchronization = guarded.finally(() => {
      synchronization = undefined;
    });
    return synchronization;
  }

  return {
    write,
    sync,
    reviewRecovery,
    resolve: resolveRecovery,
    async documents() {
      return lock(async () => projected());
    },
    async sources() {
      return taskSources(await this.documents());
    },
    async doneKeys(prefix = "") {
      return taskDoneKeys(await this.documents(), prefix);
    },
    async authors(prefix = "") {
      return Object.fromEntries(
        (await this.documents())
          .filter((doc) => doc.resource === "completion" && !doc.deleted && doc.id.startsWith(prefix))
          .map((doc) => [doc.id, doc.deleted ? "" : doc.data.user_id]),
      );
    },
    async members(sourceId: string) {
      const source = (await this.documents()).find(
        (doc) => doc.resource === "source" && !doc.deleted && doc.id === sourceId,
      );
      return source && !source.deleted && source.resource === "source" ? (source.data.members ?? []) : [];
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
      localStorage.setItem("eut.tasks.session", user.id);
    },
    async session() {
      return readMeta<User>("session");
    },
    async close() {
      closed = true;
      db.close();
    },
  };
}

export type TaskLocalStore = Awaited<ReturnType<typeof openTaskLocal>>;
export { TaskLocalError } from "./transport";
export type { TaskLocalChange } from "./model";
