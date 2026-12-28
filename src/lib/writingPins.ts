// Atalhos fixados no índice do Caderno. É preferência de navegação por conta: a página continua
// na hierarquia real e também aparece em "Fixadas", como os favoritos do Notion.
import { createAccountIdSet } from "./accountIdSet";

const store = createAccountIdSet("writing_pins");

export function useWritingPins() {
  const { pinnedIds, has, toggle } = store.useSet();
  return { pinnedIds, isPinned: has, toggle };
}
