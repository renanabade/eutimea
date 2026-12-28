import { useQueryClient } from "@tanstack/react-query";
import type { User } from "@shared/types";
import { api } from "./api";
import { ME_KEY, useAuth } from "./auth";

// A dismissed card lives in the account (users.hints_seen), so it stays dismissed after reloading,
// syncing or opening another device. This device remembers it too until the account answers.
const localKey = (account: string, hint: string) => `eut:hint:${account}:${hint}`;

function seenHere(account: string, hint: string): boolean {
  try {
    return localStorage.getItem(localKey(account, hint)) === "1";
  } catch {
    return false;
  }
}

export function useAccountHint(hint: string): { seen: boolean; dismiss: () => void } {
  const { data: user } = useAuth();
  const qc = useQueryClient();
  const seen = !user || (user.hints_seen ?? []).includes(hint) || seenHere(user.id, hint);
  const dismiss = () => {
    if (!user) return;
    try {
      localStorage.setItem(localKey(user.id, hint), "1");
    } catch {
      /* the account still records it */
    }
    qc.setQueryData<User | null>(ME_KEY, (current) =>
      current && current.id === user.id && !(current.hints_seen ?? []).includes(hint)
        ? { ...current, hints_seen: [...(current.hints_seen ?? []), hint] }
        : current,
    );
    const send = () => {
      void api.post<{ user: User }>("/auth/progress", { hint_seen: hint }).catch(() => {});
    };
    if (navigator.onLine) send();
    else window.addEventListener("online", send, { once: true });
  };
  return { seen, dismiss };
}
