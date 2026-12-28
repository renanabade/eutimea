import { replicaBaseline, replicaDelta, type ReplicaBaseline } from "@/lib/replicaDocs";
import { Dexie } from "dexie";
import type { User } from "../../../../shared/types";
import {
  cycleSyncOperationSchema,
  type CycleSyncDocument,
  type CycleSyncOperation,
} from "../../../../shared/cycle/sync";
import {
  applyCycleLocalChange,
  cycleAuthors,
  cycleDoneKeys,
  cycleResourceKey,
  cycleSources,
  type CycleLocalChange,
} from "./model";
import { cycleHttpTransport, CycleLocalError, type CycleSyncTransport } from "./transport";
import { cycleLocalNamespace, openCycleVault, type CycleEnvelope } from "./vault";
import { acknowledgeReplicaReceipt, createReplicaRecoveryActions } from "../../local/recovery";
export type { CycleLocalChange } from "./model";
type Row = { key: string; value: CycleEnvelope };
type Queue = { sequence?: number; operationId: string; key: string; value: CycleEnvelope };
type Meta = { id: string; value: CycleEnvelope };
type Checkpoint = { after: number; until?: number; ready: boolean; accessible: string[]; hydrated?: string[] };
export type PendingCycleChange = {
  operationId: string;
  change: CycleLocalChange;
  at: string;
  problem: string | null;
  baseVersion: number | null;
  dependsOn: string | null;
  wire: CycleSyncOperation | null;
  receiptVersion: number | null;
  current?: CycleSyncDocument | null;
};
const resourceOf = (change: CycleLocalChange) => change.type.split(".")[0] as "source" | "item" | "completion";
const keyOf = (change: CycleLocalChange) => cycleResourceKey(resourceOf(change), change.id);
export async function openCycleLocal(options: { userId: string; deviceId: string; transport?: CycleSyncTransport }) {
  if (!globalThis.indexedDB || !globalThis.crypto?.subtle) throw new CycleLocalError("local_storage_unsupported");
  const transport = options.transport ?? cycleHttpTransport(options.userId),
    namespace = await cycleLocalNamespace(options.userId, options.deviceId),
    db = new Dexie(namespace);
  db.version(1).stores({ meta: "id", docs: "key", outbox: "++sequence,&operationId,key" });
  await db.open();
  const vault = await openCycleVault(namespace);
  const docs = db.table<Row, string>("docs"),
    outbox = db.table<Queue, number>("outbox"),
    meta = db.table<Meta, string>("meta");
  let closed = false,
    running: Promise<void> | undefined;
  const lock = async <T>(fn: () => Promise<T>) =>
    navigator.locks ? navigator.locks.request(`${namespace}:local`, fn) : fn();
  const syncLock = async <T>(fn: () => Promise<T>) =>
    navigator.locks ? navigator.locks.request(`${namespace}:sync`, fn) : fn();
  const check = () => {
    if (closed) throw new CycleLocalError("closed");
  };
  const readMeta = async <T>(id: string) => {
    const row = await meta.get(id);
    return row ? vault.decrypt<T>(row.value, "meta", id) : null;
  };
  const writeMeta = async (id: string, value: unknown) =>
    meta.put({ id, value: await vault.encrypt(value, "meta", id) });
  const readDocs = async () =>
    Promise.all((await docs.toArray()).map((row) => vault.decrypt<CycleSyncDocument>(row.value, "docs", row.key)));
  const readQueue = async () =>
    Promise.all(
      (await outbox.orderBy("sequence").toArray()).map(async (row) => ({
        row,
        entry: await vault.decrypt<PendingCycleChange>(row.value, "outbox", row.operationId),
      })),
    );
  const checkpoint = async () =>
    (await readMeta<Checkpoint>("checkpoint")) ?? { after: 0, ready: false, accessible: [] };
  const docKey = (doc: CycleSyncDocument) => cycleResourceKey(doc.resource, doc.id);
  const saveDocs = async (values: CycleSyncDocument[], baseline?: ReplicaBaseline) => {
    const delta = replicaDelta(values, docKey, baseline);
    const rows = await Promise.all(
      delta.changed.map(async (value) => {
        const key = cycleResourceKey(value.resource, value.id);
        return { key, value: await vault.encrypt(value, "docs", key) };
      }),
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
    const accessible = new Set((await checkpoint()).accessible);
    for (const { entry } of await readQueue())
      if (!entry.problem && accessible.has(entry.change.source_id))
        result = applyCycleLocalChange(result, entry.change, entry.at, false, options.userId);
    return result;
  };
  async function pullAll() {
    let state = await checkpoint(),
      canonical = await readDocs(),
      baseline = replicaBaseline(canonical, docKey);
    for (let pages = 0; ;) {
      if (++pages > 1000) throw new CycleLocalError("sync_page_limit");
      const page = await transport.pull({ after: state.after, until: state.until, limit: 100 });
      if (
        page.documents.length > 100 ||
        page.after < state.after ||
        page.until < page.after ||
        (state.until !== undefined && page.until !== state.until) ||
        (page.has_more && page.after === state.after)
      )
        throw new CycleLocalError("invalid_pull_response");
      const map = new Map(canonical.map((doc) => [cycleResourceKey(doc.resource, doc.id), doc]));
      for (const doc of page.documents) map.set(cycleResourceKey(doc.resource, doc.id), doc);
      canonical = page.has_more
        ? [...map.values()]
        : [...map.values()].filter((doc) => page.accessible_source_ids.includes(doc.source_id));
      state = {
        after: page.after,
        until: page.has_more ? page.until : undefined,
        ready: !page.has_more,
        accessible: page.accessible_source_ids,
        hydrated: (state.hydrated ?? []).filter((id) => page.accessible_source_ids.includes(id)),
      };
      await saveDocs(canonical, baseline);
      await writeMeta("checkpoint", state);
      if (!page.has_more) {
        canonical = await hydrateAccessible(state, canonical, page.until, baseline);
        for (const queued of await readQueue()) {
          if (queued.entry.receiptVersion === null) continue;
          const confirmed = canonical.find(
            (doc) => doc.resource === resourceOf(queued.entry.change) && doc.id === queued.entry.change.id,
          );
          if (confirmed && confirmed.version >= queued.entry.receiptVersion) await outbox.delete(queued.row.sequence!);
        }
        return;
      }
    }
  }
  async function hydrateAccessible(
    state: Checkpoint,
    canonical: CycleSyncDocument[],
    until: number,
    baseline: ReplicaBaseline,
  ) {
    // Legacy checkpoints lack a marker, so reconcile their accessible cycles too.
    // Keep the delta cursor and queued intentions; re-read only the authorized feed.
    const pending = new Set(state.accessible.filter((id) => !state.hydrated?.includes(id)));
    if (!pending.size) return canonical;
    const complete = new Set(pending);
    let after = 0;
    for (let pages = 0; ;) {
      if (++pages > 1000) throw new CycleLocalError("sync_page_limit");
      const page = await transport.pull({ after, until, limit: 100 });
      if (
        page.documents.length > 100 ||
        page.after < after ||
        page.until !== until ||
        page.after > until ||
        (page.has_more && page.after === after)
      )
        throw new CycleLocalError("invalid_pull_response");
      const allowed = new Set(page.accessible_source_ids);
      for (const id of complete) if (!allowed.has(id)) complete.delete(id);
      const map = new Map(
        canonical
          .filter((doc) => allowed.has(doc.source_id))
          .map((doc) => [cycleResourceKey(doc.resource, doc.id), doc]),
      );
      for (const doc of page.documents) {
        if (!pending.has(doc.source_id) || !allowed.has(doc.source_id)) continue;
        const key = cycleResourceKey(doc.resource, doc.id),
          previous = map.get(key);
        if (!previous || doc.version >= previous.version) map.set(key, doc);
      }
      canonical = [...map.values()];
      state.accessible = page.accessible_source_ids;
      state.hydrated = (state.hydrated ?? []).filter((id) => allowed.has(id));
      if (!page.has_more) state.hydrated.push(...complete);
      // Persist documents before the marker. Interrupted scans replay by ID/version,
      // including completion tombstones. Current-version feed is not an MVCC snapshot:
      // revisions moving beyond until are delivered by the next normal delta.
      await saveDocs(canonical, baseline);
      await writeMeta("checkpoint", state);
      if (!page.has_more) return canonical;
      after = page.after;
    }
  }
  async function write(change: CycleLocalChange) {
    return lock(async () => {
      check();
      const state = await checkpoint();
      if (!state.ready) throw new CycleLocalError("initial_sync_required");
      const current = await projected(),
        at = new Date().toISOString();
      applyCycleLocalChange(current, change, at, true, options.userId);
      const operationId = crypto.randomUUID(),
        entries = await readQueue(),
        resource = resourceOf(change),
        previous = entries.filter(({ entry }) => keyOf(entry.change) === keyOf(change)).at(-1)?.entry,
        master = (await readDocs()).find((doc) => doc.resource === resource && doc.id === change.id) ?? null;
      const entry: PendingCycleChange = {
        operationId,
        change,
        at,
        baseVersion: previous?.receiptVersion ?? master?.version ?? null,
        dependsOn: previous && previous.receiptVersion === null ? previous.operationId : null,
        wire: null,
        problem: null,
        receiptVersion: null,
      };
      await outbox.add({ operationId, key: keyOf(change), value: await vault.encrypt(entry, "outbox", operationId) });
      return { operation_id: operationId, id: change.id };
    });
  }
  async function pushOne() {
    const first = (await readQueue()).find(
      ({ entry }) => !entry.problem && entry.receiptVersion === null && !entry.dependsOn,
    );
    if (!first) return false;
    if (!first.entry.wire) {
      const resource = resourceOf(first.entry.change);
      const base =
        first.entry.change.type === "item.create"
          ? null
          : (first.entry.baseVersion ??
            (await readDocs()).find((doc) => doc.resource === resource && doc.id === first.entry.change.id)?.version ??
            null);
      first.entry.wire = cycleSyncOperationSchema.parse({
        ...first.entry.change,
        operation_id: first.entry.operationId,
        base_version: base,
      });
      first.row.value = await vault.encrypt(first.entry, "outbox", first.entry.operationId);
      await outbox.put(first.row);
    }
    const result = await transport.push(first.entry.wire);
    if (result.status === "conflict") {
      first.entry.current = result.current;
      first.entry.problem = "conflict";
      first.row.value = await vault.encrypt(first.entry, "outbox", first.entry.operationId);
      await outbox.put(first.row);
      return true;
    }
    await lock(async () => {
      const entries = await readQueue();
      const changed = acknowledgeReplicaReceipt(entries, first.entry.operationId, result.version);
      await Promise.all(
        changed.map(async (item) => {
          item.row.value = await vault.encrypt(item.entry, "outbox", item.entry.operationId);
        }),
      );
      if (changed.length) await outbox.bulkPut(changed.map((item) => item.row));
    });
    return true;
  }
  function sync() {
    if (running) return running;
    const run = async () => {
      check();
      if ((await transport.authenticate()) !== options.userId) throw new CycleLocalError("account_mismatch");
      await pullAll();
      while (await pushOne()) await pullAll();
      await pullAll();
    };
    running = syncLock(run).finally(() => {
      running = undefined;
    });
    return running;
  }
  const recovery = createReplicaRecoveryActions({
    syncLock,
    userId: options.userId,
    authenticate: () => transport.authenticate(),
    pullAll,
    lock,
    readQueue,
    readDocuments: readDocs,
    keyOfChange: keyOf,
    keyOfDocument: (doc) => cycleResourceKey(doc.resource, doc.id),
    apply: (documents, change, at) => applyCycleLocalChange(documents, change, at, false, options.userId),
    canReapply: (change, current) =>
      change.type === "completion.set" || (change.type !== "item.create" && !!current && !current.deleted),
    commit: async (plan) => {
      const replacement = plan.replacement
          ? {
              ...plan.replacement.row,
              operationId: plan.replacement.entry.operationId,
              key: keyOf(plan.replacement.entry.change),
              value: await vault.encrypt(plan.replacement.entry, "outbox", plan.replacement.entry.operationId),
            }
          : null,
        updates = await Promise.all(
          plan.updates.map(async (update) => ({
            ...update.row,
            value: await vault.encrypt(update.entry, "outbox", update.entry.operationId),
          })),
        ),
        archiveId = `recovery:${plan.selected.entry.operationId}`,
        archiveValue = await vault.encrypt(plan.archive, "meta", archiveId);
      await db.transaction("rw", outbox, meta, async () => {
        await meta.put({ id: archiveId, value: archiveValue });
        await outbox.delete(plan.selected.row.sequence!);
        if (replacement) await outbox.put(replacement);
        if (updates.length) await outbox.bulkPut(updates);
      });
    },
  });
  return {
    write,
    sync,
    ...recovery,
    async documents() {
      return lock(projected);
    },
    async sources() {
      return cycleSources(await this.documents());
    },
    async doneKeys(prefix = "") {
      return cycleDoneKeys(await this.documents(), prefix);
    },
    async authors(prefix = "") {
      return cycleAuthors(await this.documents(), prefix);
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
      localStorage.setItem("eut.cycle.session", user.id);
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
export type CycleLocalStore = Awaited<ReturnType<typeof openCycleLocal>>;
export { CycleLocalError } from "./transport";
