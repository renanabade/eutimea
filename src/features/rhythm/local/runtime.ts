import type { User } from "../../../../shared/types";
import { openRhythmLocal, RhythmLocalError, type RhythmLocalChange, type RhythmLocalStore } from "./store";
export interface RhythmConnection {
  ready: boolean;
  pending: number;
  blocked: number;
  syncing: boolean;
  online: boolean;
  revision: number;
  error: string | null;
}
const failure = (error: unknown) => (error instanceof RhythmLocalError ? error.code : "sync_unavailable");
async function deviceId() {
  const key = "eut.rhythm.device";
  const old = localStorage.getItem(key);
  if (old) return old;
  const id = crypto.randomUUID();
  localStorage.setItem(key, id);
  return id;
}
export class RhythmRuntime {
  private value: RhythmConnection = {
    ready: false,
    pending: 0,
    blocked: 0,
    syncing: false,
    online: navigator.onLine,
    revision: 0,
    error: null,
  };
  private listeners = new Set<() => void>();
  private active?: RhythmLocalStore;
  private opening?: Promise<void>;
  private sending?: Promise<void>;
  private closed = false;
  private again = false;
  private channel?: BroadcastChannel;
  constructor(readonly user: User) {}
  snapshot = () => this.value;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  private emit(patch: Partial<RhythmConnection>) {
    if (!this.closed) {
      this.value = { ...this.value, ...patch };
      this.listeners.forEach((fn) => fn());
    }
  }
  async start() {
    return (this.opening ??= this.open());
  }
  private async open() {
    try {
      this.active = await openRhythmLocal({ userId: this.user.id, deviceId: await deviceId() });
      await this.active.rememberSession(this.user);
      await this.refresh();
      this.channel =
        typeof BroadcastChannel === "undefined" ? undefined : new BroadcastChannel(`eut:rhythm:${this.user.id}`);
      if (this.channel)
        this.channel.onmessage = () => {
          void this.refresh();
          if (navigator.onLine) void this.synchronize();
        };
      window.addEventListener("online", this.reconnect);
      window.addEventListener("offline", this.disconnect);
      window.addEventListener("focus", this.reconnect);
      if (typeof document !== "undefined") document.addEventListener("visibilitychange", this.onVisible);
      window.addEventListener("assistant:mutation-confirmed", this.reconnect);
      void this.synchronize();
    } catch (error) {
      if (!this.closed) this.emit({ error: failure(error) });
    }
  }
  async store() {
    await this.start();
    if (!this.active) throw new RhythmLocalError(this.value.error ?? "closed");
    return this.active;
  }
  async refresh(error: string | null = this.value.error) {
    if (!this.active) return;
    this.emit({ ...(await this.active.status()), revision: this.value.revision + 1, error });
  }
  async write(change: RhythmLocalChange) {
    const result = await (await this.store()).write(change);
    await this.refresh();
    this.channel?.postMessage("write");
    if (this.sending) this.again = true;
    else void this.synchronize();
    return result;
  }
  async isRhythmSource(id: string) {
    return (await (await this.store()).sources()).some((source) => source.id === id);
  }
  synchronize = async () => {
    if (this.sending || this.closed || !navigator.onLine) return this.sending;
    if (!this.active) await this.start();
    if (!this.active) return;
    this.sending = (async () => {
      this.emit({ syncing: true, online: true });
      let error: string | null = null;
      try {
        await this.active!.sync();
      } catch (cause) {
        error = failure(cause);
      }
      await this.refresh(error);
      this.emit({ syncing: false });
    })().finally(() => {
      this.sending = undefined;
      const again = this.again;
      this.again = false;
      if (again && !this.closed && !this.value.error) void this.synchronize();
    });
    return this.sending;
  }; // Like Tasks (#63 C1): returning to a window rereads the local database and pulls from the server, so a check
  // made in another window or device appears without reloading.
  private reconnect = () => {
    this.emit({ online: navigator.onLine });
    void this.refresh().then(() => {
      if (navigator.onLine) return this.synchronize();
    });
  };
  private onVisible = () => {
    if (typeof document !== "undefined" && document.visibilityState === "visible") this.reconnect();
  };
  private disconnect = () => this.emit({ online: false });
  async close() {
    this.closed = true;
    this.channel?.close();
    window.removeEventListener("online", this.reconnect);
    window.removeEventListener("offline", this.disconnect);
    window.removeEventListener("focus", this.reconnect);
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", this.onVisible);
    window.removeEventListener("assistant:mutation-confirmed", this.reconnect);
    await this.active?.close();
  }
}
const runtimes = new Map<string, RhythmRuntime>();
export function rhythmRuntime(user: User) {
  let runtime = runtimes.get(user.id);
  if (!runtime) {
    runtime = new RhythmRuntime(user);
    runtimes.set(user.id, runtime);
  }
  return runtime;
}
export function closeRhythmRuntimes() {
  for (const runtime of runtimes.values()) void runtime.close();
  runtimes.clear();
}
