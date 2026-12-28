// src/lib/todayCollapsed.ts: which Today cards the person COLLAPSED.
//
// User request (2026-08-05): an optional dropdown on the TODAY cards, so whoever wants can click to hide a
// completed card and free space, but optional, not automatic. The "not automatic" is the part that rules:
//
// • collapsing is ALWAYS the user's gesture. Nothing vanishes on its own for being done: a card that evaporates on
//   completion turns "I finished" into a reward and removes from view what the person still wants to see;
// • the collapsed card is still there, with its name in view and the reopen gesture beside it. Collapsing frees
//   space; it does not hide or delete;
// • the offer only appears when EVERYTHING in that card is done. Collapsing a card with something open would hide
//   what still awaits you.
//
// Per-account interface preference, in localStorage (`eut:today_collapsed:<uid>`): same machinery as the pins
// (./accountIdSet.ts), same key pact.

import { createAccountIdSet } from "./accountIdSet";

const store = createAccountIdSet("today_collapsed");

/** Collapsed cards of the current account (reactive Set) + the collapse/reopen gesture. */
export function useTodayCollapsed() {
  const { pinnedIds, has, toggle } = store.useSet();
  return { collapsedIds: pinnedIds, isCollapsed: has, toggle };
}
