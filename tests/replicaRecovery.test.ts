import "fake-indexeddb/auto";
import { Dexie } from "dexie";
import { describe, expect, it, vi } from "vitest";
import {
  openTaskLocal,
  runTaskExclusive,
  TaskLocalError,
  type PendingTaskChange,
} from "../src/features/tasks/local/store";
import { taskResourceKey } from "../src/features/tasks/local/model";
import { openTaskVault, taskLocalNamespace } from "../src/features/tasks/local/vault";
import type { TaskSyncTransport } from "../src/features/tasks/local/transport";
import {
  acknowledgeReplicaReceipt,
  buildReplicaRecoveryReview,
  createReplicaRecoveryActions,
  planReplicaRecovery,
} from "../src/features/local/recovery";

type Document = { resource: "item"; id: string; version: number; deleted: boolean; data: { title: string } | null };
type Change = { type: "item.update"; id: string; data: { title: string } };
type Pending = {
  operationId: string;
  change: Change;
  at: string;
  problem: string | null;
  baseVersion: number | null;
  dependsOn: string | null;
  wire: object | null;
  receiptVersion: number | null;
  current?: Document | null;
};

const canonical: Document = {
  resource: "item",
  id: "item",
  version: 3,
  deleted: false,
  data: { title: "Sincronizado" },
};
const blocked: Pending = {
  operationId: "old",
  change: { type: "item.update", id: "item", data: { title: "Local" } },
  at: "2026-09-14T00:00:00Z",
  problem: "conflict",
  baseVersion: 1,
  dependsOn: null,
  wire: {},
  receiptVersion: null,
  current: canonical,
};
const apply = (documents: Document[], change: Change) =>
  documents.map((document) =>
    document.id === change.id ? { ...document, data: { title: change.data.title } } : document,
  );

function createMutexWebLocks() {
  const queues = new Map<string, Promise<void>>();
  const requested: string[] = [];
  const request = vi.fn(async <T>(name: string, callback: () => Promise<T>): Promise<T> => {
    requested.push(name);
    const previous = queues.get(name) ?? Promise.resolve();
    let release!: () => void;
    const settled = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => settled);
    queues.set(name, tail);
    return previous.then(callback).finally(() => {
      release();
      if (queues.get(name) === tail) queues.delete(name);
    });
  });
  return { locks: { request }, request, requested };
}

async function seedBlockedOperation(namespace: string, operationId: string, itemId: string, sourceId: string) {
  const entry: PendingTaskChange = {
    operationId,
    change: { type: "item.delete", id: itemId, source_id: sourceId },
    at: new Date().toISOString(),
    problem: "conflict",
    before: null,
    baseVersion: 1,
    dependsOn: null,
    wire: null,
    receiptVersion: null,
  };
  const db = new Dexie(namespace);
  db.version(1).stores({ meta: "id", docs: "key", outbox: "++sequence,&operationId,key" });
  await db.open();
  try {
    const vault = await openTaskVault(namespace);
    await db.table("outbox").add({
      operationId,
      key: taskResourceKey("item", itemId),
      value: await vault.encrypt(entry, "outbox", operationId),
    });
  } finally {
    db.close();
  }
}

async function snapshotEncryptedTables(namespace: string) {
  const db = new Dexie(namespace);
  db.version(1).stores({ meta: "id", docs: "key", outbox: "++sequence,&operationId,key" });
  await db.open();
  try {
    return {
      outbox: await db.table("outbox").orderBy("sequence").toArray(),
      meta: await db.table("meta").orderBy("id").toArray(),
    };
  } finally {
    db.close();
  }
}

describe("ordinary replica recovery", () => {
  it("confirms the receipt and releases the operations that depended on it", () => {
    const successor: Pending = { ...blocked, operationId: "next", problem: null, dependsOn: "old", wire: null };
    const queue = [{ entry: structuredClone(blocked) }, { entry: successor }];
    const changed = acknowledgeReplicaReceipt(queue, "old", 4);
    expect(changed).toHaveLength(2);
    expect(queue[0].entry.receiptVersion).toBe(4);
    expect(queue[1].entry).toMatchObject({ dependsOn: null, baseVersion: 4 });
  });

  it("compares the intent and creates a new operation based on the synced version", async () => {
    const review = await buildReplicaRecoveryReview({
      queue: [blocked],
      documents: [canonical],
      operationId: "old",
      keyOfChange: (change) => change.id,
      keyOfDocument: (document) => document.id,
      apply,
    });
    expect(review.intended?.data).toEqual({ title: "Local" });
    expect(review.canonical?.data).toEqual({ title: "Sincronizado" });
    const plan = planReplicaRecovery({
      queue: [blocked],
      documents: [canonical],
      review,
      resolution: { token: review.token, choice: "local" },
      keyOfChange: (change) => change.id,
      keyOfDocument: (document) => document.id,
      apply,
      canReapply: () => true,
      operationId: () => "new",
    });
    expect(plan.replacement).toMatchObject({ operationId: "new", baseVersion: 3, problem: null, wire: null });
    expect(plan.removeOperationId).toBe("old");
  });

  it("discards only the chosen change and releases the successor", async () => {
    const successor: Pending = {
      ...blocked,
      operationId: "next",
      change: { ...blocked.change, data: { title: "Depois" } },
      problem: null,
      baseVersion: 1,
      dependsOn: "old",
      wire: null,
    };
    const review = await buildReplicaRecoveryReview({
      queue: [blocked, successor],
      documents: [canonical],
      operationId: "old",
      keyOfChange: (change) => change.id,
      keyOfDocument: (document) => document.id,
      apply,
    });
    const plan = planReplicaRecovery({
      queue: [blocked, successor],
      documents: [canonical],
      review,
      resolution: { token: review.token, choice: "canonical" },
      keyOfChange: (change) => change.id,
      keyOfDocument: (document) => document.id,
      apply,
      canReapply: () => true,
      operationId: () => "unused",
    });
    expect(plan.replacement).toBeNull();
    expect(plan.updates[0]).toMatchObject({ operationId: "next", dependsOn: null, baseVersion: 3, problem: null });
  });

  it("revalidates account and version before persisting the decision", async () => {
    let authenticated = 0,
      pulled = 0,
      committed: unknown = null;
    const actions = createReplicaRecoveryActions({
      userId: "user",
      authenticate: async () => {
        authenticated++;
        return "user";
      },
      pullAll: async () => {
        pulled++;
      },
      lock: async (fn) => fn(),
      readQueue: async () => [{ row: { sequence: 1 }, entry: blocked }],
      readDocuments: async () => [canonical],
      keyOfChange: (change) => change.id,
      keyOfDocument: (document) => document.id,
      apply,
      canReapply: () => true,
      operationId: () => "fresh",
      commit: async (plan) => {
        committed = plan;
      },
    });
    const review = await actions.reviewRecovery("old");
    expect(review.localAvailable).toBe(true);
    await actions.resolve({ operationId: "old", resolution: { token: review.token, choice: "local" } });
    expect({ authenticated, pulled }).toEqual({ authenticated: 2, pulled: 2 });
    expect(committed).toMatchObject({ replacement: { entry: { operationId: "fresh", baseVersion: 3 } } });
  });
});

describe("Tasks deletion and recovery with/without Web Locks (T3c)", () => {
  it("serializes intra-context calls in runTaskExclusive, releases after an exception and respects namespaces", async () => {
    vi.stubGlobal("navigator", {});
    try {
      const observed: string[] = [];
      let active = 0,
        peak = 0;
      const run = (name: string) =>
        runTaskExclusive("t3c:sync", async () => {
          active++;
          peak = Math.max(peak, active);
          observed.push(name);
          await Promise.resolve();
          active--;
          return name;
        });
      expect(await Promise.all([run("a"), run("b"), run("c")])).toEqual(["a", "b", "c"]);
      expect(observed).toEqual(["a", "b", "c"]);
      expect(peak).toBe(1);
      await expect(
        runTaskExclusive("t3c:sync", async () => {
          throw new Error("falha sintética");
        }),
      ).rejects.toThrow("falha sintética");
      await expect(run("depois")).resolves.toBe("depois");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    ["navigator sem locks", {}],
    ["navigator.locks sem request", { locks: {} }],
  ])(
    "fails closed on recovery when Web Locks is missing (%s), without authenticating, without pull and without mutating IndexedDB",
    async (_label, nav) => {
      vi.stubGlobal("navigator", nav);
      const userId = crypto.randomUUID(),
        deviceId = crypto.randomUUID();
      const namespace = await taskLocalNamespace(userId, deviceId);
      const authenticate = vi.fn(async () => userId);
      const pull = vi.fn(async () => ({
        documents: [],
        accessible_source_ids: [],
        after: 0,
        until: 0,
        has_more: false,
      }));
      const push = vi.fn(async () => {
        throw new Error("não deve enviar");
      });
      const transport: TaskSyncTransport = { authenticate, pull, push };
      let store: Awaited<ReturnType<typeof openTaskLocal>> | undefined;
      try {
        store = await openTaskLocal({ userId, deviceId, transport });
        await store.sync();
        const operationId = crypto.randomUUID();
        await seedBlockedOperation(namespace, operationId, crypto.randomUUID(), crypto.randomUUID());

        authenticate.mockClear();
        pull.mockClear();
        push.mockClear();
        const before = await snapshotEncryptedTables(namespace);

        await expect(store.reviewRecovery(operationId)).rejects.toMatchObject({
          name: "TaskLocalError",
          code: "web_locks_required_for_recovery",
        });
        await expect(
          store.resolve({ operationId, resolution: { choice: "canonical", token: "qualquer" } }),
        ).rejects.toMatchObject({ name: "TaskLocalError", code: "web_locks_required_for_recovery" });

        expect(authenticate).not.toHaveBeenCalled();
        expect(pull).not.toHaveBeenCalled();
        expect(push).not.toHaveBeenCalled();
        expect(await snapshotEncryptedTables(namespace)).toEqual(before);
        expect(await store.pending()).toMatchObject([{ operationId, problem: "conflict" }]);
      } finally {
        await store?.close();
        await Dexie.delete(namespace);
        vi.unstubAllGlobals();
      }
    },
  );

  it("rejects recovery in two instances sharing the same IndexedDB without Web Locks, preserving the outbox", async () => {
    vi.stubGlobal("navigator", {});
    const userId = crypto.randomUUID(),
      deviceId = crypto.randomUUID();
    const namespace = await taskLocalNamespace(userId, deviceId);
    const authenticate = vi.fn(async () => userId);
    const pull = vi.fn(async () => ({ documents: [], accessible_source_ids: [], after: 0, until: 0, has_more: false }));
    const push = vi.fn(async () => {
      throw new Error("não deve enviar");
    });
    const transport: TaskSyncTransport = { authenticate, pull, push };
    let storeA: Awaited<ReturnType<typeof openTaskLocal>> | undefined;
    let storeB: Awaited<ReturnType<typeof openTaskLocal>> | undefined;
    try {
      storeA = await openTaskLocal({ userId, deviceId, transport });
      storeB = await openTaskLocal({ userId, deviceId, transport });
      await storeA.sync();
      const operationId = crypto.randomUUID();
      await seedBlockedOperation(namespace, operationId, crypto.randomUUID(), crypto.randomUUID());

      authenticate.mockClear();
      pull.mockClear();
      const before = await snapshotEncryptedTables(namespace);

      const outcomes = await Promise.allSettled([
        storeA.reviewRecovery(operationId),
        storeB.reviewRecovery(operationId),
        storeA.resolve({ operationId, resolution: { choice: "canonical", token: "token-a" } }),
        storeB.resolve({ operationId, resolution: { choice: "canonical", token: "token-b" } }),
      ]);
      for (const outcome of outcomes) {
        expect(outcome.status).toBe("rejected");
        if (outcome.status === "rejected") {
          expect(outcome.reason).toBeInstanceOf(TaskLocalError);
          expect((outcome.reason as TaskLocalError).code).toBe("web_locks_required_for_recovery");
        }
      }
      expect(authenticate).not.toHaveBeenCalled();
      expect(pull).not.toHaveBeenCalled();
      expect(await snapshotEncryptedTables(namespace)).toEqual(before);
      expect(await storeA.pending()).toMatchObject([{ operationId, problem: "conflict" }]);
      expect(await storeB.pending()).toMatchObject([{ operationId, problem: "conflict" }]);
    } finally {
      await storeA?.close();
      await storeB?.close();
      await Dexie.delete(namespace);
      vi.unstubAllGlobals();
    }
  });

  it("with Web Locks supported, reviews and resolves a conflict preserving the outbox on failure, stale token and concurrency", async () => {
    const { locks, requested } = createMutexWebLocks();
    vi.stubGlobal("navigator", { locks });
    const userId = crypto.randomUUID(),
      deviceId = crypto.randomUUID();
    const namespace = await taskLocalNamespace(userId, deviceId);
    let failPull = false;
    const transport: TaskSyncTransport = {
      authenticate: async () => userId,
      pull: async () => {
        if (failPull) throw new Error("rede indisponível sintética");
        return { documents: [], accessible_source_ids: [], after: 0, until: 0, has_more: false };
      },
      push: async () => {
        throw new Error("não deve enviar");
      },
    };
    let store: Awaited<ReturnType<typeof openTaskLocal>> | undefined;
    try {
      store = await openTaskLocal({ userId, deviceId, transport });
      await store.sync();
      const operationId = crypto.randomUUID();
      await seedBlockedOperation(namespace, operationId, crypto.randomUUID(), crypto.randomUUID());

      const review = await store.reviewRecovery(operationId);
      expect(review.operation.operationId).toBe(operationId);
      expect(requested).toContain(`${namespace}:sync`);
      expect(requested).toContain(`${namespace}:local`);

      failPull = true;
      await expect(
        store.resolve({ operationId, resolution: { choice: "canonical", token: review.token } }),
      ).rejects.toThrow("rede indisponível sintética");
      expect(await store.pending()).toMatchObject([{ operationId, problem: "conflict" }]);

      failPull = false;
      await expect(
        store.resolve({ operationId, resolution: { choice: "canonical", token: "inválido" } }),
      ).rejects.toThrow("stale_recovery_review");
      expect(await store.pending()).toHaveLength(1);

      const results = await Promise.allSettled([
        store.resolve({ operationId, resolution: { choice: "canonical", token: review.token } }),
        store.resolve({ operationId, resolution: { choice: "canonical", token: review.token } }),
      ]);
      expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
      expect(await store.pending()).toEqual([]);

      const proof = new Dexie(namespace);
      proof.version(1).stores({ meta: "id", docs: "key", outbox: "++sequence,&operationId,key" });
      await proof.open();
      try {
        const row = await proof.table("meta").get(`recovery:${operationId}`);
        expect(row).toBeTruthy();
        const vault = await openTaskVault(namespace);
        expect(await vault.decrypt<{ choice: string }>(row.value, "meta", `recovery:${operationId}`)).toMatchObject({
          choice: "canonical",
        });
      } finally {
        proof.close();
      }
    } finally {
      await store?.close();
      await Dexie.delete(namespace);
      vi.unstubAllGlobals();
    }
  });

  it("uses the Web Locks API in runTaskExclusive when available", async () => {
    const request = vi.fn(async (_name: string, run: () => Promise<number>) => run());
    vi.stubGlobal("navigator", { locks: { request } });
    try {
      await expect(runTaskExclusive("t3c:web", async () => 42)).resolves.toBe(42);
      expect(request).toHaveBeenCalledTimes(1);
      expect(request.mock.calls[0][0]).toBe("t3c:web");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
