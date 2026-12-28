import type {
  FinanceSyncOperation,
  FinanceSyncPage,
  FinanceSyncResult,
  FinanceSyncSnapshotRequest,
  FinanceSyncSnapshotPage,
} from "../../../../shared/finance/sync";

export class FinanceLocalError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number,
  ) {
    super(code);
    this.name = "FinanceLocalError";
  }
}

export interface FinanceSyncTransport {
  authenticate(signal?: AbortSignal): Promise<string>;
  initialize(signal?: AbortSignal): Promise<void>;
  pull(query: { after: number; until?: number; limit: number }, signal?: AbortSignal): Promise<FinanceSyncPage>;
  push(operation: FinanceSyncOperation, signal?: AbortSignal): Promise<FinanceSyncResult>;
  snapshot(query: FinanceSyncSnapshotRequest, signal?: AbortSignal): Promise<FinanceSyncSnapshotPage>;
}

// An expired session interrupts sync. Integration F5C decides how to present the unlock without unmounting local
// content that was already available offline.
async function request<T>(userId: string, path: string, signal?: AbortSignal, body?: unknown): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: body === undefined ? "GET" : "POST",
    credentials: "include",
    cache: "no-store",
    headers: { "content-type": "application/json", "X-Finance-Account": userId },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    const result = (await response.json().catch(() => null)) as { error?: unknown } | null;
    const code =
      response.status === 401
        ? "session_expired"
        : typeof result?.error === "string"
          ? result.error
          : `http_${response.status}`;
    throw new FinanceLocalError(code, response.status);
  }
  return response.json() as Promise<T>;
}

export const financeHttpTransport = (userId: string): FinanceSyncTransport => ({
  async authenticate(signal) {
    const { user } = await request<{ user: { id: string } }>(userId, "/auth/me", signal);
    if (typeof user?.id !== "string") throw new FinanceLocalError("invalid_auth_response");
    return user.id;
  },
  async initialize(signal) {
    await request(userId, "/finance/overview", signal);
  },
  pull: (query, signal) => request(userId, "/finance/sync/pull", signal, { ...query, with_watermark: true }),
  push: (operation, signal) => request(userId, "/finance/sync/push", signal, operation),
  snapshot: (query, signal) => request(userId, "/finance/sync/snapshot", signal, query),
});
