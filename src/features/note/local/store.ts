import { replicaBaseline, replicaDelta, type ReplicaBaseline } from "@/lib/replicaDocs";
import { Dexie } from "dexie";
import type { User } from "../../../../shared/types";
import {
  noteSyncOperationSchema,
  type NoteSyncDocument,
  type NoteSyncOperation,
  type NoteSyncResult,
} from "../../../../shared/note/sync";
import { applyNoteLocalChange, noteSources, type NoteLocalChange } from "./model";
import { noteHttpTransport, NoteLocalError, type NoteSyncTransport } from "./transport";
import { noteLocalNamespace, openNoteVault, type NoteEnvelope } from "./vault";
export type { NoteLocalChange } from "../../../../shared/note/sync";
type Row = { key: string; value: NoteEnvelope };
type Queue = { sequence?: number; operationId: string; key: string; value: NoteEnvelope };
type Meta = { id: string; value: NoteEnvelope };
type Checkpoint = { after: number; until?: number; ready: boolean; accessible: string[]; hydrated?: string[] };
export type PendingNoteChange = {
  operationId: string;
  change: NoteLocalChange;
  at: string;
  problem: string | null;
  baseVersion: number | null;
  dependsOn: string | null;
  wire: NoteSyncOperation | null;
  receiptVersion: number | null;
  current?: NoteSyncDocument | null;
};
const resourceOf = (change: NoteLocalChange) =>
  change.type.startsWith("source.") ? "source" : ("item" as "source" | "item");
const keyOf = (change: NoteLocalChange) => JSON.stringify([resourceOf(change), change.id]);
export async function openNoteLocal(options: { userId: string; deviceId: string; transport?: NoteSyncTransport }) {
  if (!globalThis.indexedDB || !globalThis.crypto?.subtle) throw new NoteLocalError("local_storage_unsupported");
  const transport = options.transport ?? noteHttpTransport(options.userId),
    namespace = await noteLocalNamespace(options.userId, options.deviceId),
    db = new Dexie(namespace);
  db.version(1).stores({ meta: "id", docs: "key", outbox: "++sequence,&operationId,key" });
  await db.open();
  const vault = await openNoteVault(namespace),
    docs = db.table<Row, string>("docs"),
    outbox = db.table<Queue, number>("outbox"),
    meta = db.table<Meta, string>("meta");
  let closed = false,
    running: Promise<void> | undefined;
  const lock = async <T>(fn: () => Promise<T>) =>
    navigator.locks ? navigator.locks.request(`${namespace}:local`, fn) : fn();
  const syncLock = async <T>(fn: () => Promise<T>) =>
    navigator.locks ? navigator.locks.request(`${namespace}:sync`, fn) : fn();
  const check = () => {
    if (closed) throw new NoteLocalError("closed");
  };
  const readMeta = async <T>(id: string) => {
    const row = await meta.get(id);
    return row ? vault.decrypt<T>(row.value, "meta", id) : null;
  };
  const writeMeta = async (id: string, value: unknown) =>
    meta.put({ id, value: await vault.encrypt(value, "meta", id) });
  const readDocs = async () =>
    Promise.all((await docs.toArray()).map((row) => vault.decrypt<NoteSyncDocument>(row.value, "docs", row.key)));
  const readQueue = async () =>
    Promise.all(
      (await outbox.orderBy("sequence").toArray()).map(async (row) => ({
        row,
        entry: await vault.decrypt<PendingNoteChange>(row.value, "outbox", row.operationId),
      })),
    );
  const checkpoint = async () =>
    (await readMeta<Checkpoint>("checkpoint")) ?? { after: 0, ready: false, accessible: [] };
  const docKey = (doc: NoteSyncDocument) => JSON.stringify([doc.resource, doc.id]);
  const saveDocs = async (values: NoteSyncDocument[], baseline?: ReplicaBaseline) => {
    const delta = replicaDelta(values, docKey, baseline);
    const rows = await Promise.all(
      delta.changed.map(async (value) => {
        const key = JSON.stringify([value.resource, value.id]);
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
        result = applyNoteLocalChange(result, entry.change, false, options.userId);
    return result;
  };
  async function pullAll() {
    let state = await checkpoint(),
      canonical = await readDocs(),
      baseline = replicaBaseline(canonical, docKey);
    for (let pages = 0; ;) {
      if (++pages > 1000) throw new NoteLocalError("sync_page_limit");
      const page = await transport.pull({ after: state.after, until: state.until, limit: 100 });
      if (
        page.documents.length > 100 ||
        page.after < state.after ||
        page.until < page.after ||
        (state.until !== undefined && page.until !== state.until) ||
        (page.has_more && page.after === state.after)
      )
        throw new NoteLocalError("invalid_pull_response");
      const map = new Map(canonical.map((doc) => [JSON.stringify([doc.resource, doc.id]), doc]));
      for (const doc of page.documents) map.set(JSON.stringify([doc.resource, doc.id]), doc);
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
    canonical: NoteSyncDocument[],
    until: number,
    baseline: ReplicaBaseline,
  ) {
    // No marker in legacy checkpoints: recover already-accessible notes as well.
    // This authorized feed read never resets the delta cursor or queued intentions.
    const pending = new Set(state.accessible.filter((id) => !state.hydrated?.includes(id)));
    if (!pending.size) return canonical;
    const complete = new Set(pending);
    let after = 0;
    for (let pages = 0; ;) {
      if (++pages > 1000) throw new NoteLocalError("sync_page_limit");
      const page = await transport.pull({ after, until, limit: 100 });
      if (
        page.documents.length > 100 ||
        page.after < after ||
        page.until !== until ||
        page.after > until ||
        (page.has_more && page.after === after)
      )
        throw new NoteLocalError("invalid_pull_response");
      const allowed = new Set(page.accessible_source_ids);
      for (const id of complete) if (!allowed.has(id)) complete.delete(id);
      const map = new Map(
        canonical
          .filter((doc) => allowed.has(doc.source_id))
          .map((doc) => [JSON.stringify([doc.resource, doc.id]), doc]),
      );
      for (const doc of page.documents) {
        if (!pending.has(doc.source_id) || !allowed.has(doc.source_id)) continue;
        const key = JSON.stringify([doc.resource, doc.id]),
          previous = map.get(key);
        if (!previous || doc.version >= previous.version) map.set(key, doc);
      }
      canonical = [...map.values()];
      state.accessible = page.accessible_source_ids;
      state.hydrated = (state.hydrated ?? []).filter((id) => allowed.has(id));
      if (!page.has_more) state.hydrated.push(...complete);
      // Persist documents before the marker. An interrupted scan safely replays
      // from zero, merging IDs/versions, including tombstones, without duplicates.
      await saveDocs(canonical, baseline);
      await writeMeta("checkpoint", state);
      if (!page.has_more) return canonical;
      after = page.after;
    }
  }
  async function write(change: NoteLocalChange) {
    return lock(async () => {
      check();
      if (!(await checkpoint()).ready) throw new NoteLocalError("initial_sync_required");
      const current = await projected(),
        at = new Date().toISOString();
      applyNoteLocalChange(current, change, true, options.userId);
      const operationId = crypto.randomUUID(),
        entries = await readQueue(),
        resource = resourceOf(change),
        previous = entries.filter(({ entry }) => keyOf(entry.change) === keyOf(change)).at(-1)?.entry,
        master = (await readDocs()).find((doc) => doc.resource === resource && doc.id === change.id) ?? null,
        sourceChange = change.type === "source.update",
        baseVersion = sourceChange
          ? master?.resource === "source" && !master.deleted
            ? master.data.config_version
            : null
          : (previous?.receiptVersion ?? master?.version ?? null);
      const entry: PendingNoteChange = {
        operationId,
        change,
        at,
        baseVersion,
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
      const master = (await readDocs()).find(
        (doc) => doc.resource === resourceOf(first.entry.change) && doc.id === first.entry.change.id,
      );
      const base =
        first.entry.change.type === "item.create"
          ? null
          : (first.entry.baseVersion ??
            (master?.resource === "source" && !master.deleted && first.entry.change.type === "source.update"
              ? master.data.config_version
              : master?.version) ??
            null);
      first.entry.wire = noteSyncOperationSchema.parse({
        ...first.entry.change,
        operation_id: first.entry.operationId,
        base_version: base,
      });
      first.row.value = await vault.encrypt(first.entry, "outbox", first.entry.operationId);
      await outbox.put(first.row);
    }
    let result: NoteSyncResult;
    try {
      result = await transport.push(first.entry.wire);
    } catch (error) {
      if (error instanceof NoteLocalError && [400, 404, 409, 422].includes(error.status ?? 0)) {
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
      current.entry.receiptVersion = result.version;
      const changed = [current];
      for (const successor of entries)
        if (successor.entry.dependsOn === current.entry.operationId) {
          successor.entry.dependsOn = null;
          successor.entry.baseVersion =
            successor.entry.change.type === "source.update"
              ? (result.config_version ?? result.version)
              : result.version;
          successor.row.value = await vault.encrypt(successor.entry, "outbox", successor.entry.operationId);
          changed.push(successor);
        }
      current.row.value = await vault.encrypt(current.entry, "outbox", current.entry.operationId);
      await outbox.bulkPut(changed.map((entry) => entry.row));
    });
    return true;
  }
  function sync() {
    if (running) return running;
    const run = async () => {
      check();
      if ((await transport.authenticate()) !== options.userId) throw new NoteLocalError("account_mismatch");
      await pullAll();
      while (await pushOne()) await pullAll();
      await pullAll();
    };
    running = syncLock(run).finally(() => {
      running = undefined;
    });
    return running;
  }
  return {
    write,
    sync,
    async documents() {
      return lock(projected);
    },
    async sources() {
      return noteSources(await this.documents());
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
      localStorage.setItem("eut.note.session", user.id);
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
export type NoteLocalStore = Awaited<ReturnType<typeof openNoteLocal>>;
export { NoteLocalError } from "./transport";
