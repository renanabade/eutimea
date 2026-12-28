// Shortcuts pinned in the Notebook index. It is a per-account navigation preference: the page stays in the real
// hierarchy and also appears in "Fixadas", like Notion favorites.
import { createAccountIdSet } from "./accountIdSet";

const store = createAccountIdSet("writing_pins");

export function useWritingPins() {
  const { pinnedIds, has, toggle } = store.useSet();
  return { pinnedIds, isPinned: has, toggle };
}
