import { sessionOwner } from "@/lib/sessionOwner";
import type {
  AgendaSyncOperation,
  AgendaSyncPage,
  AgendaSyncPull,
  AgendaSyncResult,
} from "../../../../shared/agenda/sync";
export class AgendaLocalError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number,
  ) {
    super(code);
    this.name = "AgendaLocalError";
  }
}
export interface AgendaSyncTransport {
  authenticate(signal?: AbortSignal): Promise<string>;
  pull(query: AgendaSyncPull, signal?: AbortSignal): Promise<AgendaSyncPage>;
  push(operation: AgendaSyncOperation, signal?: AbortSignal): Promise<AgendaSyncResult>;
}
async function request<T>(userId: string, path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: "POST",
    credentials: "include",
    cache: "no-store",
    headers: { "content-type": "application/json", "X-Agenda-Account": userId },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const result = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new AgendaLocalError(
      response.status === 401 ? "session_expired" : (result?.error ?? `http_${response.status}`),
      response.status,
    );
  }
  return response.json() as Promise<T>;
}
export const agendaHttpTransport = (userId: string): AgendaSyncTransport => ({
  async authenticate(signal) {
    const me = await sessionOwner(signal);
    if (!me.ok) throw new AgendaLocalError(me.status === 401 ? "session_expired" : `http_${me.status}`, me.status);
    if (!me.id) throw new AgendaLocalError("invalid_auth_response");
    return me.id;
  },
  pull: (query, signal) => request(userId, "/agenda/sync/pull", query, signal),
  push: (operation, signal) => request(userId, "/agenda/sync/push", operation, signal),
});
