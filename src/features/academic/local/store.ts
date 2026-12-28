import { replicaBaseline, replicaDelta, type ReplicaBaseline } from "@/lib/replicaDocs";
import { hydrateAccessibleSources, keepHydrated } from "../../local/hydration";
import { Dexie } from "dexie";
import type { User } from "../../../../shared/types";
import {
  academicSyncOperationSchema,
  type AcademicSyncDocument,
  type AcademicSyncOperation,
  type AcademicSyncResult,
} from "../../../../shared/academic/sync";
import {
  applyAcademicLocalChange,
  academicAuthors,
  academicDoneKeys,
  academicResourceKey,
  academicSources,
  type AcademicLocalChange,
} from "./model";
import { academicHttpTransport, AcademicLocalError, type AcademicSyncTransport } from "./transport";
import { academicLocalNamespace, openAcademicVault, type AcademicEnvelope } from "./vault";
export type { AcademicLocalChange } from "../../../../shared/academic/sync";

type Row = { key: string; value: AcademicEnvelope };
type Queue = { sequence?: number; operationId: string; key: string; value: AcademicEnvelope };
type Meta = { id: string; value: AcademicEnvelope };
type Checkpoint = { after: number; until?: number; ready: boolean; accessible: string[]; hydrated?: string[] };
export type PendingAcademicChange = {
  operationId: string;
  change: AcademicLocalChange;
  at: string;
  problem: string | null;
  baseVersion: number | null;
  dependsOn: string | null;
  wire: AcademicSyncOperation | null;
  receiptVersion: number | null;
  current?: AcademicSyncDocument | null;
};
const resourceOf = (change: AcademicLocalChange) =>
  change.type.startsWith("source.") || change.type.endsWith(".config")
    ? "source"
    : (change.type.split(".")[0] as "source" | "item" | "completion");
const keyOf = (change: AcademicLocalChange) => academicResourceKey(resourceOf(change), change.id);

export async function openAcademicLocal(options: {
  userId: string;
  deviceId: string;
  transport?: AcademicSyncTransport;
}) {
  if (!globalThis.indexedDB || !globalThis.crypto?.subtle) throw new AcademicLocalError("local_storage_unsupported");
  const transport = options.transport ?? academicHttpTransport(options.userId),
    namespace = await academicLocalNamespace(options.userId, options.deviceId),
    db = new Dexie(namespace);
  db.version(1).stores({ meta: "id", docs: "key", outbox: "++sequence,&operationId,key" });
  await db.open();
  const vault = await openAcademicVault(namespace);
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
    if (closed) throw new AcademicLocalError("closed");
  };
  const readMeta = async <T>(id: string) => {
    const row = await meta.get(id);
    return row ? vault.decrypt<T>(row.value, "meta", id) : null;
  };
  const writeMeta = async (id: string, value: unknown) =>
    meta.put({ id, value: await vault.encrypt(value, "meta", id) });
  const readDocs = async () =>
    Promise.all((await docs.toArray()).map((row) => vault.decrypt<AcademicSyncDocument>(row.value, "docs", row.key)));
  const readQueue = async () =>
    Promise.all(
      (await outbox.orderBy("sequence").toArray()).map(async (row) => ({
        row,
        entry: await vault.decrypt<PendingAcademicChange>(row.value, "outbox", row.operationId),
      })),
    );
  const checkpoint = async () =>
    (await readMeta<Checkpoint>("checkpoint")) ?? { after: 0, ready: false, accessible: [] };
  const docKey = (doc: AcademicSyncDocument) => academicResourceKey(doc.resource, doc.id);
  const saveDocs = async (values: AcademicSyncDocument[], baseline?: ReplicaBaseline) => {
    const delta = replicaDelta(values, docKey, baseline);
    const rows = await Promise.all(
      delta.changed.map(async (value) => {
        const key = academicResourceKey(value.resource, value.id);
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
        result = applyAcademicLocalChange(result, entry.change, entry.at, false, options.userId);
    return result;
  };
  async function pullAll() {
    let state = await checkpoint(),
      canonical = await readDocs(),
      baseline = replicaBaseline(canonical, docKey);
    for (let pages = 0; ;) {
      if (++pages > 1000) throw new AcademicLocalError("sync_page_limit");
      const page = await transport.pull({ after: state.after, until: state.until, limit: 100 });
      if (
        page.documents.length > 100 ||
        page.after < state.after ||
        page.until < page.after ||
        (state.until !== undefined && page.until !== state.until) ||
        (page.has_more && page.after === state.after)
      )
        throw new AcademicLocalError("invalid_pull_response");
      const map = new Map(canonical.map((doc) => [academicResourceKey(doc.resource, doc.id), doc]));
      for (const doc of page.documents) map.set(academicResourceKey(doc.resource, doc.id), doc);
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
          error: (code) => new AcademicLocalError(code),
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
  async function write(change: AcademicLocalChange) {
    return lock(async () => {
      check();
      const state = await checkpoint();
      if (!state.ready) throw new AcademicLocalError("initial_sync_required");
      const current = await projected(),
        at = new Date().toISOString();
      applyAcademicLocalChange(current, change, at, true, options.userId);
      const operationId = crypto.randomUUID(),
        entries = await readQueue(),
        resource = resourceOf(change),
        previous = entries.filter(({ entry }) => keyOf(entry.change) === keyOf(change)).at(-1)?.entry,
        master = (await readDocs()).find((doc) => doc.resource === resource && doc.id === change.id) ?? null;
      const sourceChange = change.type === "source.update" || change.type.endsWith(".config");
      const baseVersion = sourceChange
        ? master?.resource === "source" && !master.deleted
          ? master.data.config_version
          : null
        : (previous?.receiptVersion ?? master?.version ?? null);
      const entry: PendingAcademicChange = {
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
      const resource = resourceOf(first.entry.change);
      const master = (await readDocs()).find((doc) => doc.resource === resource && doc.id === first.entry.change.id);
      const sourceChange = first.entry.change.type === "source.update" || first.entry.change.type.endsWith(".config");
      const base =
        first.entry.change.type === "item.create"
          ? null
          : (first.entry.baseVersion ??
            (master?.resource === "source" && !master.deleted && sourceChange
              ? master.data.config_version
              : master?.version) ??
            null);
      first.entry.wire = academicSyncOperationSchema.parse({
        ...first.entry.change,
        operation_id: first.entry.operationId,
        base_version: base,
      });
      first.row.value = await vault.encrypt(first.entry, "outbox", first.entry.operationId);
      await outbox.put(first.row);
    }
    let result: AcademicSyncResult;
    try {
      result = await transport.push(first.entry.wire);
    } catch (error) {
      if (error instanceof AcademicLocalError && [400, 404, 409, 422].includes(error.status ?? 0)) {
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
          const sourceChange =
            successor.entry.change.type === "source.update" || successor.entry.change.type.endsWith(".config");
          successor.entry.dependsOn = null;
          successor.entry.baseVersion = sourceChange ? (result.config_version ?? result.version) : result.version;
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
      if ((await transport.authenticate()) !== options.userId) throw new AcademicLocalError("account_mismatch");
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
  return {
    write,
    sync,
    async documents() {
      return lock(projected);
    },
    async sources() {
      return academicSources(await this.documents());
    },
    async doneKeys(prefix = "") {
      return academicDoneKeys(await this.documents(), prefix);
    },
    async authors(prefix = "") {
      return academicAuthors(await this.documents(), prefix);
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
      localStorage.setItem("eut.academic.session", user.id);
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
export type AcademicLocalStore = Awaited<ReturnType<typeof openAcademicLocal>>;
export { AcademicLocalError } from "./transport";
