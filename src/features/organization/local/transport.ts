import { sessionOwner } from "@/lib/sessionOwner";
import type {
  OrganizationPage,
  OrganizationResult,
  OrganizationSyncOperation,
  OrganizationSyncPull,
} from "../../../../shared/organization/sync";

export class OrganizationLocalError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number,
  ) {
    super(code);
    this.name = "OrganizationLocalError";
  }
}
export interface OrganizationSyncTransport {
  authenticate(signal?: AbortSignal): Promise<string>;
  pull(query: OrganizationSyncPull, signal?: AbortSignal): Promise<OrganizationPage>;
  push(operation: OrganizationSyncOperation, signal?: AbortSignal): Promise<OrganizationResult>;
}
async function request<T>(userId: string, path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api/organization/sync/${path}`, {
    method: "POST",
    credentials: "include",
    cache: "no-store",
    headers: { "content-type": "application/json", "X-Organization-Account": userId },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const result = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new OrganizationLocalError(
      response.status === 401 ? "session_expired" : (result?.error ?? `http_${response.status}`),
      response.status,
    );
  }
  return response.json() as Promise<T>;
}
export const organizationHttpTransport = (userId: string): OrganizationSyncTransport => ({
  async authenticate(signal) {
    const me = await sessionOwner(signal);
    if (!me.ok)
      throw new OrganizationLocalError(me.status === 401 ? "session_expired" : `http_${me.status}`, me.status);
    if (!me.id) throw new OrganizationLocalError("invalid_auth_response");
    return me.id;
  },
  pull: (query, signal) => request(userId, "pull", query, signal),
  push: (operation, signal) => request(userId, "push", operation, signal),
});
