import { sessionOwner } from "@/lib/sessionOwner";
import type {
  ShoppingSyncOperation,
  ShoppingSyncPage,
  ShoppingSyncPull,
  ShoppingSyncResult,
} from "../../../../shared/shopping/sync";
export class ShoppingLocalError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number,
  ) {
    super(code);
    this.name = "ShoppingLocalError";
  }
}
export interface ShoppingSyncTransport {
  authenticate(signal?: AbortSignal): Promise<string>;
  pull(query: ShoppingSyncPull, signal?: AbortSignal): Promise<ShoppingSyncPage>;
  push(operation: ShoppingSyncOperation, signal?: AbortSignal): Promise<ShoppingSyncResult>;
}
async function request<T>(userId: string, path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: "POST",
    credentials: "include",
    cache: "no-store",
    headers: { "content-type": "application/json", "X-Shopping-Account": userId },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const result = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new ShoppingLocalError(
      response.status === 401 ? "session_expired" : (result?.error ?? `http_${response.status}`),
      response.status,
    );
  }
  return response.json() as Promise<T>;
}
export const shoppingHttpTransport = (userId: string): ShoppingSyncTransport => ({
  async authenticate(signal) {
    const me = await sessionOwner(signal);
    if (!me.ok) throw new ShoppingLocalError(me.status === 401 ? "session_expired" : `http_${me.status}`, me.status);
    if (!me.id) throw new ShoppingLocalError("invalid_auth_response");
    return me.id;
  },
  pull: (query, signal) => request(userId, "/shopping/sync/pull", query, signal),
  push: (operation, signal) => request(userId, "/shopping/sync/push", operation, signal),
});
