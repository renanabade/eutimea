// Pure calculations over the month's transactions and the balances received from the server.

import type { Account, FinanceCategory, FinanceRepeat, Subscription, Transaction } from "./contracts";

export interface FatiaCategoria {
  category: FinanceCategory | "uncategorized";
  cents: number;
  /** Ratio to the largest category (0..1), not to the total. */
  share: number;
}

export interface ResumoMes {
  /** Available balance of accounts; excludes cards and archived accounts. */
  disponivel: number;
  entrou: number;
  gastou: number;
  /** Expected amount of the charges due in the selected month. */
  cobrado: number;
  /** Payments linked to those charges in the selected month. */
  pago: number;
  /** Outstanding balance of the month's charges, never negative. */
  restante: number;
  /** Charges expected from today up to 30 days, without changing the balance. */
  proximas: number;
  /** Upcoming charges grouped by stored currency, without conversion. */
  proximasPorMoeda: Record<string, number>;
  porCategoria: FatiaCategoria[];
}

const DIA = 86_400_000;

/**
 * Transactions already cut to the month; balances consider the accounts' whole history.
 * Transfers, including statement payment, are not counted as income or expense.
 */
export function resumirMes(
  transacoes: Transaction[],
  contas: Account[],
  assinaturas: Subscription[],
  hojeIso: string,
  moedaBase = "BRL",
  mesSelecionado = hojeIso.slice(0, 7),
): ResumoMes {
  const disponivel = contas
    .filter((a) => a.kind !== "card" && !a.archived)
    .reduce((soma, a) => soma + (a.balance_cents ?? 0), 0);

  let entrou = 0;
  let gastou = 0;
  const porCat = new Map<string, number>();
  for (const t of transacoes) {
    if (t.kind === "income") entrou += t.amount_cents;
    else if (t.kind === "expense") {
      gastou += t.amount_cents;
      const chave = t.category ?? "uncategorized";
      porCat.set(chave, (porCat.get(chave) ?? 0) + t.amount_cents);
    }
  }

  const limite = isoMais(hojeIso, 30);
  const noPrazo = (iso: string | null) => !!iso && iso >= hojeIso && iso <= limite;
  const proximasPorMoeda: Record<string, number> = {};
  const addUpcoming = (currency: string, cents: number) => {
    proximasPorMoeda[currency] = (proximasPorMoeda[currency] ?? 0) + cents;
  };
  assinaturas
    .filter((s) => s.active && noPrazo(s.next_charge))
    .forEach((s) => addUpcoming(s.currency || moedaBase, s.amount_cents));
  transacoes
    .filter((t) => t.kind === "expense" && t.repeat_period && noPrazo(t.repeat_next))
    .forEach((t) => addUpcoming(moedaBase, t.amount_cents));
  const proximas = proximasPorMoeda[moedaBase] ?? 0;

  const cobrancasDoMes = assinaturas.filter(
    (s) =>
      s.active &&
      (s.currency || moedaBase) === moedaBase &&
      (s.next_charge?.startsWith(`${mesSelecionado}-`) ||
        (s.paid_charges ?? []).some((payment) => payment.charge_on.startsWith(`${mesSelecionado}-`))),
  );
  const pagoPorCobranca = new Map<string, number>();
  for (const t of transacoes) {
    if (t.kind !== "expense" || !t.subscription_id || !t.occurred_on.startsWith(`${mesSelecionado}-`)) continue;
    pagoPorCobranca.set(t.subscription_id, (pagoPorCobranca.get(t.subscription_id) ?? 0) + t.amount_cents);
  }
  for (const cobranca of cobrancasDoMes) {
    const confirmado = (cobranca.paid_charges ?? [])
      .filter((payment) => payment.charge_on.startsWith(`${mesSelecionado}-`))
      .reduce((total, payment) => total + payment.amount_cents, 0);
    pagoPorCobranca.set(cobranca.id, (pagoPorCobranca.get(cobranca.id) ?? 0) + confirmado);
  }
  const cobrado = cobrancasDoMes.reduce((total, cobranca) => total + cobranca.amount_cents, 0);
  const pago = cobrancasDoMes.reduce(
    (total, cobranca) => total + Math.min(cobranca.amount_cents, pagoPorCobranca.get(cobranca.id) ?? 0),
    0,
  );
  const restante = cobrancasDoMes.reduce(
    (total, cobranca) => total + Math.max(0, cobranca.amount_cents - (pagoPorCobranca.get(cobranca.id) ?? 0)),
    0,
  );

  const maior = Math.max(1, ...porCat.values());
  const porCategoria: FatiaCategoria[] = [...porCat.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([category, cents]) => ({ category: category as FatiaCategoria["category"], cents, share: cents / maior }));

  return { disponivel, entrou, gastou, cobrado, pago, restante, proximas, proximasPorMoeda, porCategoria };
}

/** Adds days in UTC, without shift from the local time zone. */
export function isoMais(iso: string, dias: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const t = Date.UTC(y!, (m ?? 1) - 1, d ?? 1) + dias * DIA;
  return new Date(t).toISOString().slice(0, 10);
}

/** Shifts YYYY-MM by months, without depending on time zone. */
export function mesMais(mes: string, n: number): string {
  const [y, m] = mes.split("-").map(Number);
  const total = y! * 12 + (m! - 1) + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
}

/** Next weekly, monthly or yearly date; short months use the last available day. */
export function proximaOcorrencia(iso: string, periodo: FinanceRepeat): string {
  if (periodo === "weekly") return isoMais(iso, 7);
  const [y, m, d] = iso.split("-").map(Number);
  const mesAlvo =
    periodo === "annual"
      ? mesMais(`${y}-${String(m).padStart(2, "0")}`, 12)
      : mesMais(`${y}-${String(m).padStart(2, "0")}`, 1);
  const [ay, am] = mesAlvo.split("-").map(Number);
  const ultimo = new Date(Date.UTC(ay!, am!, 0)).getUTCDate();
  return `${ay}-${String(am).padStart(2, "0")}-${String(Math.min(d!, ultimo)).padStart(2, "0")}`;
}
