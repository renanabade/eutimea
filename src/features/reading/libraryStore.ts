import { Dexie } from "dexie";
import { sessionOwner } from "@/lib/sessionOwner";
import {
  applyLibraryChange,
  libraryOperationSchema,
  libraryResource,
  libraryVersion,
  type LibraryChange,
  type LibraryOperation,
  type LibraryResult,
  type ReadingLibrary,
} from "@shared/reading/library";
import { openReadingVault, readingLocalNamespace, type ReadingEnvelope } from "./local/vault";
import {
  buildReplicaRecoveryReview,
  planReplicaRecovery,
  type ReplicaPending,
  type ReplicaRecoveryResolution,
} from "@/features/local/recovery";

type Document = { id: string; version: number; deleted: boolean; data: unknown };
type Entry = ReplicaPending<LibraryChange, Document, LibraryOperation> & { baseVersion: number | null };
type Saved = { sequence?: number; operationId: string; value: ReadingEnvelope };
export interface LibraryTransport {
  authenticate(): Promise<string>;
  read(): Promise<ReadingLibrary>;
  push(op: LibraryOperation): Promise<LibraryResult>;
}
export const libraryHttp = (userId: string): LibraryTransport => {
  const request = async <T>(path: string, body?: unknown): Promise<T> => {
    const response = await fetch("/api" + path, {
      method: body ? "POST" : "GET",
      credentials: "include",
      cache: "no-store",
      headers: { "Content-Type": "application/json", "X-Reading-Account": userId },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok)
      throw new Error(
        response.status === 401
          ? "session_expired"
          : response.status === 404
            ? "not_found"
            : response.status === 422
              ? "invalid_reference"
              : "sync_unavailable",
      );
    return response.json();
  };
  return {
    authenticate: async () => {
      const me = await sessionOwner(AbortSignal.timeout(20000));
      if (!me.ok) throw new Error(me.status === 401 ? "session_expired" : "sync_unavailable");
      if (!me.id) throw new Error("sync_unavailable");
      return me.id;
    },
    read: () => request("/reading/library"),
    push: (op) => request("/reading/library/operations", op),
  };
};
const documents = (s: ReadingLibrary): Document[] => [
  ...s.books.map((b) => ({ id: "book:" + b.id, version: b.version, deleted: false, data: b })),
  ...s.shelves.map((b) => ({ id: "shelf:" + b.id, version: b.version, deleted: false, data: b })),
  ...s.activities.map((b) => ({ id: "activity:" + b.id, version: b.version, deleted: false, data: b })),
  { id: "queue:" + s.queue.id, version: s.queue.version ?? 0, deleted: false, data: s.queue },
];
function fromDocuments(docs: Document[]): ReadingLibrary {
  return {
    books: docs.filter((d) => d.id.startsWith("book:")).map((d) => d.data) as ReadingLibrary["books"],
    shelves: docs.filter((d) => d.id.startsWith("shelf:")).map((d) => d.data) as ReadingLibrary["shelves"],
    activities: docs.filter((d) => d.id.startsWith("activity:")).map((d) => d.data) as ReadingLibrary["activities"],
    queue: docs.find((d) => d.id.startsWith("queue:"))!.data as ReadingLibrary["queue"],
  };
}
export async function openLibraryStore({
  userId,
  deviceId,
  transport = libraryHttp(userId),
}: {
  userId: string;
  deviceId: string;
  transport?: LibraryTransport;
}) {
  const namespace = (await readingLocalNamespace(userId, deviceId)).replace("reading-v1", "reading-library-v1"),
    db = new Dexie(namespace);
  db.version(1).stores({ meta: "id", outbox: "++sequence,&operationId" });
  const meta = db.table<{ id: string; value: ReadingEnvelope }, string>("meta"),
    outbox = db.table<Saved, number>("outbox");
  await db.open();
  const vault = await openReadingVault(namespace);
  let closed = false;
  const lock = async <T>(fn: () => Promise<T>) => (navigator.locks ? navigator.locks.request(namespace, fn) : fn());
  const syncLock = async <T>(fn: () => Promise<T>) =>
    navigator.locks ? navigator.locks.request(namespace + ":sync", fn) : fn();
  const check = () => {
    if (closed) throw new Error("closed");
  };
  const queue = async () =>
    Promise.all(
      (await outbox.toArray()).map(async (row) => ({
        row,
        entry: await vault.decrypt<Entry>(row.value, "outbox", row.operationId),
      })),
    );
  const canonical = async () => {
    const row = await meta.get("snapshot");
    return row ? await vault.decrypt<ReadingLibrary>(row.value, "meta", "snapshot") : null;
  };
  const put = async (row: Saved, entry: Entry) => {
    row.value = await vault.encrypt(entry, "outbox", entry.operationId);
    await outbox.put(row);
  };
  const projected = async () => {
    let snapshot = await canonical();
    if (!snapshot) throw new Error("initial_sync_required");
    for (const { entry } of await queue())
      if (!entry.problem) snapshot = applyLibraryChange(snapshot, entry.change, userId, entry.at);
    return snapshot;
  };
  const pull = async () => {
    const snapshot = await transport.read();
    await lock(async () => {
      await meta.put({ id: "snapshot", value: await vault.encrypt(snapshot, "meta", "snapshot") });
    });
    return snapshot;
  };
  const authenticate = async () => {
    if ((await transport.authenticate()) !== userId) throw new Error("account_mismatch");
  };
  const store = {
    async snapshot() {
      return lock(projected);
    },
    async status() {
      const entries = await queue();
      return {
        ready: !!(await canonical()),
        pending: entries.length,
        blocked: entries.filter((v) => v.entry.problem).length,
      };
    },
    async pending() {
      return (await queue()).map((v) => v.entry);
    },
    async write(change: LibraryChange) {
      return lock(async () => {
        check();
        libraryOperationSchema.parse({ ...change, operation_id: crypto.randomUUID(), base_version: null });
        const snapshot = await canonical();
        if (!snapshot) throw new Error("initial_sync_required");
        const entries = await queue(),
          previous = entries.filter((v) => libraryResource(v.entry.change) === libraryResource(change)).at(-1)?.entry;
        if (change.type.endsWith(".create") && previous?.change.type === change.type)
          return { id: change.id, operation_id: previous.operationId };
        const dependency =
          previous ??
          entries.find((v) => v.entry.change.type === "book.create" && v.entry.change.id === change.id)?.entry;
        const operationId = crypto.randomUUID();
        const entry: Entry = {
          operationId,
          change,
          at: new Date().toISOString(),
          baseVersion: libraryVersion(snapshot, change),
          dependsOn: dependency?.operationId ?? null,
          wire: null,
          problem: null,
          receiptVersion: null,
        };
        await outbox.add({ operationId, value: await vault.encrypt(entry, "outbox", operationId) });
        return { id: change.id, operation_id: operationId };
      });
    },
    async sync() {
      return syncLock(async () => {
        check();
        await authenticate();
        await pull();
        let pushed = false; // with no push, the initial pull is enough (#90 B6)
        while (true) {
          check();
          const head = await lock(async () => {
            const next = (await queue()).find((v) => !v.entry.problem && !v.entry.dependsOn);
            if (next && !next.entry.wire) {
              next.entry.wire = libraryOperationSchema.parse({
                ...next.entry.change,
                operation_id: next.entry.operationId,
                base_version: next.entry.baseVersion,
              });
              await put(next.row, next.entry);
            }
            return next;
          });
          if (!head) break;
          const { row, entry } = head;
          let result: LibraryResult;
          try {
            result = await transport.push(entry.wire!);
          } catch (error) {
            if (["not_found", "invalid_reference"].includes((error as Error).message)) {
              entry.problem = (error as Error).message;
              await lock(() => put(row, entry));
              continue;
            }
            throw error;
          }
          if (result.status === "conflict") {
            entry.problem = "conflict";
            await lock(() => put(row, entry));
            continue;
          }
          pushed = true;
          // Receipt and dependent versions are durable together; a lost pull simply retries the receipt.
          const snapshot = await transport.read();
          await lock(async () => {
            const updates: Saved[] = [];
            for (const next of await queue())
              if (next.entry.dependsOn === entry.operationId) {
                next.entry.dependsOn = null;
                next.entry.baseVersion =
                  libraryResource(next.entry.change) === libraryResource(entry.change) ? result.version : null;
                next.row.value = await vault.encrypt(next.entry, "outbox", next.entry.operationId);
                updates.push(next.row);
              }
            const saved = { id: "snapshot", value: await vault.encrypt(snapshot, "meta", "snapshot") };
            await db.transaction("rw", meta, outbox, async () => {
              await meta.put(saved);
              await outbox.delete(row.sequence!);
              if (updates.length) await outbox.bulkPut(updates);
            });
          });
        }
        if (pushed) await pull();
      });
    },
    async reviewRecovery(operationId: string) {
      await authenticate();
      const snapshot = await pull();
      const review = await buildReplicaRecoveryReview({
        queue: await this.pending(),
        documents: documents(snapshot),
        operationId,
        keyOfChange: libraryResource,
        keyOfDocument: (d) => d.id,
        apply: (docs, change, at) => documents(applyLibraryChange(fromDocuments(docs), change, userId, at)),
      });
      return { ...review, localAvailable: review.operation.problem !== "not_found" && !!review.canonical };
    },
    async resolve({ operationId, resolution }: { operationId: string; resolution: ReplicaRecoveryResolution }) {
      return syncLock(async () => {
        const review = await store.reviewRecovery(operationId);
        return lock(async () => {
          const entries = await queue();
          const plan = planReplicaRecovery({
            queue: entries.map((v) => v.entry),
            documents: documents((await canonical())!),
            review,
            resolution,
            keyOfChange: libraryResource,
            keyOfDocument: (d) => d.id,
            apply: (docs, change, at) => documents(applyLibraryChange(fromDocuments(docs), change, userId, at)),
            canReapply: () => review.localAvailable,
            operationId: () => crypto.randomUUID(),
          });
          const archiveId = "recovery:" + operationId,
            archived = { id: archiveId, value: await vault.encrypt(plan.archive, "meta", archiveId) };
          const next = entries.flatMap(({ entry }) =>
            entry.operationId === operationId
              ? plan.replacement
                ? [plan.replacement]
                : []
              : [plan.updates.find((v) => v.operationId === entry.operationId) ?? entry],
          );
          const saved = await Promise.all(
            next.map(async (entry) => ({
              operationId: entry.operationId,
              value: await vault.encrypt(entry, "outbox", entry.operationId),
            })),
          );
          await db.transaction("rw", meta, outbox, async () => {
            await meta.put(archived);
            await outbox.clear();
            if (saved.length) await outbox.bulkAdd(saved);
          });
          return { operation_id: plan.replacement?.operationId ?? null };
        });
      });
    },
    async close() {
      closed = true;
      db.close();
    },
  };
  return store;
}
