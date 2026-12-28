export type ReplicaPending<C, D, W> = {
  operationId: string;
  change: C;
  at: string;
  problem: string | null;
  baseVersion?: number | null;
  dependsOn: string | null;
  wire: W | null;
  receiptVersion: number | null;
  current?: D | null;
};

export type ReplicaRecoveryReview<C, D, W> = {
  operation: ReplicaPending<C, D, W>;
  canonical: D | null;
  intended: D | null;
  subsequent: ReplicaPending<C, D, W>[];
  token: string;
  localAvailable?: boolean;
};

export type ReplicaRecoveryResolution = { token: string; choice: "canonical" | "local" };

type ReviewOptions<C, D, W> = {
  queue: ReplicaPending<C, D, W>[];
  documents: D[];
  operationId: string;
  keyOfChange: (change: C) => string;
  keyOfDocument: (document: D) => string;
  apply: (documents: D[], change: C, at: string) => D[];
};

const fail = (code: string): never => {
  throw Object.assign(new Error(code), { code });
};

export function acknowledgeReplicaReceipt<C, D, W, T extends { entry: ReplicaPending<C, D, W> }>(
  queue: T[],
  operationId: string,
  version: number,
) {
  const current = queue.find((item) => item.entry.operationId === operationId);
  if (!current || current.entry.receiptVersion !== null) return [];
  current.entry.receiptVersion = version;
  const changed = [current];
  for (const successor of queue) {
    if (successor.entry.dependsOn !== operationId) continue;
    successor.entry.dependsOn = null;
    successor.entry.baseVersion = version;
    changed.push(successor);
  }
  return changed;
}

function selectedOperation<C, D, W>(queue: ReplicaPending<C, D, W>[], operationId: string) {
  const index = queue.findIndex((entry) => entry.operationId === operationId);
  const selected = queue[index];
  if (!selected || selected.receiptVersion !== null || !selected.problem) fail("recovery_not_rejected");
  if (selected.dependsOn) fail("pending_dependency");
  return { selected, index };
}

export async function buildReplicaRecoveryReview<C, D, W>(
  options: ReviewOptions<C, D, W>,
): Promise<ReplicaRecoveryReview<C, D, W>> {
  const { selected, index } = selectedOperation(options.queue, options.operationId);
  const key = options.keyOfChange(selected.change);
  const canonical = options.documents.find((document) => options.keyOfDocument(document) === key) ?? null;
  let intended: D | null = null;
  try {
    intended =
      options
        .apply(options.documents, selected.change, selected.at)
        .find((document) => options.keyOfDocument(document) === key) ?? null;
  } catch {
    /* The original intent stays in the encrypted queue when it can no longer be projected. */
  }
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(
      JSON.stringify([
        options.operationId,
        options.queue,
        options.documents.map((document) => [
          options.keyOfDocument(document),
          (document as { version?: number }).version,
        ]),
      ]),
    ),
  );
  const token = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { operation: selected, canonical, intended, subsequent: options.queue.slice(index + 1), token };
}

export function planReplicaRecovery<C, D extends { version: number }, W>(options: {
  queue: ReplicaPending<C, D, W>[];
  documents: D[];
  review: ReplicaRecoveryReview<C, D, W>;
  resolution: ReplicaRecoveryResolution;
  keyOfChange: (change: C) => string;
  keyOfDocument: (document: D) => string;
  apply: (documents: D[], change: C, at: string) => D[];
  canReapply: (change: C, canonical: D | null) => boolean;
  operationId: () => string;
}) {
  if (!options.resolution?.token || options.resolution.token !== options.review.token) fail("stale_recovery_review");
  if (options.resolution.choice !== "canonical" && options.resolution.choice !== "local")
    fail("invalid_recovery_choice");
  const queue = structuredClone(options.queue) as ReplicaPending<C, D, W>[];
  const { selected } = selectedOperation(queue, options.review.operation.operationId);
  const following = queue.filter((entry) => entry.operationId !== selected.operationId);
  const affected = new Set([selected.operationId]);
  for (const entry of following) if (entry.dependsOn && affected.has(entry.dependsOn)) affected.add(entry.operationId);

  let state = structuredClone(options.documents) as D[];
  let replacement: ReplicaPending<C, D, W> | null = null;
  if (options.resolution.choice === "local") {
    const current = options.review.canonical;
    if (!current) fail("recovery_local_unavailable");
    if (!options.canReapply(selected.change, current)) fail("recovery_local_unavailable");
    const currentVersion = current?.version;
    if (currentVersion === undefined) fail("recovery_local_unavailable");
    replacement = {
      ...selected,
      operationId: options.operationId(),
      baseVersion: currentVersion,
      dependsOn: null,
      wire: null,
      problem: null,
      receiptVersion: null,
    };
    delete replacement.current;
    state = options.apply(state, replacement.change, replacement.at);
  }

  const updates: ReplicaPending<C, D, W>[] = [];
  for (const entry of following) {
    if (!affected.has(entry.operationId)) continue;
    if (entry.wire || entry.receiptVersion !== null) fail("recovery_unknown_dependency");
    if (entry.dependsOn === selected.operationId) {
      entry.dependsOn = replacement?.operationId ?? null;
      entry.baseVersion = options.review.canonical?.version ?? null;
    }
    entry.problem = null;
    delete entry.current;
    try {
      state = options.apply(state, entry.change, entry.at);
    } catch {
      entry.problem = "recovery_dependency";
    }
    updates.push(entry);
  }
  return {
    removeOperationId: selected.operationId,
    replacement,
    updates,
    archive: {
      operation: selected,
      canonical: options.review.canonical,
      choice: options.resolution.choice,
      at: new Date().toISOString(),
      replacementOperationId: replacement?.operationId ?? null,
    },
  };
}

export function createReplicaRecoveryActions<C, D extends { version: number }, W, R>(options: {
  userId: string;
  authenticate: () => Promise<string>;
  pullAll: () => Promise<void>;
  lock: <T>(fn: () => Promise<T>) => Promise<T>;
  /** Sync lock across tabs: pulling and deciding must not cross with a sync from another tab. */
  syncLock?: <T>(fn: () => Promise<T>) => Promise<T>;
  readQueue: () => Promise<Array<{ row: R; entry: ReplicaPending<C, D, W> }>>;
  readDocuments: () => Promise<D[]>;
  keyOfChange: (change: C) => string;
  keyOfDocument: (document: D) => string;
  apply: (documents: D[], change: C, at: string) => D[];
  canReapply: (change: C, canonical: D | null) => boolean;
  operationId?: () => string;
  commit: (plan: {
    selected: { row: R; entry: ReplicaPending<C, D, W> };
    replacement: { row: R; entry: ReplicaPending<C, D, W> } | null;
    updates: Array<{ row: R; entry: ReplicaPending<C, D, W> }>;
    archive: ReturnType<typeof planReplicaRecovery<C, D, W>>["archive"];
  }) => Promise<void>;
}) {
  const currentState = async (operationId: string) => {
    const queued = await options.readQueue(),
      documents = await options.readDocuments();
    const baseReview = await buildReplicaRecoveryReview({
      queue: queued.map((item) => item.entry),
      documents,
      operationId,
      keyOfChange: options.keyOfChange,
      keyOfDocument: options.keyOfDocument,
      apply: options.apply,
    });
    const review = {
      ...baseReview,
      localAvailable: !!baseReview.canonical && options.canReapply(baseReview.operation.change, baseReview.canonical),
    };
    return { queued, documents, review };
  };
  const exclusive = <T>(fn: () => Promise<T>) => (options.syncLock ? options.syncLock(fn) : fn());
  const prepare = (operationId: string) =>
    exclusive(async () => {
      if ((await options.authenticate()) !== options.userId) fail("account_mismatch");
      await options.pullAll();
      return options.lock(() => currentState(operationId));
    });
  return {
    async reviewRecovery(operationId: string) {
      return (await prepare(operationId)).review;
    },
    resolve: (input: { operationId: string; resolution: ReplicaRecoveryResolution }) =>
      exclusive(async () => {
        if ((await options.authenticate()) !== options.userId) fail("account_mismatch");
        await options.pullAll();
        return options.lock(async () => {
          const { queued, documents, review } = await currentState(input.operationId);
          const plan = planReplicaRecovery({
            queue: queued.map((item) => item.entry),
            documents,
            review,
            resolution: input.resolution,
            keyOfChange: options.keyOfChange,
            keyOfDocument: options.keyOfDocument,
            apply: options.apply,
            canReapply: options.canReapply,
            operationId: options.operationId ?? (() => crypto.randomUUID()),
          });
          const selected = queued.find((item) => item.entry.operationId === plan.removeOperationId)!;
          const rowOf = (entry: ReplicaPending<C, D, W>) =>
            queued.find((item) => item.entry.operationId === entry.operationId)!.row;
          await options.commit({
            selected,
            replacement: plan.replacement ? { row: selected.row, entry: plan.replacement } : null,
            updates: plan.updates.map((entry) => ({ row: rowOf(entry), entry })),
            archive: plan.archive,
          });
          return { operation_id: plan.replacement?.operationId ?? null };
        });
      }),
  };
}
