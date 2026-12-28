import { replicaBaseline, replicaDelta, type ReplicaBaseline } from "@/lib/replicaDocs";
import { Dexie } from "dexie";
import type { User } from "../../../../shared/types";
import { listSyncOperationSchema, type ListSyncDocument, type ListSyncOperation } from "../../../../shared/list/sync";
import { applyListLocalChange, listDoneKeys, listResourceKey, listSources, type ListLocalChange } from "./model";
import { listHttpTransport, ListLocalError, type ListSyncTransport } from "./transport";
import { listLocalNamespace, openListVault, type ListEnvelope } from "./vault";
import { acknowledgeReplicaReceipt, createReplicaRecoveryActions } from "../../local/recovery";

export type { ListLocalChange } from "./model";

type DocumentRow = { key: string; value: ListEnvelope };
type QueueRow = { sequence?: number; operationId: string; key: string; value: ListEnvelope };
type MetaRow = { id: string; value: ListEnvelope };
type Checkpoint = { after: number; until?: number; ready: boolean; accessible: string[]; hydrated?: string[] };
export type PendingListChange = {
  operationId: string;
  change: ListLocalChange;
  at: string;
  problem: string | null;
  before: ListSyncDocument | null;
  baseVersion?: number | null;
  dependsOn: string | null;
  wire: ListSyncOperation | null;
  receiptVersion: number | null;
  current?: ListSyncDocument | null;
};

const resourceOf = (change: ListLocalChange) => change.type.split(".")[0] as "source" | "item" | "completion";
const keyOf = (change: ListLocalChange) => listResourceKey(resourceOf(change), change.id);

export async function openListLocal(options: { userId: string; deviceId: string; transport?: ListSyncTransport }) {
  if (!globalThis.indexedDB || !globalThis.crypto?.subtle) throw new ListLocalError("local_storage_unsupported");
  const transport = options.transport ?? listHttpTransport(options.userId);
  const namespace = await listLocalNamespace(options.userId, options.deviceId);
  const db = new Dexie(namespace);
  db.version(1).stores({ meta: "id", docs: "key", outbox: "++sequence,&operationId,key" });
  await db.open();
  const vault = await openListVault(namespace);
  const docs = db.table<DocumentRow, string>("docs"),
    outbox = db.table<QueueRow, number>("outbox"),
    meta = db.table<MetaRow, string>("meta");
  let closed = false,
    synchronization: Promise<void> | undefined;
  const lock = async <T>(fn: () => Promise<T>) =>
    navigator.locks ? navigator.locks.request(`${namespace}:local`, fn) : fn();
  const syncLock = async <T>(fn: () => Promise<T>) =>
    navigator.locks ? navigator.locks.request(`${namespace}:sync`, fn) : fn();
  const check = () => {
    if (closed) throw new ListLocalError("closed");
  };
  const readMeta = async <T>(id: string): Promise<T | null> => {
    const row = await meta.get(id);
    return row ? vault.decrypt<T>(row.value, "meta", id) : null;
  };
  const writeMeta = async (id: string, value: unknown) =>
    meta.put({ id, value: await vault.encrypt(value, "meta", id) });
  const readDocs = async () =>
    Promise.all((await docs.toArray()).map((row) => vault.decrypt<ListSyncDocument>(row.value, "docs", row.key)));
  const readQueue = async () =>
    Promise.all(
      (await outbox.orderBy("sequence").toArray()).map(async (row) => ({
        row,
        entry: await vault.decrypt<PendingListChange>(row.value, "outbox", row.operationId),
      })),
    );
  const docKey = (doc: ListSyncDocument) => listResourceKey(doc.resource, doc.id);
  const saveDocs = async (documents: ListSyncDocument[], baseline?: ReplicaBaseline) => {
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
  async function projected(canonical?: ListSyncDocument[], queue?: Awaited<ReturnType<typeof readQueue>>) {
    let result = canonical ?? (await readDocs());
    const accessible = new Set((await checkpoint()).accessible);
    for (const { entry } of queue ?? (await readQueue())) {
      if (entry.problem || !accessible.has(entry.change.source_id)) continue;
      result = applyListLocalChange(result, entry.change, entry.at, false, options.userId);
    }
    return result;
  }
  async function pullAll() {
    let state = await checkpoint(),
      canonical = await readDocs(),
      baseline = replicaBaseline(canonical, docKey);
    for (let pages = 0; ;) {
      if (++pages > 1000) throw new ListLocalError("sync_page_limit");
      const page = await transport.pull({ after: state.after, until: state.until, limit: 100 });
      if (
        page.documents.length > 100 ||
        page.after < state.after ||
        page.until < page.after ||
        (state.until !== undefined && page.until !== state.until) ||
        (page.has_more && page.after === state.after)
      )
        throw new ListLocalError("invalid_pull_response");
      const map = new Map(canonical.map((doc) => [listResourceKey(doc.resource, doc.id), doc]));
      for (const document of page.documents) map.set(listResourceKey(document.resource, document.id), document);
      if (!page.has_more) {
        const allowed = new Set(page.accessible_source_ids);
        canonical = [...map.values()].filter((doc) => allowed.has(doc.source_id));
      } else canonical = [...map.values()];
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
    canonical: ListSyncDocument[],
    until: number,
    baseline: ReplicaBaseline,
  ) {
    // Older checkpoints have no marker: reconcile their already-accessible lists
    // too. Keep the normal cursor and every queued operation intact. The existing
    // authorized feed supplies historical versions; only missing sources merge.
    const pending = new Set(state.accessible.filter((id) => !state.hydrated?.includes(id)));
    if (!pending.size) return canonical;
    const complete = new Set(pending);
    let after = 0;
    for (let pages = 0; ;) {
      if (++pages > 1000) throw new ListLocalError("sync_page_limit");
      const page = await transport.pull({ after, until, limit: 100 });
      if (
        page.documents.length > 100 ||
        page.after < after ||
        page.until !== until ||
        page.after > until ||
        (page.has_more && page.after === after)
      )
        throw new ListLocalError("invalid_pull_response");
      const allowed = new Set(page.accessible_source_ids);
      for (const id of complete) if (!allowed.has(id)) complete.delete(id);
      const map = new Map(
        canonical
          .filter((doc) => allowed.has(doc.source_id))
          .map((doc) => [listResourceKey(doc.resource, doc.id), doc]),
      );
      for (const document of page.documents) {
        if (!pending.has(document.source_id) || !allowed.has(document.source_id)) continue;
        const key = listResourceKey(document.resource, document.id),
          previous = map.get(key);
        if (!previous || document.version >= previous.version) map.set(key, document);
      }
      canonical = [...map.values()];
      state.accessible = page.accessible_source_ids;
      state.hydrated = (state.hydrated ?? []).filter((id) => allowed.has(id));
      if (!page.has_more) state.hydrated.push(...complete);
      // Publish the marker only after the documents are durable. An interruption
      // replays this bounded read; IDs/versions merge rather than append duplicates.
      await saveDocs(canonical, baseline);
      await writeMeta("checkpoint", state);
      if (!page.has_more) return canonical;
      after = page.after;
    }
  }
  async function write(change: ListLocalChange) {
    return lock(async () => {
      check();
      const state = await checkpoint();
      if (!state.ready) throw new ListLocalError("initial_sync_required");
      const current = await projected(),
        at = new Date().toISOString();
      applyListLocalChange(current, change, at, true, options.userId);
      const operationId = crypto.randomUUID(),
        entries = await readQueue(),
        resource = resourceOf(change);
      const before = current.find((doc) => doc.resource === resource && doc.id === change.id) ?? null;
      const previous = entries.filter(({ entry }) => keyOf(entry.change) === keyOf(change)).at(-1)?.entry;
      const master = (await readDocs()).find((doc) => doc.resource === resource && doc.id === change.id) ?? null;
      const entry: PendingListChange = {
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
      first.entry.wire = listSyncOperationSchema.parse({
        ...first.entry.change,
        operation_id: first.entry.operationId,
        base_version: base,
      });
      first.row.value = await vault.encrypt(first.entry, "outbox", first.entry.operationId);
      await outbox.put(first.row);
    }
    let result;
    try {
      result = await transport.push(first.entry.wire);
    } catch (error) {
      if (error instanceof ListLocalError && [400, 404, 409, 422].includes(error.status ?? 0)) {
        first.entry.problem = error.code;
        first.row.value = await vault.encrypt(first.entry, "outbox", first.entry.operationId);
        await outbox.put(first.row);
        return true;
      }
      throw error;
    }
    if (result.status === "conflict") {
      first.entry.current = result.current;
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
      const changed = acknowledgeReplicaReceipt(entries, current.entry.operationId, result.version);
      await Promise.all(
        changed.map(async (item) => {
          item.row.value = await vault.encrypt(item.entry, "outbox", item.entry.operationId);
        }),
      );
      await outbox.bulkPut(changed.map((item) => item.row));
    });
    return true;
  }
  function sync() {
    if (synchronization) return synchronization;
    const run = async () => {
      check();
      if ((await transport.authenticate()) !== options.userId) throw new ListLocalError("account_mismatch");
      await pullAll();
      while (await pushOne()) await pullAll();
      await pullAll();
    };
    synchronization = syncLock(run).finally(() => {
      synchronization = undefined;
    });
    return synchronization;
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
    keyOfDocument: (document) => listResourceKey(document.resource, document.id),
    apply: (documents, change, at) => applyListLocalChange(documents, change, at, false, options.userId),
    canReapply: (change, current) =>
      change.type === "completion.set" || (change.type !== "item.create" && !current?.deleted),
    commit: async (plan) => {
      const replacement = plan.replacement
        ? {
            ...plan.replacement.row,
            operationId: plan.replacement.entry.operationId,
            key: keyOf(plan.replacement.entry.change),
            value: await vault.encrypt(plan.replacement.entry, "outbox", plan.replacement.entry.operationId),
          }
        : null;
      const updates = await Promise.all(
        plan.updates.map(async (update) => ({
          ...update.row,
          value: await vault.encrypt(update.entry, "outbox", update.entry.operationId),
        })),
      );
      const archiveId = `recovery:${plan.selected.entry.operationId}`;
      const archiveValue = await vault.encrypt(plan.archive, "meta", archiveId);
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
      return lock(() => projected());
    },
    async sources() {
      return listSources(await this.documents());
    },
    async doneKeys(prefix = "") {
      return listDoneKeys(await this.documents(), prefix);
    },
    async authors(prefix = "") {
      return Object.fromEntries(
        (await this.documents())
          .filter(
            (doc): doc is Extract<ListSyncDocument, { resource: "completion"; deleted: false }> =>
              doc.resource === "completion" && !doc.deleted && doc.id.includes(prefix),
          )
          .map((doc) => [doc.id, doc.data.user_id]),
      );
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
      localStorage.setItem("eut.list.session", user.id);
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

export type ListLocalStore = Awaited<ReturnType<typeof openListLocal>>;
export { ListLocalError } from "./transport";
