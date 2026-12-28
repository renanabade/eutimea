// src/features/today/whatsNewGate.ts: who sees the what's new window (WhatsNewNotice). Pure rule:
//
// • Account created after this version's launch, or less than 12 hours ago: never sees it. The milestone is
//   recorded silently (they already know the app as it is).
// • Account with no habit at all: does not see it now. On top of "Crie seu primeiro hábito" the window delayed the
//   first step; it waits until the account has a habit.
// • With another window open (celebration, redesign, tour), it waits for the next clean load.

/**
 * Launch of the version that brought Studies back (hint `whats-new-2027-01`). Set correctly on publish day: whoever
 * created an account before this date and already has a habit sees the window.
 */
export const WHATS_NEW_RELEASE_DATE = "2026-12-28T00:00:00Z";
export const EXISTING_ACCOUNT_MIN_AGE_MS = 12 * 60 * 60 * 1000;

export function parseCreatedAtMs(raw: string | undefined | null): number {
  if (!raw) return NaN;
  const iso = /[zZ]|[+-]\d{2}:\d{2}$/.test(raw) ? raw : `${raw.replace(" ", "T")}Z`;
  return new Date(iso).getTime();
}

export type WhatsNewDecision = "show" | "silent" | "wait";

export function whatsNewDecision(input: {
  createdAt: string | undefined | null;
  isDemo: boolean;
  hasRhythmItem: boolean;
  now?: number;
}): WhatsNewDecision {
  const created = parseCreatedAtMs(input.createdAt);
  if (input.isDemo || Number.isNaN(created)) return "wait";
  const now = input.now ?? Date.now();
  if (created >= Date.parse(WHATS_NEW_RELEASE_DATE) || now - created < EXISTING_ACCOUNT_MIN_AGE_MS) return "silent";
  return input.hasRhythmItem ? "show" : "wait";
}
