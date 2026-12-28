import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { User } from "@shared/types";
import type { LibraryChange } from "@shared/reading/library";
import { useAuth } from "@/lib/auth";
import { openLibraryStore } from "./libraryStore";
import { readingRuntime } from "./local/runtime";

const empty = {
  ready: false,
  pending: 0,
  blocked: 0,
  online: false,
  syncing: false,
  revision: 0,
  error: null as string | null,
};
class LibraryRuntime {
  private state = { ...empty };
  private listeners = new Set<() => void>();
  private active?: Awaited<ReturnType<typeof openLibraryStore>>;
  private opening?: Promise<void>;
  private sending?: Promise<void>;
  private channel?: BroadcastChannel;
  private again = false;
  private closed = false;
  private timer?: ReturnType<typeof setInterval>;
  constructor(readonly user: User) {}
  snapshot = () => this.state;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  private emit(patch: Partial<typeof empty>) {
    if (this.closed) return;
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }
  async close() {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.channel?.close();
    window.removeEventListener("online", this.synchronize);
    window.removeEventListener("focus", this.synchronize);
    await this.sending?.catch(() => {});
    await this.active?.close();
  }
  start() {
    return (this.opening ??= this.open());
  }
  private async open() {
    try {
      const key = "eut.reading.library.device",
        deviceId = localStorage.getItem(key) ?? crypto.randomUUID();
      localStorage.setItem(key, deviceId);
      this.active = await openLibraryStore({ userId: this.user.id, deviceId });
      await this.refresh();
      this.channel =
        typeof BroadcastChannel === "undefined"
          ? undefined
          : new BroadcastChannel("eut:reading-library:" + this.user.id);
      if (this.channel)
        this.channel.onmessage = () => {
          void this.refresh();
          void this.synchronize();
        };
      window.addEventListener("online", this.synchronize);
      window.addEventListener("focus", this.synchronize);
      this.timer = setInterval(() => {
        if (document.visibilityState === "visible") void this.synchronize();
      }, 30000);
      void this.synchronize();
    } catch (e) {
      this.emit({ error: (e as Error).message });
    }
  }
  async store() {
    await this.start();
    if (!this.active) throw new Error("storage_unavailable");
    return this.active;
  }
  async refresh(error: string | null = null) {
    if (this.active)
      this.emit({
        ...(await this.active.status()),
        revision: this.state.revision + 1,
        online: navigator.onLine,
        error,
      });
  }
  async write(change: LibraryChange) {
    const saved = await (await this.store()).write(change);
    await this.refresh();
    this.channel?.postMessage("write");
    if (this.sending) this.again = true;
    else void this.synchronize();
    return saved;
  }
  synchronize = async () => {
    if (this.closed || this.sending || !navigator.onLine || !this.active) return this.sending;
    this.sending = (async () => {
      this.emit({ syncing: true });
      let error: string | null = null;
      try {
        // Drain an old client's encrypted outbox before reading the migrated snapshot.
        const legacy = readingRuntime(this.user);
        await legacy.start();
        if (legacy.snapshot().pending > 0) {
          await legacy.synchronize();
          if (legacy.snapshot().pending > 0) throw new Error("legacy_sync_pending");
        }
        await this.active!.sync();
      } catch (e) {
        error = (e as Error).message;
      }
      await this.refresh(error);
      this.emit({ syncing: false });
    })().finally(() => {
      this.sending = undefined;
      if (this.again) {
        this.again = false;
        void this.synchronize();
      }
    });
    return this.sending;
  };
}
const runtimes = new Map<string, LibraryRuntime>(),
  emptySnapshot = () => empty,
  emptySubscribe = () => () => {};
export function useLibraryConnection() {
  const { data: user } = useAuth();
  const runtime = useMemo(() => {
    if (!user) return null;
    let value = runtimes.get(user.id);
    if (!value) {
      value = new LibraryRuntime(user);
      runtimes.set(user.id, value);
    }
    return value;
  }, [user?.id]);
  const state = useSyncExternalStore(runtime?.subscribe ?? emptySubscribe, runtime?.snapshot ?? emptySnapshot);
  useEffect(() => {
    if (runtime) void runtime.start();
  }, [runtime]);
  return { runtime, state, userId: user?.id };
}
export function useLibrary() {
  const { runtime, state, userId } = useLibraryConnection(),
    qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["reading-library", userId] });
  }, [qc, userId, state.revision]);
  const query = useQuery({
    queryKey: ["reading-library", userId],
    enabled: !!runtime && state.ready,
    networkMode: "always",
    queryFn: async () => (await runtime!.store()).snapshot(),
  });
  return {
    ...query,
    ready: !!query.data,
    isError: query.isError || !!state.error,
    connection: { runtime, state, userId },
  };
}
export function useLibraryWrite() {
  const { runtime } = useLibraryConnection();
  return useMutation({
    networkMode: "always",
    mutationFn: async (change: LibraryChange) => {
      if (!runtime) throw new Error("session_expired");
      return runtime.write(change);
    },
  });
}

export function closeLibraryRuntimes() {
  for (const runtime of runtimes.values()) void runtime.close();
  runtimes.clear();
}
