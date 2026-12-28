import { sessionOwner } from "@/lib/sessionOwner";
import type {
  WritingSyncOperation,
  WritingSyncPage,
  WritingSyncPull,
  WritingSyncResult,
} from "../../../../shared/writing/sync";
export class WritingLocalError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number,
  ) {
    super(code);
    this.name = "WritingLocalError";
  }
}
export interface WritingSyncTransport {
  authenticate(signal?: AbortSignal): Promise<string>;
  pull(query: WritingSyncPull, signal?: AbortSignal): Promise<WritingSyncPage>;
  push(operation: WritingSyncOperation, signal?: AbortSignal): Promise<WritingSyncResult>;
}
async function request<T>(userId: string, path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api/writing/sync/${path}`, {
    method: "POST",
    credentials: "include",
    cache: "no-store",
    headers: { "content-type": "application/json", "X-Writing-Account": userId },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const result = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new WritingLocalError(
      response.status === 401 ? "session_expired" : (result?.error ?? `http_${response.status}`),
      response.status,
    );
  }
  return response.json() as Promise<T>;
}
export const writingHttpTransport = (userId: string): WritingSyncTransport => ({
  async authenticate(signal) {
    const me = await sessionOwner(signal);
    if (!me.ok) throw new WritingLocalError(me.status === 401 ? "session_expired" : `http_${me.status}`, me.status);
    if (!me.id) throw new WritingLocalError("invalid_auth_response");
    return me.id;
  },
  pull: (query, signal) => request(userId, "pull", query, signal),
  push: (operation, signal) => request(userId, "push", operation, signal),
});
