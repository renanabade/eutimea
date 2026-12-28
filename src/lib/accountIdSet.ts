// src/lib/accountIdSet.ts: a set of IDs stored PER ACCOUNT in localStorage, reactive.
//
// It is the machinery that was entirely inside todayPins.ts (N27). When Today got the second set of the same kind
// (the collapsed cards), copying the ~70 lines would have created two places to fix the same cache bug. So the
// machinery moved out of there and both preferences are now a factory call.
//
// The contract it keeps:
//   • per-account key (`eut:<name>:<uid>`), same pact as usePersisted/useLearned;
//   • snapshot with a stable REFERENCE: useSyncExternalStore re-renders forever if it receives a new Set on each
//     call, and the reference only changes when the content really changes;
//   • another tab changed it (`storage` event) → invalidates that account and re-renders;
//   • localStorage unavailable (private tab) → the session still reflects the choice, without persisting.
//
// It is an INTERFACE PREFERENCE, never user data: it does not decide completion, does not become a scoreboard, and
// disappearing from here loses nothing of anyone's.

import { useCallback, useSyncExternalStore } from "react";
import { useAuth } from "@/lib/auth";

const EMPTY: ReadonlySet<string> = new Set();

export interface AccountIdSet {
  pinnedIds: ReadonlySet<string>;
  has: (id: string) => boolean;
  toggle: (id: string) => void;
}

export function createAccountIdSet(name: string) {
  const prefix = `eut:${name}:`;
  const keyFor = (uid: string) => `${prefix}${uid}`;

  const listeners = new Set<() => void>();
  const emit = () => {
    for (const l of listeners) l();
  };
  const subscribe = (cb: () => void) => {
    listeners.add(cb);
    return () => {
      listeners.delete(cb);
    };
  };

  const cache = new Map<string, Set<string>>();

  function readLS(uid: string): Set<string> {
    try {
      const raw = localStorage.getItem(keyFor(uid));
      if (!raw) return new Set();
      const arr = JSON.parse(raw) as unknown;
      return Array.isArray(arr) ? new Set(arr.filter((x): x is string => typeof x === "string")) : new Set();
    } catch {
      return new Set();
    }
  }

  function snapshot(uid: string): Set<string> {
    let s = cache.get(uid);
    if (!s) {
      s = readLS(uid);
      cache.set(uid, s);
    }
    return s;
  }

  function write(uid: string, next: Set<string>) {
    cache.set(uid, next);
    try {
      localStorage.setItem(keyFor(uid), JSON.stringify([...next]));
    } catch {
      /* no persistence (private mode); the session still reflects the choice */
    }
    emit();
  }

  if (typeof window !== "undefined") {
    window.addEventListener("storage", (e) => {
      if (e.key && e.key.startsWith(prefix)) {
        cache.delete(e.key.slice(prefix.length));
        emit();
      }
    });
  }

  /** The preference hook. Only runs LOGGED IN (same pact as usePersisted). */
  function useSet(): AccountIdSet {
    const { data: me } = useAuth();
    const uid = me?.id ?? "anon";
    const pinnedIds = useSyncExternalStore(
      subscribe,
      () => snapshot(uid),
      () => EMPTY as Set<string>, // boot/SSR: no localStorage
    );
    const toggle = useCallback(
      (id: string) => {
        const next = new Set(snapshot(uid));
        if (next.has(id)) next.delete(id);
        else next.add(id);
        write(uid, next);
      },
      [uid],
    );
    const has = useCallback((id: string) => pinnedIds.has(id), [pinnedIds]);
    return { pinnedIds, has, toggle };
  }

  // `read`/`set` exist so the test can reach the machinery without mounting React.
  return { useSet, read: snapshot, write, keyFor };
}
