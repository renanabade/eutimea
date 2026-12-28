import { sessionOwner } from "@/lib/sessionOwner";
import type {
  RhythmSyncOperation,
  RhythmSyncPage,
  RhythmSyncPull,
  RhythmSyncResult,
} from "../../../../shared/rhythm/sync";
export class RhythmLocalError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number,
  ) {
    super(code);
    this.name = "RhythmLocalError";
  }
}
export interface RhythmSyncTransport {
  authenticate(signal?: AbortSignal): Promise<string>;
  pull(query: RhythmSyncPull, signal?: AbortSignal): Promise<RhythmSyncPage>;
  push(operation: RhythmSyncOperation, signal?: AbortSignal): Promise<RhythmSyncResult>;
}
async function request<T>(userId: string, path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: "POST",
    credentials: "include",
    cache: "no-store",
    headers: { "content-type": "application/json", "X-Rhythm-Account": userId },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const result = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new RhythmLocalError(
      response.status === 401 ? "session_expired" : (result?.error ?? `http_${response.status}`),
      response.status,
    );
  }
  return response.json() as Promise<T>;
}
export const rhythmHttpTransport = (userId: string): RhythmSyncTransport => ({
  async authenticate(signal) {
    const me = await sessionOwner(signal);
    if (!me.ok) throw new RhythmLocalError(me.status === 401 ? "session_expired" : `http_${me.status}`, me.status);
    if (!me.id) throw new RhythmLocalError("invalid_auth_response");
    return me.id;
  },
  pull: (query, signal) => request(userId, "/rhythm/sync/pull", query, signal),
  push: (operation, signal) => request(userId, "/rhythm/sync/push", operation, signal),
});
