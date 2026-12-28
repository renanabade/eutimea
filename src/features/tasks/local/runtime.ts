import type { User } from "@shared/types";
import { financeDeviceId, assertFinanceSession } from "@/features/finance/local/session";
import { openTaskLocal, TaskLocalError, type TaskLocalChange, type TaskLocalStore } from "./store";

export interface TaskConnection {
  ready: boolean;
  pending: number;
  blocked: number;
  syncing: boolean;
  online: boolean;
  revision: number;
  error: string | null;
}
const failure = (error: unknown) => (error instanceof TaskLocalError ? error.code : "sync_unavailable");

export class TaskRuntime {
  private value: TaskConnection = {
    ready: false,
    pending: 0,
    blocked: 0,
    syncing: false,
    online: navigator.onLine,
    revision: 0,
    error: null,
  };
  private listeners = new Set<() => void>();
  private active?: TaskLocalStore;
  private opening?: Promise<void>;
  private sending?: Promise<void>;
  private closed = false;
  private epoch = 0;
  private again = false;
  private channel?: BroadcastChannel;
  constructor(public user: User) {}
  /** Keeps the remembered identity current, so the next boot opens with today's account data. */
  async remember(user: User) {
    this.user = user;
    if (this.active && !this.closed) await this.active.rememberSession(user);
  }
  snapshot = () => this.value;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private emit(patch: Partial<TaskConnection>) {
    if (!this.closed) {
      this.value = { ...this.value, ...patch };
      this.listeners.forEach((listener) => listener());
    }
  }
  async start() {
    return (this.opening ??= this.open());
  }
  private async open() {
    const epoch = ++this.epoch;
    try {
      assertFinanceSession(this.user.id);
      this.active = await openTaskLocal({ userId: this.user.id, deviceId: await financeDeviceId() });
      if (this.closed || epoch !== this.epoch) {
        await this.active.close();
        this.active = undefined;
        return;
      }
      await this.active.rememberSession(this.user);
      await this.refresh();
      if (this.closed || epoch !== this.epoch) {
        await this.active.close();
        this.active = undefined;
        return;
      }
      if (typeof BroadcastChannel !== "undefined") {
        this.channel = new BroadcastChannel(`eut:tasks:${this.user.id}`);
        this.channel.onmessage = () => {
          void this.refresh();
          if (navigator.onLine) void this.synchronize();
        };
      }
      window.addEventListener("online", this.reconnect);
      window.addEventListener("offline", this.disconnect);
      window.addEventListener("focus", this.reconnect);
      window.addEventListener("assistant:mutation-confirmed", this.reconnect);
      void this.synchronize();
    } catch (error) {
      if (!this.closed && epoch === this.epoch) this.emit({ error: failure(error) });
    }
  }
  async store() {
    await this.start();
    assertFinanceSession(this.user.id);
    if (!this.active) throw new TaskLocalError(this.value.error ?? "closed");
    return this.active;
  }
  async refresh(error: string | null = this.value.error) {
    if (!this.active) return;
    const status = await this.active.status();
    this.emit({ ...status, revision: this.value.revision + 1, error });
  }
  async write(change: TaskLocalChange) {
    const result = await (await this.store()).write(change);
    await this.refresh();
    this.channel?.postMessage("write");
    if (this.sending) this.again = true;
    else void this.synchronize();
    return result;
  }
  async isTaskSource(sourceId: string) {
    return (await (await this.store()).sources()).some((source) => source.id === sourceId);
  }
  synchronize = async () => {
    if (this.sending || this.closed || !navigator.onLine) return this.sending;
    if (!this.active) {
      await this.start();
      if (!this.active) return;
    }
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
      if (!this.closed && this.again) {
        this.again = false;
        void this.synchronize();
      }
    });
    return this.sending;
  };
  private reconnect = () => {
    this.emit({ online: navigator.onLine });
    void this.refresh().then(() => {
      if (navigator.onLine) return this.synchronize();
    });
  };
  private disconnect = () => this.emit({ online: false });
  async close() {
    this.closed = true;
    this.epoch++;
    this.channel?.close();
    window.removeEventListener("online", this.reconnect);
    window.removeEventListener("offline", this.disconnect);
    window.removeEventListener("focus", this.reconnect);
    window.removeEventListener("assistant:mutation-confirmed", this.reconnect);
    await this.active?.close();
  }
}

const runtimes = new Map<string, TaskRuntime>();
export function taskRuntime(user: User) {
  let runtime = runtimes.get(user.id);
  if (!runtime) {
    runtime = new TaskRuntime(user);
    runtimes.set(user.id, runtime);
  }
  return runtime;
}
export async function rememberTaskUser(user: User) {
  await runtimes.get(user.id)?.remember(user);
}
export function closeTaskRuntimes() {
  for (const runtime of runtimes.values()) void runtime.close();
  runtimes.clear();
}
