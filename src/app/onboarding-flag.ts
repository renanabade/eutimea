// src/app/onboarding-flag.ts: "has already been through onboarding", in a LIGHT module. Kept SEPARATE from
// OnboardingGate (which pulls in the router + all feature pages): this way the public InvitePage sets the flag
// without dragging the whole app into the initial bundle.
//
// The truth lives in the ACCOUNT (users.onboarded_at, via POST /auth/progress). localStorage is only a shortcut for
// this session/device: it used to be the only source, and a new browser repeated the introduction for people who
// had already been through it.

import type { User } from "@shared/types";
import type { AccountProgress } from "@shared/schemas";
import { api } from "@/lib/api";

const flagKey = (userId: string) => `eut:onboarded:${userId}`;
const completedInSession = new Set<string>();

function localFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}
function setLocalFlag(key: string): void {
  try {
    localStorage.setItem(key, "1");
  } catch {
    /* localStorage unavailable: valid for this session only */
  }
}

/** Saves the milestone to the account. With no network, retries when the connection returns. */
function recordProgress(body: AccountProgress): void {
  const send = () => {
    void api.post<{ user: User }>("/auth/progress", body).catch(() => {});
  };
  if (typeof navigator === "undefined" || navigator.onLine) send();
  else window.addEventListener("online", send, { once: true });
}

/**
 * Has the account already finished (or skipped) onboarding? The account decides; the device only remembers what it
 * has already seen.
 */
export function isOnboarded(user: Pick<User, "id" | "onboarded_at">): boolean {
  return user.onboarded_at != null || completedInSession.has(user.id) || localFlag(flagKey(user.id));
}

/** Marks onboarding as complete ON THE ACCOUNT (e.g. someone who joins by invite never goes through it). */
export function markOnboarded(userId: string): void {
  completedInSession.add(userId);
  setLocalFlag(flagKey(userId));
  recordProgress({ onboarded: true });
}
