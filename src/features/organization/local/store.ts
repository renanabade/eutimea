import { replicaBaseline, replicaDelta, type ReplicaBaseline } from "@/lib/replicaDocs";
import { Dexie } from "dexie";
import {
  organizationSyncOperationSchema,
  type OrganizationDocument,
  type OrganizationLocalChange,
  type OrganizationResult,
  type OrganizationSyncOperation,
} from "../../../../shared/organization/sync";
import { applyOrganizationLocalChange, organizationKey, organizationView, projectOrganizationDocuments } from "./model";
import { organizationHttpTransport, OrganizationLocalError, type OrganizationSyncTransport } from "./transport";
import { openOrganizationVault, organizationLocalNamespace, type OrganizationEnvelope } from "./vault";
export type { OrganizationLocalChange } from "../../../../shared/organization/sync";
type Row = { key: string; value: OrganizationEnvelope };
type Queue = { sequence?: number; operationId: string; key: string; value: OrganizationEnvelope };
type Meta = { id: string; value: OrganizationEnvelope };
type Checkpoint = { after: number; until?: number; ready: boolean };
export type PendingOrganizationChange = {
  operationId: string;
  change: OrganizationLocalChange;
  at: string;
  problem: string | null;
  baseVersion: number | null;
  dependsOn: string | null;
  wire: OrganizationSyncOperation | null;
  receiptVersion: number | null;
  current?: OrganizationDocument | null;
};
const resourceOf = (change: OrganizationLocalChange) =>
  change.type.startsWith("category.")
    ? ("category" as const)
    : change.type.startsWith("scenario.")
      ? ("scenario" as const)
      : ("active" as const);
const keyOf = (change: OrganizationLocalChange) => organizationKey(resourceOf(change), change.id);
export async function openOrganizationLocal(options: {
  userId: string;
  deviceId: string;
  transport?: OrganizationSyncTransport;
}) {
  if (!globalThis.indexedDB || !globalThis.crypto?.subtle)
    throw new OrganizationLocalError("local_storage_unsupported");
  const transport = options.transport ?? organizationHttpTransport(options.userId),
    namespace = await organizationLocalNamespace(options.userId, options.deviceId),
    db = new Dexie(namespace);
  db.version(1).stores({ meta: "id", docs: "key", outbox: "++sequence,&operationId,key" });
  await db.open();
  const vault = await openOrganizationVault(namespace);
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
    if (closed) throw new OrganizationLocalError("closed");
  };
  const readMeta = async <T>(id: string) => {
    const row = await meta.get(id);
    return row ? vault.decrypt<T>(row.value, "meta", id) : null;
  };
  const writeMeta = async (id: string, value: unknown) =>
    meta.put({ id, value: await vault.encrypt(value, "meta", id) });
  const readDocs = async () =>
    Promise.all((await docs.toArray()).map((row) => vault.decrypt<OrganizationDocument>(row.value, "docs", row.key)));
  const readQueue = async () =>
    Promise.all(
      (await outbox.orderBy("sequence").toArray()).map(async (row) => ({
        row,
        entry: await vault.decrypt<PendingOrganizationChange>(row.value, "outbox", row.operationId),
      })),
    );
  const checkpoint = async () => (await readMeta<Checkpoint>("checkpoint")) ?? { after: 0, ready: false };
  const docKey = (doc: OrganizationDocument) => organizationKey(doc.resource, doc.id);
  const saveDocs = async (values: OrganizationDocument[], baseline?: ReplicaBaseline) => {
    const delta = replicaDelta(values, docKey, baseline);
    const rows = await Promise.all(
      delta.changed.map(async (value) => {
        const key = organizationKey(value.resource, value.id);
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
    const [rawDocs, rawQueue] = await db.transaction("r", docs, outbox, () =>
      Promise.all([docs.toArray(), outbox.orderBy("sequence").toArray()]),
    );
    const canonical = await Promise.all(
      rawDocs.map((row) => vault.decrypt<OrganizationDocument>(row.value, "docs", row.key)),
    );
    const pending = await Promise.all(
      rawQueue.map((row) => vault.decrypt<PendingOrganizationChange>(row.value, "outbox", row.operationId)),
    );
    return projectOrganizationDocuments(canonical, pending, options.userId);
  };
  async function pullAll() {
    let state = await checkpoint(),
      canonical = await readDocs(),
      baseline = replicaBaseline(canonical, docKey);
    for (let pages = 0; ;) {
      if (++pages > 1000) throw new OrganizationLocalError("sync_page_limit");
      const page = await transport.pull({ after: state.after, until: state.until, limit: 100 });
      if (
        page.documents.length > 100 ||
        page.after < state.after ||
        page.until < page.after ||
        (state.until !== undefined && page.until !== state.until) ||
        (page.has_more && page.after === state.after)
      )
        throw new OrganizationLocalError("invalid_pull_response");
      const map = new Map(canonical.map((doc) => [organizationKey(doc.resource, doc.id), doc]));
      for (const doc of page.documents) map.set(organizationKey(doc.resource, doc.id), doc);
      canonical = [...map.values()];
      state = { after: page.after, until: page.has_more ? page.until : undefined, ready: !page.has_more };
      await saveDocs(canonical, baseline);
      await writeMeta("checkpoint", state);
      if (!page.has_more) {
        for (const queued of await readQueue()) {
          if (queued.entry.receiptVersion === null) continue;
          const confirmed = map.get(keyOf(queued.entry.change));
          if (confirmed && confirmed.version >= queued.entry.receiptVersion) await outbox.delete(queued.row.sequence!);
        }
        return;
      }
    }
  }
  async function write(change: OrganizationLocalChange) {
    return lock(async () => {
      check();
      if (!(await checkpoint()).ready) throw new OrganizationLocalError("initial_sync_required");
      applyOrganizationLocalChange(await projected(), change, options.userId);
      const entries = await readQueue(),
        operationId = crypto.randomUUID(),
        previous = entries.filter(({ entry }) => keyOf(entry.change) === keyOf(change)).at(-1)?.entry,
        master = (await readDocs()).find((doc) => organizationKey(doc.resource, doc.id) === keyOf(change));
      let structural: PendingOrganizationChange | undefined;
      const referenced =
        change.type.startsWith("category.") && "data" in change && "parent_id" in change.data
          ? change.data.parent_id
          : change.type === "active.set"
            ? change.data.scenario_id
            : null;
      if (referenced)
        structural = entries.find(
          ({ entry }) => entry.change.id === referenced && entry.change.type.endsWith(".create"),
        )?.entry;
      const entry: PendingOrganizationChange = {
        operationId,
        change,
        at: new Date().toISOString(),
        problem: null,
        baseVersion: change.type.endsWith(".create") ? null : (previous?.receiptVersion ?? master?.version ?? null),
        dependsOn:
          previous && previous.receiptVersion === null
            ? previous.operationId
            : structural && structural.receiptVersion === null
              ? structural.operationId
              : null,
        wire: null,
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
      first.entry.wire = organizationSyncOperationSchema.parse({
        ...first.entry.change,
        operation_id: first.entry.operationId,
        base_version: first.entry.change.type.endsWith(".create") ? null : first.entry.baseVersion,
      });
      first.row.value = await vault.encrypt(first.entry, "outbox", first.entry.operationId);
      await outbox.put(first.row);
    }
    let result: OrganizationResult;
    try {
      result = await transport.push(first.entry.wire);
    } catch (error) {
      if (error instanceof OrganizationLocalError && [400, 404, 409, 422].includes(error.status ?? 0)) {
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
      const entries = await readQueue(),
        current = entries.find(({ entry }) => entry.operationId === first.entry.operationId);
      if (!current) return;
      current.entry.receiptVersion = result.version;
      const changed = [current];
      for (const successor of entries)
        if (successor.entry.dependsOn === current.entry.operationId) {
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
  function sync() {
    if (running) return running;
    const run = async () => {
      check();
      if ((await transport.authenticate()) !== options.userId) throw new OrganizationLocalError("account_mismatch");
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
    async view() {
      return organizationView(await this.documents());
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
    async close() {
      closed = true;
      db.close();
    },
  };
}
export type OrganizationLocalStore = Awaited<ReturnType<typeof openOrganizationLocal>>;
export { OrganizationLocalError } from "./transport";
