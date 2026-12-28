import type { User } from "@shared/types";
import { openFinanceLocal, FinanceLocalError, type FinanceLocalStore, type FinanceLocalChange } from "./store";
import { assertFinanceSession, financeDeviceId, rememberFinanceSession, FINANCE_SESSION_LOCKED } from "./session";

export interface FinanceConnection {
  ready: boolean;
  pending: number;
  blocked: number;
  error: string | null;
  syncing: boolean;
  online: boolean;
  revision: number;
  opening: boolean;
  /** Janela da réplica: "full" ou "month:YYYY-MM" (prévia gratuita do Financeiro). */
  scope?: string;
}
export const financeFailure = (e: unknown) =>
  e instanceof FinanceLocalError
    ? e.code
    : (e as { name?: string })?.name === "QuotaExceededError"
      ? "storage_full"
      : "sync_unavailable";

/** One coordinator per account, kept alive across routes. Only durable writes notify the UI. */
export class FinanceRuntime {
  private value: FinanceConnection = {
    ready: false,
    pending: 0,
    blocked: 0,
    error: null,
    syncing: false,
    online: navigator.onLine,
    revision: 0,
    opening: true,
  };
  private listeners = new Set<() => void>();
  private opening?: Promise<void>;
  private active?: FinanceLocalStore;
  private sending?: Promise<void>;
  private again = false;
  private closed = false;
  private channel?: BroadcastChannel;
  private timer?: ReturnType<typeof setTimeout>;
  constructor(readonly user: User) {}
  snapshot = () => this.value;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  private emit(patch: Partial<FinanceConnection>) {
    if (this.closed) return;
    this.value = { ...this.value, ...patch };
    this.listeners.forEach((fn) => fn());
  }
  private broadcast(kind: "write" | "sync") {
    try {
      if (!this.closed) this.channel?.postMessage(kind);
    } catch {
      /* Poll/focus also refresh other tabs. */
    }
  }
  async refresh(error = this.value.error) {
    if (!this.active || this.closed) return;
    try {
      const state = await this.active.status();
      this.emit({ ...state, error: error ?? state.error, revision: this.value.revision + 1 });
    } catch (e) {
      this.emit({ error: financeFailure(e), ready: false, revision: this.value.revision + 1 });
    }
  }
  start(): Promise<void> {
    return (this.opening ??= this.open());
  }
  private async open() {
    try {
      assertFinanceSession(this.user.id);
      const options = { userId: this.user.id, deviceId: await financeDeviceId() };
      try {
        this.active = await openFinanceLocal(options);
      } catch (e) {
        if (!(e instanceof FinanceLocalError) || e.code !== "locked" || !navigator.onLine) throw e;
        this.active = await openFinanceLocal({ ...options, unlock: true });
      }
      if (this.closed) {
        await this.active.close();
        return;
      }
      await rememberFinanceSession(this.active, this.user);
      await this.refresh();
      if (typeof BroadcastChannel !== "undefined") {
        this.channel = new BroadcastChannel(`eut:finance:${this.user.id}`);
        this.channel.onmessage = (event) => {
          void this.refresh();
          if (event.data === "write") void this.synchronize();
        };
      }
      window.addEventListener("online", this.reconnect);
      window.addEventListener("offline", this.disconnect);
      window.addEventListener("focus", this.reconnect);
      window.addEventListener("assistant:mutation-confirmed", this.reconnect);
      document.addEventListener("visibilitychange", this.visible);
      this.emit({ opening: false });
      void this.synchronize();
    } catch (e) {
      const incomplete = this.active;
      this.active = undefined;
      await incomplete?.close();
      this.emit({ opening: false, error: financeFailure(e) });
    }
  }
  store = async () => {
    await this.start();
    assertFinanceSession(this.user.id);
    if (!this.active || this.closed) throw new FinanceLocalError(this.value.error ?? "closed");
    return this.active;
  };
  async write(change: FinanceLocalChange) {
    const store = await this.store();
    const receipt = await store.write(change);
    // Rendering and network failure cannot turn a committed append into a failed Save.
    await this.refresh();
    this.broadcast("write");
    if (this.sending) this.again = true;
    else void this.synchronize();
    return receipt;
  }
  synchronize = async (): Promise<void> => {
    if (this.sending) return this.sending;
    if (this.closed) return;
    if (!this.active) {
      if (!this.opening) await this.start();
      if (!this.active) return;
    }
    this.emit({ online: navigator.onLine });
    if (!navigator.onLine) return;
    clearTimeout(this.timer);
    this.sending = (async () => {
      this.emit({ syncing: true });
      let failure: string | null = null;
      try {
        assertFinanceSession(this.user.id);
        await this.active!.sync();
      } catch (e) {
        failure = financeFailure(e);
      }
      await this.refresh(failure);
      if (this.closed) {
        this.sending = undefined;
        return;
      }
      this.emit({ syncing: false });
      this.broadcast("sync");
      this.sending = undefined;
      if (this.closed) return;
      const soon = !failure && (this.again || this.value.pending > 0);
      this.again = false;
      // A rejected edit waits for review. Network errors retry without a hot loop.
      if (
        !this.value.blocked &&
        ![
          "locked",
          "session_expired",
          "account_mismatch",
          "premium_required",
          "reset_required",
          "invalid_cursor",
        ].includes(this.value.error ?? "")
      ) {
        this.timer = setTimeout(
          () => {
            if (document.visibilityState !== "hidden") void this.synchronize();
          },
          soon ? 0 : 30_000,
        );
      }
    })();
    return this.sending;
  };
  retry = async () => {
    if (!this.active) {
      this.opening = undefined;
      this.emit({ opening: true, error: null });
      await this.start();
    } else await this.synchronize();
  };
  private reconnect = () => {
    this.emit({ online: navigator.onLine });
    void this.synchronize();
  };
  private disconnect = () => this.emit({ online: false });
  private visible = () => {
    if (document.visibilityState === "visible") this.reconnect();
  };
  async close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    this.channel?.close();
    window.removeEventListener("online", this.reconnect);
    window.removeEventListener("offline", this.disconnect);
    window.removeEventListener("focus", this.reconnect);
    window.removeEventListener("assistant:mutation-confirmed", this.reconnect);
    document.removeEventListener("visibilitychange", this.visible);
    await this.active?.close();
  }
}

const runtimes = new Map<string, FinanceRuntime>();
export function financeRuntime(user: User) {
  let runtime = runtimes.get(user.id);
  if (!runtime) {
    runtime = new FinanceRuntime(user);
    runtimes.set(user.id, runtime);
  }
  return runtime;
}
function closeRuntimes() {
  for (const runtime of runtimes.values()) void runtime.close();
  runtimes.clear();
}
window.addEventListener(FINANCE_SESSION_LOCKED, closeRuntimes);
window.addEventListener("storage", (event) => {
  if (event.key === "eut:local-signed-out" || event.key === "eut.finance.owner") closeRuntimes();
});
