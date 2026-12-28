import { sessionOwner } from "@/lib/sessionOwner";
import type { CycleSyncOperation, CycleSyncPage, CycleSyncPull, CycleSyncResult } from "../../../../shared/cycle/sync";
export class CycleLocalError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number,
  ) {
    super(code);
    this.name = "CycleLocalError";
  }
}
export interface CycleSyncTransport {
  authenticate(signal?: AbortSignal): Promise<string>;
  pull(query: CycleSyncPull, signal?: AbortSignal): Promise<CycleSyncPage>;
  push(operation: CycleSyncOperation, signal?: AbortSignal): Promise<CycleSyncResult>;
}
async function request<T>(userId: string, path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: "POST",
    credentials: "include",
    cache: "no-store",
    headers: { "content-type": "application/json", "X-Cycle-Account": userId },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const result = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new CycleLocalError(
      response.status === 401 ? "session_expired" : (result?.error ?? `http_${response.status}`),
      response.status,
    );
  }
  return response.json() as Promise<T>;
}
export const cycleHttpTransport = (userId: string): CycleSyncTransport => ({
  async authenticate(signal) {
    const me = await sessionOwner(signal);
    if (!me.ok) throw new CycleLocalError(me.status === 401 ? "session_expired" : `http_${me.status}`, me.status);
    if (!me.id) throw new CycleLocalError("invalid_auth_response");
    return me.id;
  },
  pull: (query, signal) => request(userId, "/cycle/sync/pull", query, signal),
  push: (operation, signal) => request(userId, "/cycle/sync/push", operation, signal),
});
