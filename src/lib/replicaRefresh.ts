export interface ReplicaRefresh {
  snapshot: () => { syncing: boolean };
  synchronize: () => Promise<unknown>;
}

/**
 * Puxa a réplica depois de uma escrita confirmada, sem segurar quem chamou.
 * Uma sincronia que já estava no ar pode ter lido antes desta escrita. Essa termina,
 * e uma segunda puxa o que acabou de ser gravado.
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
    // A puxada que falha na hora não pode desfazer a escrita que já foi confirmada.
  }
}
