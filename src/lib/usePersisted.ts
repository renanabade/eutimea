// src/lib/usePersisted.ts: UI preference persisted PER ACCOUNT (same pact as useLearned/OnboardingGate:
// `eut:<key>:<uid>`). It is for interface choices that are not user data (do not go through the server, do not sync
// across devices) but should not be lost on leaving the screen either, e.g. "Sort by urgency" in Tasks (T5,
// 2026-07-18) was a loose useState and forgot the choice as soon as you left the tab.
//
// The hook only runs LOGGED IN (AuthGate) → the /auth/me cache is already populated on the 1st render, like
// useLearned.

import { useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";

/**
 * @param key preference identifier (e.g. "tasks_sort"). @param initial value when nothing is saved (or the saved
 * one is invalid). @param allowed accepted values: protects against junk from an old version of the key.
 */
export function usePersistedChoice<T extends string>(
  key: string,
  initial: T,
  allowed: readonly T[],
): [T, (next: T) => void] {
  const { data: me } = useAuth();
  const storeKey = `eut:${key}:${me?.id ?? "anon"}`;

  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(storeKey);
      return raw && (allowed as readonly string[]).includes(raw) ? (raw as T) : initial;
    } catch {
      return initial;
    }
  });

  // Some allowlists arrive after the first render (e.g. Tasks board sections). If another screen just saved a valid
  // choice and navigated here, reread it as soon as that option exists; without this the premature mount discarded
  // the link and opened on "All".
  const allowedKey = allowed.join("\u0000");
  useEffect(() => {
    try {
      const raw = localStorage.getItem(storeKey);
      if (raw !== null && (allowed as readonly string[]).includes(raw)) {
        setValue(raw as T);
      }
    } catch {
      /* localStorage unavailable: keeps the current state */
    }
  }, [storeKey, allowedKey]);

  const setPersisted = (next: T) => {
    setValue(next);
    try {
      localStorage.setItem(storeKey, next);
    } catch {
      /* localStorage unavailable (private/denied mode) → no persistence, that is fine */
    }
  };

  return [value, setPersisted];
}
