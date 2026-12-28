// src/lib/useLearned.ts: "a house does not label its furniture": a screen's teaching RETIRES on its own.
//
// Counts visits to a screen (localStorage, PER ACCOUNT). For the first `after` visits the screen is in LEARNING
// mode (shows the labels: legends, descriptors, teaching sentence); after that it is AT HOME (the labels go quiet,
// content only). The user can reopen the teaching at any time (the "?") without resetting the learning (`reveal`)
// or DISMISS it for good ("got it"), `dismiss`.
//
// General test 2026-07: the key was per BROWSER (`eut:learned:<tela>`), so a new account in the same browser
// inherited the previous one's "learned" state and never saw the teaching. Now the key carries the account id (same
// pact as OnboardingGate: `eut:onboarded:<uid>`). The old key stays orphaned, harmless.

import { useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";

export interface Learned {
  /** true = already learned this screen ("at home" mode); false = still learning. */
  learned: boolean;
  /** the user reopened the teaching manually (the "?"). */
  reveal: boolean;
  /** show the teaching NOW = still learning OR reopened. */
  teaching: boolean;
  /** toggles the reveal (the "?" button). */
  toggleReveal: () => void;
  /** dismisses the teaching for good ("got it"): marks it as learned without waiting for the visits. */
  dismiss: () => void;
}

/**
 * @param key screen identifier (e.g. "areas"). @param after how many visits until "learned". @param alreadyAtHome
 * the screen has ANOTHER proof that the person already understood, e.g. they already created areas and sources. It
 * counts for more than the visit count, which is per DEVICE: changing phones or clearing the browser made a full
 * account get the whole "where do I put this?" screen again. Real data is not erased with localStorage, so whoever
 * already lives here does not meet the labels on the furniture again. The "?" still reopens the teaching for
 * whoever wants it.
 */
export function useLearned(key: string, after = 3, alreadyAtHome = false): Learned {
  // The hook only runs LOGGED IN (AuthGate) → the /auth/me cache is already populated on the 1st render.
  const { data: me } = useAuth();
  const storeKey = `eut:learned:${me?.id ?? "anon"}:${key}`;
  // visits BEFORE this one (read once on mount; stable during the session).
  const [visits] = useState<number>(() => {
    try {
      const n = Number(localStorage.getItem(storeKey) ?? "0");
      return Number.isFinite(n) && n >= 0 ? n : 0;
    } catch {
      return 0;
    }
  });
  const [reveal, setReveal] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  // records the current visit (persists for next time). Once per mount.
  useEffect(() => {
    try {
      localStorage.setItem(storeKey, String(visits + 1));
    } catch {
      /* localStorage unavailable (private/denied mode) → no persistence, that is fine */
    }
  }, [storeKey, visits]);

  const dismiss = () => {
    setDismissed(true);
    setReveal(false);
    try {
      localStorage.setItem(storeKey, String(Math.max(after, visits + 1)));
    } catch {
      /* without persistence, the dismiss applies only in this session */
    }
  };

  const learned = dismissed || visits >= after || alreadyAtHome;
  return { learned, reveal, teaching: !learned || reveal, toggleReveal: () => setReveal((v) => !v), dismiss };
}
