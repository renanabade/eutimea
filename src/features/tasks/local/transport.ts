import { sessionOwner } from "@/lib/sessionOwner";
import type { TaskSyncOperation, TaskSyncPage, TaskSyncPull, TaskSyncResult } from "../../../../shared/tasks/sync";

export class TaskLocalError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number,
  ) {
    super(code);
    this.name = "TaskLocalError";
  }
}

export interface TaskSyncTransport {
  authenticate(signal?: AbortSignal): Promise<string>;
  pull(query: TaskSyncPull, signal?: AbortSignal): Promise<TaskSyncPage>;
  push(operation: TaskSyncOperation, signal?: AbortSignal): Promise<TaskSyncResult>;
}

async function request<T>(userId: string, path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: "POST",
    credentials: "include",
    cache: "no-store",
    headers: { "content-type": "application/json", "X-Tasks-Account": userId },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const result = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new TaskLocalError(
      response.status === 401 ? "session_expired" : (result?.error ?? `http_${response.status}`),
      response.status,
    );
  }
  return response.json() as Promise<T>;
}

export const taskHttpTransport = (userId: string): TaskSyncTransport => ({
  async authenticate(signal) {
    const me = await sessionOwner(signal);
    if (!me.ok) throw new TaskLocalError(me.status === 401 ? "session_expired" : `http_${me.status}`, me.status);
    if (!me.id) throw new TaskLocalError("invalid_auth_response");
    return me.id;
  },
  pull: (query, signal) => request(userId, "/tasks/sync/pull", query, signal),
  push: (operation, signal) => request(userId, "/tasks/sync/push", operation, signal),
});
