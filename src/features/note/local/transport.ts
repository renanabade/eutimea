import { sessionOwner } from "@/lib/sessionOwner";
import type { NoteSyncOperation, NoteSyncPage, NoteSyncPull, NoteSyncResult } from "../../../../shared/note/sync";
export class NoteLocalError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number,
  ) {
    super(code);
    this.name = "NoteLocalError";
  }
}
export interface NoteSyncTransport {
  authenticate(signal?: AbortSignal): Promise<string>;
  pull(query: NoteSyncPull, signal?: AbortSignal): Promise<NoteSyncPage>;
  push(operation: NoteSyncOperation, signal?: AbortSignal): Promise<NoteSyncResult>;
}
async function request<T>(userId: string, path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: "POST",
    credentials: "include",
    cache: "no-store",
    headers: { "content-type": "application/json", "X-Note-Account": userId },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const result = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new NoteLocalError(
      response.status === 401 ? "session_expired" : (result?.error ?? `http_${response.status}`),
      response.status,
    );
  }
  return response.json() as Promise<T>;
}
export const noteHttpTransport = (userId: string): NoteSyncTransport => ({
  async authenticate(signal) {
    const me = await sessionOwner(signal);
    if (!me.ok) throw new NoteLocalError(me.status === 401 ? "session_expired" : `http_${me.status}`, me.status);
    if (!me.id) throw new NoteLocalError("invalid_auth_response");
    return me.id;
  },
  pull: (query, signal) => request(userId, "/note/sync/pull", query, signal),
  push: (operation, signal) => request(userId, "/note/sync/push", operation, signal),
});
