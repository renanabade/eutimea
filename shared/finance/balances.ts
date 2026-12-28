import type { Account, FinanceAccountKind } from "./contracts";

export interface AccountMovement {
  entrou: number;
  gastou: number;
  mandou: number;
  recebeu: number;
}

/**
 * Full history: paying a card is a transfer received, without counting the expense twice.
 * Preserves the current statement rule: income and outgoing transfers do not change it.
 */
export function accountBalance(
  opening: number,
  kind: FinanceAccountKind,
  movement: AccountMovement,
): Pick<Account, "balance_cents" | "invoice_cents"> {
  return {
    balance_cents:
      kind === "card" ? null : opening + movement.entrou - movement.gastou - movement.mandou + movement.recebeu,
    invoice_cents: kind === "card" ? opening + movement.gastou - movement.recebeu : null,
  };
}
