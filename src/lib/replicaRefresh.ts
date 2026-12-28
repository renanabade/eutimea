export interface ReplicaRefresh {
  snapshot: () => { syncing: boolean };
  synchronize: () => Promise<unknown>;
}

/**
 * Pulls the replica after a confirmed write, without holding up the caller. A sync already in flight may have read
 * before this write. That one finishes, and a second one pulls what was just saved.
 */
export function scheduleReplicaRefresh(replica: ReplicaRefresh | null | undefined): void {
  if (!replica) return;
  try {
    const wasSyncing = replica.snapshot().syncing;
    void replica
      .synchronize()
      .then(() => (wasSyncing ? replica.synchronize() : undefined))
      .catch(() => {});
  } catch {
    // A pull that fails right away must not undo the write that was already confirmed.
  }
}
