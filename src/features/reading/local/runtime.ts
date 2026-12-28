import type { User } from "../../../../shared/types";
import { openReadingLocal, ReadingLocalError, type ReadingLocalChange, type ReadingLocalStore } from "./store";
export interface ReadingConnection {
  ready: boolean;
  pending: number;
  blocked: number;
  syncing: boolean;
  online: boolean;
  revision: number;
  error: string | null;
}
const failure = (error: unknown) => (error instanceof ReadingLocalError ? error.code : "sync_unavailable");
async function deviceId() {
  const key = "eut.reading.device";
  const old = localStorage.getItem(key);
  if (old) return old;
  const id = crypto.randomUUID();
  localStorage.setItem(key, id);
  return id;
}
export class ReadingRuntime {
  private value: ReadingConnection = {
    ready: false,
    pending: 0,
    blocked: 0,
    syncing: false,
    online: navigator.onLine,
    revision: 0,
    error: null,
  };
  private listeners = new Set<() => void>();
  private active?: ReadingLocalStore;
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
  private emit(patch: Partial<ReadingConnection>) {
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
      this.active = await openReadingLocal({ userId: this.user.id, deviceId: await deviceId() });
      await this.active.rememberSession(this.user);
      await this.refresh();
      this.channel =
        typeof BroadcastChannel === "undefined" ? undefined : new BroadcastChannel(`eut:reading:${this.user.id}`);
      if (this.channel)
        this.channel.onmessage = () => {
          void this.refresh();
          if (navigator.onLine) void this.synchronize();
        };
      window.addEventListener("online", this.reconnect);
      window.addEventListener("offline", this.disconnect);
      void this.synchronize();
    } catch (error) {
      if (!this.closed) this.emit({ error: failure(error) });
    }
  }
  async store() {
    await this.start();
    if (!this.active) throw new ReadingLocalError(this.value.error ?? "closed");
    return this.active;
  }
  async refresh(error: string | null = this.value.error) {
    if (!this.active) return;
    this.emit({ ...(await this.active.status()), revision: this.value.revision + 1, error });
  }
  async write(change: ReadingLocalChange) {
    const result = await (await this.store()).write(change);
    await this.refresh();
    this.channel?.postMessage("write");
    if (this.sending) this.again = true;
    else void this.synchronize();
    return result;
  }
  async isReadingSource(id: string) {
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
  };
  private reconnect = () => {
    this.emit({ online: navigator.onLine });
    if (navigator.onLine) void this.synchronize();
  };
  private disconnect = () => this.emit({ online: false });
  async close() {
    this.closed = true;
    this.channel?.close();
    window.removeEventListener("online", this.reconnect);
    window.removeEventListener("offline", this.disconnect);
    await this.active?.close();
  }
}
const runtimes = new Map<string, ReadingRuntime>();
export function readingRuntime(user: User) {
  let runtime = runtimes.get(user.id);
  if (!runtime) {
    runtime = new ReadingRuntime(user);
    runtimes.set(user.id, runtime);
  }
  return runtime;
}
export function closeReadingRuntimes() {
  for (const runtime of runtimes.values()) void runtime.close();
  runtimes.clear();
}
