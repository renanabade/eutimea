import { sessionOwner } from "@/lib/sessionOwner";
import type {
  WorkoutSyncOperation,
  WorkoutSyncPage,
  WorkoutSyncPull,
  WorkoutSyncResult,
} from "../../../../shared/workout/sync";
export class WorkoutLocalError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number,
  ) {
    super(code);
    this.name = "WorkoutLocalError";
  }
}
export interface WorkoutSyncTransport {
  authenticate(signal?: AbortSignal): Promise<string>;
  pull(query: WorkoutSyncPull, signal?: AbortSignal): Promise<WorkoutSyncPage>;
  push(operation: WorkoutSyncOperation, signal?: AbortSignal): Promise<WorkoutSyncResult>;
}
async function request<T>(userId: string, path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: "POST",
    credentials: "include",
    cache: "no-store",
    headers: { "content-type": "application/json", "X-Workout-Account": userId },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const result = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new WorkoutLocalError(
      response.status === 401 ? "session_expired" : (result?.error ?? `http_${response.status}`),
      response.status,
    );
  }
  return response.json() as Promise<T>;
}
export const workoutHttpTransport = (userId: string): WorkoutSyncTransport => ({
  async authenticate(signal) {
    const me = await sessionOwner(signal);
    if (!me.ok) throw new WorkoutLocalError(me.status === 401 ? "session_expired" : `http_${me.status}`, me.status);
    if (!me.id) throw new WorkoutLocalError("invalid_auth_response");
    return me.id;
  },
  pull: (query, signal) => request(userId, "/workout/sync/pull", query, signal),
  push: (operation, signal) => request(userId, "/workout/sync/push", operation, signal),
});
