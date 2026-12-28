import { sessionOwner } from "@/lib/sessionOwner";
import type {
  ReadingSyncOperation,
  ReadingSyncPage,
  ReadingSyncPull,
  ReadingSyncResult,
} from "../../../../shared/reading/sync";
export class ReadingLocalError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number,
  ) {
    super(code);
    this.name = "ReadingLocalError";
  }
}
export interface ReadingSyncTransport {
  authenticate(signal?: AbortSignal): Promise<string>;
  pull(query: ReadingSyncPull, signal?: AbortSignal): Promise<ReadingSyncPage>;
  push(operation: ReadingSyncOperation, signal?: AbortSignal): Promise<ReadingSyncResult>;
}
async function request<T>(userId: string, path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: "POST",
    credentials: "include",
    cache: "no-store",
    headers: { "content-type": "application/json", "X-Reading-Account": userId },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const result = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new ReadingLocalError(
      response.status === 401 ? "session_expired" : (result?.error ?? `http_${response.status}`),
      response.status,
    );
  }
  return response.json() as Promise<T>;
}
export const readingHttpTransport = (userId: string): ReadingSyncTransport => ({
  async authenticate(signal) {
    const me = await sessionOwner(signal);
    if (!me.ok) throw new ReadingLocalError(me.status === 401 ? "session_expired" : `http_${me.status}`, me.status);
    if (!me.id) throw new ReadingLocalError("invalid_auth_response");
    return me.id;
  },
  pull: (query, signal) => request(userId, "/reading/sync/pull", query, signal),
  push: (operation, signal) => request(userId, "/reading/sync/push", operation, signal),
});
