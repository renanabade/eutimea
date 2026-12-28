import { sessionOwner } from "@/lib/sessionOwner";
import type {
  AcademicSyncOperation,
  AcademicSyncPage,
  AcademicSyncPull,
  AcademicSyncResult,
} from "../../../../shared/academic/sync";
export class AcademicLocalError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number,
  ) {
    super(code);
    this.name = "AcademicLocalError";
  }
}
export interface AcademicSyncTransport {
  authenticate(signal?: AbortSignal): Promise<string>;
  pull(query: AcademicSyncPull, signal?: AbortSignal): Promise<AcademicSyncPage>;
  push(operation: AcademicSyncOperation, signal?: AbortSignal): Promise<AcademicSyncResult>;
}
async function request<T>(userId: string, path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: "POST",
    credentials: "include",
    cache: "no-store",
    headers: { "content-type": "application/json", "X-Academic-Account": userId },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const result = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new AcademicLocalError(
      response.status === 401 ? "session_expired" : (result?.error ?? `http_${response.status}`),
      response.status,
    );
  }
  return response.json() as Promise<T>;
}
export const academicHttpTransport = (userId: string): AcademicSyncTransport => ({
  async authenticate(signal) {
    const me = await sessionOwner(signal);
    if (!me.ok) throw new AcademicLocalError(me.status === 401 ? "session_expired" : `http_${me.status}`, me.status);
    if (!me.id) throw new AcademicLocalError("invalid_auth_response");
    return me.id;
  },
  pull: (query, signal) => request(userId, "/academic/sync/pull", query, signal),
  push: (operation, signal) => request(userId, "/academic/sync/push", operation, signal),
});
