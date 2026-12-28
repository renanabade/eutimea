import type { NotePage, User } from "../../../../shared/types";
import { openWritingLocal, WritingLocalError, type WritingLocalChange, type WritingLocalStore } from "./store";
export interface WritingConnection {
  ready: boolean;
  pending: number;
  blocked: number;
  syncing: boolean;
  online: boolean;
  revision: number;
  error: string | null;
}
const failure = (error: unknown) => (error instanceof WritingLocalError ? error.code : "sync_unavailable");
async function deviceId() {
  const key = "eut.writing.device",
    old = localStorage.getItem(key);
  if (old) return old;
  const id = crypto.randomUUID();
  localStorage.setItem(key, id);
  return id;
}
type Content = { title: string; body: string };
export interface WritingContentEditor {
  checkpoint(data: Content): Promise<NotePage>;
  flush(): Promise<void>;
  release(): void;
}
export class WritingRuntime {
  private value: WritingConnection = {
    ready: false,
    pending: 0,
    blocked: 0,
    syncing: false,
    online: navigator.onLine,
    revision: 0,
    error: null,
  };
  private listeners = new Set<() => void>();
  private active?: WritingLocalStore;
  private opening?: Promise<void>;
  private sending?: Promise<void>;
  private closed = false;
  private again = false;
  private editors = new Set<() => void>();
  constructor(readonly user: User) {}
  snapshot = () => this.value;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  private emit(patch: Partial<WritingConnection>) {
    if (!this.closed) {
      this.value = { ...this.value, ...patch };
      this.listeners.forEach((fn) => fn());
    }
  }
  private check() {
    if (this.closed) throw new WritingLocalError("closed");
  }
  async start() {
    this.check();
    return (this.opening ??= this.open());
  }
  private async open() {
    try {
      const store = await openWritingLocal({ userId: this.user.id, deviceId: await deviceId() });
      if (this.closed) {
        await store.close();
        return;
      }
      this.active = store;
      await store.rememberSession(this.user);
      this.check();
      await this.refresh();
      this.check();
      window.addEventListener("online", this.reconnect);
      window.addEventListener("offline", this.disconnect);
      void this.synchronize();
    } catch (error) {
      this.emit({ error: failure(error) });
    }
  }
  async store() {
    await this.start();
    this.check();
    if (!this.active) throw new WritingLocalError(this.value.error ?? "closed");
    return this.active;
  }
  async refresh(error: string | null = this.value.error, contentOnly = false) {
    if (this.active && !this.closed)
      this.emit({ ...(await this.active.status()), revision: this.value.revision + (contentOnly ? 0 : 1), error });
  }
  async write(change: WritingLocalChange) {
    const result = await (await this.store()).write(change);
    this.check();
    await this.refresh();
    this.check();
    if (this.sending) this.again = true;
    else void this.synchronize();
    return result;
  }
  createContentEditor(id: string): WritingContentEditor {
    type Waiter = { resolve(page: NotePage): void; reject(error: unknown): void };
    let tailId: string | undefined, next: { data: Content; waiters: Waiter[] } | undefined;
    let working: Promise<void> | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    let released = false,
      revision = 0,
      requestedRevision = 0;
    const cancelTimer = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    };
    const cancel = () => {
      cancelTimer();
      next?.waiters.forEach((waiter) => waiter.reject(new WritingLocalError("closed")));
      next = undefined;
    };
    this.editors.add(cancel);
    const run = async () => {
      while (next && !this.closed) {
        const current = next;
        next = undefined;
        try {
          const result = await (await this.store()).checkpointContent(id, current.data, tailId);
          this.check();
          if (!result.page) throw new WritingLocalError("not_found");
          tailId = result.operation_id;
          current.waiters.forEach((waiter) => waiter.resolve(result.page!));
          // Content updates the affected cache row directly; no full-tree refetch per key.
          void this.refresh(this.value.error, true).catch(() => {});
        } catch (error) {
          current.waiters.forEach((waiter) => waiter.reject(error));
        }
      }
    };
    const pump = () => {
      if (!working && next && !this.closed)
        working = run().finally(() => {
          working = undefined;
          pump();
        });
    };
    const drain = async () => {
      while (working) await working;
    };
    const flush = async () => {
      cancelTimer();
      await drain();
      if (!this.closed && requestedRevision < revision) {
        requestedRevision = revision;
        if (this.sending) this.again = true;
        await this.synchronize();
      }
    };
    return {
      checkpoint: (data) => {
        if (this.closed || released) return Promise.reject(new WritingLocalError("closed"));
        revision++;
        const promise = new Promise<NotePage>((resolve, reject) => {
          if (next) {
            next.data = { ...data };
            next.waiters.push({ resolve, reject });
          } else next = { data: { ...data }, waiters: [{ resolve, reject }] };
        });
        pump();
        cancelTimer();
        timer = setTimeout(() => {
          void flush().catch(() => {});
        }, 700);
        return promise;
      },
      flush,
      release: () => {
        released = true;
        void flush()
          .catch(() => {})
          .finally(() => {
            this.editors.delete(cancel);
          });
      },
    };
  }
  synchronize = async () => {
    if (this.sending || this.closed || !navigator.onLine) return this.sending;
    if (!this.active) await this.start();
    if (!this.active || this.closed) return;
    const store = this.active;
    this.sending = (async () => {
      this.emit({ syncing: true, online: true });
      let error: string | null = null;
      try {
        await store.sync();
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
    this.editors.forEach((cancel) => cancel());
    this.editors.clear();
    window.removeEventListener("online", this.reconnect);
    window.removeEventListener("offline", this.disconnect);
    await this.active?.close();
  }
}
const runtimes = new Map<string, WritingRuntime>();
export function writingRuntime(user: User) {
  let runtime = runtimes.get(user.id);
  if (!runtime) {
    runtime = new WritingRuntime(user);
    runtimes.set(user.id, runtime);
  }
  return runtime;
}
export function closeWritingRuntimes() {
  for (const runtime of runtimes.values()) void runtime.close();
  runtimes.clear();
}
