import { replicaBaseline, replicaDelta, type ReplicaBaseline } from "@/lib/replicaDocs";
import { hydrateAccessibleSources, keepHydrated } from "../../local/hydration";
import { Dexie } from "dexie";
import { readingDependsOn } from "./causality";
import type { User } from "../../../../shared/types";
import {
  readingSyncOperationSchema,
  type ReadingSyncDocument,
  type ReadingSyncOperation,
  type ReadingSyncResource,
} from "../../../../shared/reading/sync";
import {
  applyReadingLocalChange,
  readingDoneKeys,
  readingFlags,
  readingResourceKey,
  readingSources,
  readingTracks,
  type ReadingLocalChange,
} from "./model";
import { readingHttpTransport, ReadingLocalError, type ReadingSyncTransport } from "./transport";
import { openReadingVault, readingLocalNamespace, type ReadingEnvelope } from "./vault";
import { acknowledgeReplicaReceipt, createReplicaRecoveryActions } from "../../local/recovery";
export type { ReadingLocalChange } from "./model";
type Row = { key: string; value: ReadingEnvelope };
type Queue = { sequence?: number; operationId: string; key: string; value: ReadingEnvelope };
type Meta = { id: string; value: ReadingEnvelope };
type Checkpoint = { after: number; until?: number; ready: boolean; accessible: string[]; hydrated?: string[] };
export type PendingReadingChange = {
  operationId: string;
  change: ReadingLocalChange;
  at: string;
  problem: string | null;
  baseVersion: number | null;
  dependsOn: string | null;
  wire: ReadingSyncOperation | null;
  receiptVersion: number | null;
  current?: ReadingSyncDocument | null;
};
const resourceOf = (change: ReadingLocalChange) => change.type.split(".")[0] as ReadingSyncResource;
const keyOf = (change: ReadingLocalChange) => readingResourceKey(resourceOf(change), change.id);
export async function openReadingLocal(options: {
  userId: string;
  deviceId: string;
  transport?: ReadingSyncTransport;
}) {
  if (!globalThis.indexedDB || !globalThis.crypto?.subtle) throw new ReadingLocalError("local_storage_unsupported");
  const transport = options.transport ?? readingHttpTransport(options.userId),
    namespace = await readingLocalNamespace(options.userId, options.deviceId),
    db = new Dexie(namespace);
  db.version(1).stores({ meta: "id", docs: "key", outbox: "++sequence,&operationId,key" });
  await db.open();
  const vault = await openReadingVault(namespace);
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
    if (closed) throw new ReadingLocalError("closed");
  };
  const readMeta = async <T>(id: string) => {
    const row = await meta.get(id);
    return row ? vault.decrypt<T>(row.value, "meta", id) : null;
  };
  const writeMeta = async (id: string, value: unknown) =>
    meta.put({ id, value: await vault.encrypt(value, "meta", id) });
  const readDocs = async () =>
    Promise.all((await docs.toArray()).map((row) => vault.decrypt<ReadingSyncDocument>(row.value, "docs", row.key)));
  const readQueue = async () =>
    Promise.all(
      (await outbox.orderBy("sequence").toArray()).map(async (row) => ({
        row,
        entry: await vault.decrypt<PendingReadingChange>(row.value, "outbox", row.operationId),
      })),
    );
  const checkpoint = async () =>
    (await readMeta<Checkpoint>("checkpoint")) ?? { after: 0, ready: false, accessible: [] };
  const docKey = (doc: ReadingSyncDocument) => readingResourceKey(doc.resource, doc.id);
  const saveDocs = async (values: ReadingSyncDocument[], baseline?: ReplicaBaseline) => {
    const delta = replicaDelta(values, docKey, baseline);
    const rows = await Promise.all(
      delta.changed.map(async (value) => {
        const key = readingResourceKey(value.resource, value.id);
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
        result = applyReadingLocalChange(result, entry.change, entry.at, false, options.userId);
    return result;
  };
  async function pullAll() {
    let state = await checkpoint(),
      canonical = await readDocs(),
      baseline = replicaBaseline(canonical, docKey);
    for (let pages = 0; ;) {
      if (++pages > 1000) throw new ReadingLocalError("sync_page_limit");
      const page = await transport.pull({ after: state.after, until: state.until, limit: 100 });
      if (
        page.documents.length > 100 ||
        page.after < state.after ||
        page.until < page.after ||
        (state.until !== undefined && page.until !== state.until) ||
        (page.has_more && page.after === state.after)
      )
        throw new ReadingLocalError("invalid_pull_response");
      const map = new Map(canonical.map((doc) => [readingResourceKey(doc.resource, doc.id), doc]));
      for (const doc of page.documents) map.set(readingResourceKey(doc.resource, doc.id), doc);
      canonical = page.has_more
        ? [...map.values()]
        : [...map.values()].filter((doc) => page.accessible_source_ids.includes(doc.source_id));
      state = {
        after: page.after,
        until: page.has_more ? page.until : undefined,
        ready: !page.has_more,
        accessible: page.accessible_source_ids,
        hydrated: keepHydrated(state, page.accessible_source_ids),
      };
      await saveDocs(canonical, baseline);
      await writeMeta("checkpoint", state);
      if (!page.has_more) {
        canonical = await hydrateAccessibleSources({
          state,
          canonical,
          until: page.until,
          pull: (query) => transport.pull(query),
          key: docKey,
          save: async (docs) => {
            await saveDocs(docs, baseline);
            await writeMeta("checkpoint", state);
          },
          error: (code) => new ReadingLocalError(code),
        });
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
  async function write(change: ReadingLocalChange) {
    return lock(async () => {
      check();
      const state = await checkpoint();
      if (!state.ready) throw new ReadingLocalError("initial_sync_required");
      const current = await projected(),
        at = new Date().toISOString();
      applyReadingLocalChange(current, change, at, true, options.userId);
      const operationId = crypto.randomUUID(),
        entries = await readQueue(),
        resource = resourceOf(change),
        previous = entries.filter(({ entry }) => keyOf(entry.change) === keyOf(change)).at(-1)?.entry,
        dependency = entries.filter(({ entry }) => readingDependsOn(change, entry.change)).at(-1)?.entry,
        master = (await readDocs()).find((doc) => doc.resource === resource && doc.id === change.id) ?? null;
      const entry: PendingReadingChange = {
        operationId,
        change,
        at,
        baseVersion:
          dependency && keyOf(dependency.change) !== keyOf(change)
            ? null
            : (previous?.receiptVersion ?? master?.version ?? null),
        dependsOn: dependency && dependency.receiptVersion === null ? dependency.operationId : null,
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
      const resource = resourceOf(first.entry.change),
        create = first.entry.change.type === "item.create" || first.entry.change.type === "track.create";
      const base = create
        ? null
        : (first.entry.baseVersion ??
          (await readDocs()).find((doc) => doc.resource === resource && doc.id === first.entry.change.id)?.version ??
          null);
      first.entry.wire = readingSyncOperationSchema.parse({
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
      for (const item of changed) {
        if (
          item.entry.operationId !== first.entry.operationId &&
          keyOf(item.entry.change) !== keyOf(first.entry.change)
        )
          item.entry.baseVersion = null;
      }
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
      if ((await transport.authenticate()) !== options.userId) throw new ReadingLocalError("account_mismatch");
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
  const recovery = createReplicaRecoveryActions({
    syncLock,
    userId: options.userId,
    authenticate: () => transport.authenticate(),
    pullAll,
    lock,
    readQueue,
    readDocuments: readDocs,
    keyOfChange: keyOf,
    keyOfDocument: (doc) => readingResourceKey(doc.resource, doc.id),
    apply: (documents, change, at) => applyReadingLocalChange(documents, change, at, false, options.userId),
    canReapply: (change, current) =>
      change.type === "completion.set" ||
      change.type === "flag.set" ||
      change.type === "daily.set" ||
      (change.type !== "item.create" && change.type !== "track.create" && !!current && !current.deleted),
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
      return readingSources(await this.documents());
    },
    async tracks(sourceId: string, localDate: string) {
      return readingTracks(await this.documents(), sourceId, localDate);
    },
    async doneKeys(prefix = "") {
      return readingDoneKeys(await this.documents(), prefix);
    },
    async flags(sourceId: string) {
      return readingFlags(await this.documents(), sourceId);
    },
    async authors(prefix = "") {
      return Object.fromEntries(
        (await this.documents())
          .filter(
            (doc): doc is Extract<ReadingSyncDocument, { resource: "completion"; deleted: false }> =>
              doc.resource === "completion" && !doc.deleted && (prefix === "" || doc.id.startsWith(prefix)),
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
      localStorage.setItem("eut.reading.session", user.id);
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
export type ReadingLocalStore = Awaited<ReturnType<typeof openReadingLocal>>;
export { ReadingLocalError } from "./transport";
