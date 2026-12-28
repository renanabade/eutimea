// src/lib/todayPins.ts: which sources the person PINNED to the top of THEIR Today (N27).
//
// Sister of "On Today" (0013): it is a per-account INTERFACE PREFERENCE, not user data. It decides only the
// mirroring ORDER on Today, never completion or scoreboard. Pinning keeps the important sources ahead of the
// masonry's manual order.
//
// Where it lives: "On Today" writes to `user_source_prefs` in the worker (syncs across devices). This package
// (design front, no worker) stores the pin LOCALLY per account: `eut:today_pins:<uid>`. The storage machinery lives
// in ./accountIdSet.ts, shared with the collapsed Today cards. RECORDED PENDING ITEM: promote to
// `user_source_prefs.pin_today` (additive, mirroring hide_today) when the worker front opens; then it syncs across
// devices like On Today.

import { createAccountIdSet } from "./accountIdSet";

const store = createAccountIdSet("today_pins");

/** Today pins of the current account (reactive Set) + gestures. */
export function useTodayPins() {
  const { pinnedIds, has, toggle } = store.useSet();
  return { pinnedIds, isPinned: has, toggle };
}
