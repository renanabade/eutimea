export function rhythmSyncNotice(state: { ready: boolean; online: boolean; pending: number; error: unknown | null }) {
  if (state.error) return "error" as const;
  if (state.ready && !state.online) return "offline" as const;
  return null;
}
