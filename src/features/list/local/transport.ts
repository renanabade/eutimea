import { sessionOwner } from "@/lib/sessionOwner";
import type { ListSyncOperation, ListSyncPage, ListSyncPull, ListSyncResult } from "../../../../shared/list/sync";

export class ListLocalError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number,
  ) {
    super(code);
    this.name = "ListLocalError";
  }
}

export interface ListSyncTransport {
  authenticate(signal?: AbortSignal): Promise<string>;
  pull(query: ListSyncPull, signal?: AbortSignal): Promise<ListSyncPage>;
  push(operation: ListSyncOperation, signal?: AbortSignal): Promise<ListSyncResult>;
}

async function request<T>(userId: string, path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: "POST",
    credentials: "include",
    cache: "no-store",
    headers: { "content-type": "application/json", "X-List-Account": userId },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const result = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new ListLocalError(
      response.status === 401 ? "session_expired" : (result?.error ?? `http_${response.status}`),
      response.status,
    );
  }
  return response.json() as Promise<T>;
}

export const listHttpTransport = (userId: string): ListSyncTransport => ({
  async authenticate(signal) {
    const me = await sessionOwner(signal);
    if (!me.ok) throw new ListLocalError(me.status === 401 ? "session_expired" : `http_${me.status}`, me.status);
    if (!me.id) throw new ListLocalError("invalid_auth_response");
    return me.id;
  },
  pull: (query, signal) => request(userId, "/list/sync/pull", query, signal),
  push: (operation, signal) => request(userId, "/list/sync/push", operation, signal),
});
