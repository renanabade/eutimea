// shared/shopping.ts: pure engine of the SHOPPING LIST (type `shopping`).
//
// A list that is useful at the store: each item has a name (title, DATA), price and quantity (payload). Decisions
// settled (2026-07-06): the list is PERSISTENT (does not reset by date); checking an item means "in the cart" (got
// it), state that lives in completion_log with `identity` granularity (CONTRACTS §3): the key is stable per item,
// so it never leaks or resets from one day to the next. "Clear" is an explicit user action (you fill it and erase
// at the end).
//
// Only the MATH lives here (safe payload reading + sums), pure and testable. Money formatting (Intl.NumberFormat,
// locale) belongs to the client: src/lib/money.ts.

import type { SourceItem } from "./types";

/** Default currency of the sum. CHANGE IT HERE if there is ever currency selection (there is no UI for it now). */
export const SHOPPING_DEFAULT_CURRENCY = "BRL";

/** Item unit price (payload.preco), with a safe floor: a malformed payload never breaks the sum. */
export function shoppingPreco(item: SourceItem): number {
  const p = Number(item.payload?.preco);
  return Number.isFinite(p) && p >= 0 ? p : 0;
}

/** Item quantity (payload.qtde), integer ≥ 1 with a safe floor. */
export function shoppingQtde(item: SourceItem): number {
  const q = Math.floor(Number(item.payload?.qtde));
  return Number.isFinite(q) && q >= 1 ? q : 1;
}

/** Subtotal of ONE line: price × quantity. */
export function shoppingLineTotal(item: SourceItem): number {
  return shoppingPreco(item) * shoppingQtde(item);
}

/** Sum of all given items (hidden ones already filtered out by the caller, if desired). */
export function shoppingTotal(items: SourceItem[]): number {
  return items.reduce((acc, it) => acc + shoppingLineTotal(it), 0);
}

/** Sum of only the items that satisfy the predicate (e.g. those already "in the cart"). */
export function shoppingTotalWhere(items: SourceItem[], keep: (item: SourceItem) => boolean): number {
  return items.reduce((acc, it) => (keep(it) ? acc + shoppingLineTotal(it) : acc), 0);
}
