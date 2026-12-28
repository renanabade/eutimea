// src/lib/todayPriorities.ts: DAY PRIORITIES on Today (shared/todayPriorities.ts, CONTRACTS §18).
//
// Works offline: the choice applies right away from the account's local copy (`eut:today_priorities:<uid>`, only
// source_keys, never text) and goes to the server when there is network. Across devices the newest choice wins
// (client_updated_at), the same rule as the Worker. Choosing does not complete anything.
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { newerPriorities, TODAY_PRIORITIES_MAX, type TodayPriorities } from "@shared/todayPriorities";
import { api } from "./api";
import { useAuth } from "./auth";

type Local = TodayPriorities & { pending: boolean };
const keyFor = (uid: string) => `eut:today_priorities:${uid}`;
const listeners = new Set<() => void>();
const cache = new Map<string, Local | null>();
const emit = () => {
  for (const listener of listeners) listener();
};

function read(uid: string): Local | null {
  if (cache.has(uid)) return cache.get(uid)!;
  let value: Local | null = null;
  try {
    const parsed = JSON.parse(localStorage.getItem(keyFor(uid)) ?? "null") as Local | null;
    if (
      parsed &&
      typeof parsed.date === "string" &&
      Array.isArray(parsed.keys) &&
      typeof parsed.client_updated_at === "number"
    )
      value = parsed;
  } catch {
    /* no storage or corrupted value: starts empty */
  }
  cache.set(uid, value);
  return value;
}

function write(uid: string, value: Local) {
  cache.set(uid, value);
  try {
    localStorage.setItem(keyFor(uid), JSON.stringify(value));
  } catch {
    /* private tab: applies only in this session */
  }
  emit();
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (!event.key?.startsWith("eut:today_priorities:")) return;
    cache.delete(event.key.slice("eut:today_priorities:".length));
    emit();
  });
}

/** Deletes the account's local copy (account deletion on this device). */
export function clearLocalTodayPriorities(uid: string) {
  cache.delete(uid);
  try {
    localStorage.removeItem(keyFor(uid));
  } catch {
    /* nothing saved */
  }
  emit();
}

const queryKey = (uid: string, date: string) => ["today-priorities", uid, date] as const;

export function useTodayPriorities(date: string) {
  const { data: user } = useAuth();
  const uid = user?.id ?? "";
  const client = useQueryClient();
  const local = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => (uid ? read(uid) : null),
  );
  const server = useQuery({
    queryKey: queryKey(uid, date),
    enabled: !!uid,
    queryFn: () => api.get<TodayPriorities>(`/today-priorities?date=${date}`),
  });

  // Sends the pending choice; the server response (which applies the newest-wins rule) stays.
  const flush = useCallback(async () => {
    const pending = uid ? read(uid) : null;
    if (!pending?.pending) return;
    try {
      const saved = await api.put<TodayPriorities>("/today-priorities", {
        date: pending.date,
        keys: pending.keys,
        client_updated_at: pending.client_updated_at,
      });
      const now = read(uid);
      if (now && now.date === pending.date && now.client_updated_at === pending.client_updated_at)
        write(uid, { ...saved, pending: false });
      client.setQueryData(queryKey(uid, saved.date), saved);
    } catch {
      /* offline or error: stays pending and retries */
    }
  }, [uid, client]);

  useEffect(() => {
    void flush();
    window.addEventListener("online", flush);
    return () => window.removeEventListener("online", flush);
  }, [flush]);

  const localToday = local && local.date === date ? local : null;
  const current = server.data ? newerPriorities(localToday, server.data) : localToday;
  const keys = current?.keys ?? [];

  const set = useCallback(
    (next: string[]) => {
      if (!uid) return;
      const base = Math.max(Date.now(), (current?.client_updated_at ?? 0) + 1);
      write(uid, { date, keys: next.slice(0, TODAY_PRIORITIES_MAX), client_updated_at: base, pending: true });
      void flush();
    },
    [uid, date, current?.client_updated_at, flush],
  );

  const toggle = useCallback(
    (key: string) => {
      if (keys.includes(key)) set(keys.filter((k) => k !== key));
      else if (keys.length < TODAY_PRIORITIES_MAX) set([...keys, key]);
    },
    [keys, set],
  );

  return {
    keys,
    ready: !!uid && (server.isFetched || !!localToday),
    toggle,
    full: keys.length >= TODAY_PRIORITIES_MAX,
  };
}
