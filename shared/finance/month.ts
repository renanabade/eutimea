// O mês do Financeiro: o que sai, o que já foi pago e o que falta, sem exigir saldo de conta.
//
// Recorrentes valem em todo mês a partir do primeiro, mesmo sem dia definido, até a data de fim.
// Cobranças ligadas a um cartão entram na fatura dele; em débito automático se pagam sozinhas na
// data; as demais a pessoa marca como pagas. A fatura pertence ao mês em que vence; pagar não muda o
// valor, só marca como paga. Mês passado sem registro não vira dívida: fica neutro.

import type { Account, FinanceCategory, StatementEntry, Subscription, Transaction } from "./contracts";

const pad = (n: number) => String(n).padStart(2, "0");
const DAY = 86_400_000;

/** Desloca YYYY-MM por meses, sem depender de fuso. */
export function shiftMonth(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number);
  const total = y! * 12 + (m! - 1) + n;
  return `${Math.floor(total / 12)}-${pad((total % 12) + 1)}`;
}

/** Meses de `from` até `to` (negativo quando `to` vem antes). */
export function monthsBetween(from: string, to: string): number {
  const [fy, fm] = from.split("-").map(Number);
  const [ty, tm] = to.split("-").map(Number);
  return (ty! - fy!) * 12 + (tm! - fm!);
}

function lastDay(month: string): number {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y!, m!, 0)).getUTCDate();
}

/** Dia do mês, usando o último dia quando o mês é curto (31 em fevereiro vira 28/29). */
export function dayInMonth(month: string, day: number): string {
  return `${month}-${pad(Math.min(Math.max(1, day), lastDay(month)))}`;
}

const monthOf = (iso: string) => iso.slice(0, 7);
const dayOf = (iso: string) => Number(iso.slice(8, 10));
const createdDay = (sub: Subscription) => sub.created_at.replace(" ", "T").slice(0, 10);
const plusDays = (iso: string, days: number) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!) + days * DAY).toISOString().slice(0, 10);
};
const daysBetween = (a: string, b: string) => {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  return Math.round((Date.UTC(by!, bm! - 1, bd!) - Date.UTC(ay!, am! - 1, ad!)) / DAY);
};

/** Datas conhecidas da cobrança, da mais antiga para a mais nova. */
function knownDates(sub: Subscription): string[] {
  return [sub.next_charge, ...(sub.paid_charges ?? []).map((p) => p.charge_on)].filter((d): d is string => !!d).sort();
}

/** Primeiro mês em que a recorrente existe: a data mais antiga conhecida, ou o mês de criação. */
export function firstMonth(sub: Subscription): string {
  return monthOf(knownDates(sub)[0] ?? createdDay(sub));
}

/** Dia de referência: o da data guardada, ou o de um pagamento já registrado. */
function anchorDate(sub: Subscription): string | null {
  return sub.next_charge ?? knownDates(sub).at(-1) ?? null;
}

export interface MonthCharge {
  /** Primeira data da cobrança no mês; null quando a pessoa não definiu o dia. */
  on: string | null;
  /** Todas as datas no mês (semanal tem várias). Vazio quando não há dia. */
  dates: string[];
  /** Quantas vezes cobra no mês. */
  count: number;
}

const ended = (sub: Subscription, month: string) => !!sub.ends_on && month > monthOf(sub.ends_on);

/** Se a cobrança acontece no mês e em que dias. Mensal: todo mês desde o primeiro; anual: no mesmo
 *  mês do ano; semanal: a cada 7 dias; única: só no mês da própria data. Todas param na data de
 *  fim. Pausada só aparece onde já tem pagamento. */
export function chargeInMonth(sub: Subscription, month: string): MonthCharge | null {
  const paidHere = (sub.paid_charges ?? []).find((p) => monthOf(p.charge_on) === month);
  const one = (on: string | null): MonthCharge => ({ on, dates: on ? [on] : [], count: 1 });
  if (sub.period === "one_time") {
    if (sub.next_charge && monthOf(sub.next_charge) === month) return one(sub.next_charge);
    return paidHere ? one(paidHere.charge_on) : null;
  }
  if (!sub.active) return paidHere ? one(paidHere.charge_on) : null;
  if (month < firstMonth(sub) || ended(sub, month)) return null;
  const anchor = anchorDate(sub);
  if (sub.period === "annual") {
    const ref = anchor ?? createdDay(sub);
    if (ref.slice(5, 7) !== month.slice(5)) return null;
    return one(anchor ? dayInMonth(month, dayOf(anchor)) : null);
  }
  if (sub.period === "weekly") {
    const start = knownDates(sub)[0] ?? createdDay(sub);
    const first = `${month}-01`;
    const offset = Math.max(0, Math.ceil(daysBetween(start, first) / 7));
    const dates: string[] = [];
    for (let d = plusDays(start, offset * 7); monthOf(d) === month; d = plusDays(d, 7)) {
      if (d >= start && (!sub.ends_on || d <= sub.ends_on)) dates.push(d);
    }
    // Sem dia escolhido, a semana não tem dia fixo: conta as ocorrências, sem data na tela.
    if (dates.length === 0) return null;
    return sub.next_charge || (sub.paid_charges ?? []).length
      ? { on: dates[0]!, dates, count: dates.length }
      : { on: null, dates: [], count: dates.length };
  }
  return one(anchor ? dayInMonth(month, dayOf(anchor)) : null);
}

/** Primeiro mês, a partir de `from`, em que a recorrente cobra. null se terminou ou está pausada. */
export function nextChargeMonth(sub: Subscription, from: string): string | null {
  if (!sub.active || sub.period === "one_time") return null;
  for (let i = 0; i <= 13; i++) {
    const m = shiftMonth(from, i);
    if (ended(sub, m)) return null;
    if (chargeInMonth(sub, m)) return m;
  }
  return null;
}

/** Quanto já foi registrado como pago para a cobrança no mês (confirmações e lançamentos ligados). */
export function paidInMonth(sub: Subscription, month: string, transactions: Transaction[]): number {
  const confirmed = (sub.paid_charges ?? [])
    .filter((p) => monthOf(p.charge_on) === month)
    .reduce((total, p) => total + p.amount_cents, 0);
  const linked = transactions
    .filter((t) => t.kind === "expense" && t.subscription_id === sub.id && monthOf(t.occurred_on) === month)
    .reduce((total, t) => total + t.amount_cents, 0);
  return confirmed + linked;
}

/** Dia de fechamento usado: o informado ou, sem ele, uma semana antes do vencimento. */
export function closingDay(card: Pick<Account, "closing_day" | "due_day">): { day: number | null; estimated: boolean } {
  if (card.closing_day) return { day: card.closing_day, estimated: false };
  if (!card.due_day) return { day: null, estimated: false };
  const day = card.due_day - 7;
  return { day: day < 1 ? day + 30 : day, estimated: true };
}

/** Período de compras da fatura que vence no mês. Sem vencimento nem fechamento, é o mês do
 *  calendário. Nunca inclui compras posteriores ao vencimento. */
export function statementWindow(
  card: Pick<Account, "closing_day" | "due_day">,
  month: string,
): { from: string; to: string } {
  const closing = closingDay(card).day;
  if (!closing) return { from: `${month}-01`, to: dayInMonth(month, 31) };
  const closingFor = (m: string) => {
    // Fechamento depois do vencimento no calendário significa que fechou no mês anterior.
    const closesBefore = card.due_day && closing >= card.due_day ? shiftMonth(m, -1) : m;
    return dayInMonth(closesBefore, closing);
  };
  return { from: plusDays(closingFor(shiftMonth(month, -1)), 1), to: closingFor(month) };
}

/** Mês de vencimento da fatura em que cai uma compra feita no cartão nessa data. */
export function statementMonthFor(card: Pick<Account, "closing_day" | "due_day">, date: string): string {
  for (const n of [-1, 0, 1, 2]) {
    const m = shiftMonth(monthOf(date), n);
    const w = statementWindow(card, m);
    if (date >= w.from && date <= w.to) return m;
  }
  return monthOf(date);
}

/** paid: registrado; partial: pagamento menor que o previsto ligado por lançamento; overdue: venceu
 *  no mês atual; pending: ainda vai vencer; scheduled: débito automático ainda não debitado;
 *  on_card: segue a fatura; unrecorded: mês passado sem registro, sem cobrança de atenção. */
export type ChargeStatus = "paid" | "partial" | "overdue" | "pending" | "scheduled" | "on_card" | "unrecorded";

export interface RecurringLine {
  sub: Subscription;
  on: string | null;
  /** Valor do mês: o pago quando há registro (conta variável), senão o previsto vezes as ocorrências. */
  amount_cents: number;
  expected_cents: number;
  paid_cents: number;
  count: number;
  status: ChargeStatus;
  card_id: string | null;
  autopay: boolean;
  /** Moeda diferente da do livro: aparece, mas fica fora das somas. */
  foreign: boolean;
  /** Parcela atual e total quando há data de fim (ex.: 3 de 10). */
  installment: { index: number; total: number } | null;
}

export interface StatementLine {
  kind: "charge" | "purchase";
  id: string;
  on: string | null;
  amount_cents: number;
  sub?: Subscription;
  tx?: Transaction;
}

export interface CardStatement {
  card: Account;
  month: string;
  due_on: string | null;
  window: { from: string; to: string };
  closing_estimated: boolean;
  lines: StatementLine[];
  /** Soma do que está lançado; a fatura informada pela pessoa prevalece quando existe. */
  computed_cents: number;
  informed_cents: number | null;
  amount_cents: number;
  paid_on: string | null;
  /** Mês passado sem pagamento registrado: neutro, sem cobrança de atenção. */
  unrecorded: boolean;
  /** Limite tomado: esta fatura enquanto aberta mais as compras que já caíram na próxima. */
  limit_used_cents: number | null;
  limit_share: number | null;
}

export interface UpcomingRecurring {
  sub: Subscription;
  /** Mês da próxima cobrança, ou null se terminou. */
  next_month: string | null;
  foreign: boolean;
}

export interface MonthView {
  month: string;
  /** "past" | "current" | "future", relativo a hoje. */
  tense: "past" | "current" | "future";
  recurring: RecurringLine[];
  /** Recorrentes ativas que não cobram neste mês (anuais, futuras) ou já terminaram. */
  upcoming: UpcomingRecurring[];
  /** Contas de uma vez só (boleto, imposto), fora dos recorrentes. */
  oneOff: RecurringLine[];
  statements: CardStatement[];
  /** Gastos lançados fora de cartão, já pagos por definição. */
  spending: Transaction[];
  income: Transaction[];
  income_cents: number;
  total_cents: number;
  paid_cents: number;
  due_cents: number;
  /** Mês passado: o que não foi marcado nem como pago nem ficou pendente. */
  unrecorded_cents: number;
  /** Custo mensal dos recorrentes ativos: anuais divididos por 12, semanais vezes 52/12. */
  recurring_monthly_cents: number;
  byCategory: Array<{ category: FinanceCategory | "uncategorized" | "card_unsorted"; cents: number; share: number }>;
}

export function statementEntry(card: Pick<Account, "statements">, month: string): StatementEntry | null {
  return (card.statements ?? []).find((s) => s.month === month) ?? null;
}

const tenseOf = (month: string, today: string): MonthView["tense"] =>
  month < monthOf(today) ? "past" : month > monthOf(today) ? "future" : "current";

/** Monta a fatura que vence no mês: recorrentes do cartão cobradas no período e compras lançadas nele. */
export function cardStatement(
  card: Account,
  month: string,
  subscriptions: Subscription[],
  transactions: Transaction[],
  currency: string,
  today?: string,
): CardStatement {
  const window = statementWindow(card, month);
  const lines: StatementLine[] = [];
  const onCard = subscriptions.filter((s) => s.account_id === card.id && (s.currency || currency) === currency);
  const months = [...new Set([monthOf(window.from), monthOf(window.to), month])];
  for (const sub of onCard) {
    for (const m of months) {
      const charge = chargeInMonth(sub, m);
      if (!charge) continue;
      const amount = chargeAmount(sub, m);
      if (charge.dates.length === 0) {
        // Sem dia definido, a cobrança fica na fatura do próprio mês.
        if (m === month)
          lines.push({ kind: "charge", id: `${sub.id}:${m}`, on: null, amount_cents: amount * charge.count, sub });
        continue;
      }
      for (const on of charge.dates) {
        if (on >= window.from && on <= window.to)
          lines.push({ kind: "charge", id: `${sub.id}:${on}`, on, amount_cents: amount, sub });
      }
    }
  }
  const chargedHere = new Set(onCard.map((s) => s.id));
  let later = 0;
  for (const tx of transactions) {
    if (tx.kind !== "expense" || tx.account_id !== card.id) continue;
    if (tx.subscription_id && chargedHere.has(tx.subscription_id)) continue;
    if (tx.occurred_on > window.to) {
      later += tx.amount_cents;
      continue;
    }
    if (tx.occurred_on < window.from) continue;
    lines.push({ kind: "purchase", id: tx.id, on: tx.occurred_on, amount_cents: tx.amount_cents, tx });
  }
  lines.sort((a, b) => ((a.on ?? "9999") < (b.on ?? "9999") ? -1 : (a.on ?? "9999") > (b.on ?? "9999") ? 1 : 0));
  const computed = lines.reduce((total, line) => total + line.amount_cents, 0);
  const entry = statementEntry(card, month);
  const amount = entry?.amount_cents ?? computed;
  const paid_on = entry?.paid_on ?? null;
  const used = card.limit_cents ? (paid_on ? 0 : amount) + later : null;
  return {
    card,
    month,
    window,
    lines,
    closing_estimated: closingDay(card).estimated,
    due_on: card.due_day ? dayInMonth(month, card.due_day) : null,
    computed_cents: computed,
    informed_cents: entry?.amount_cents ?? null,
    amount_cents: amount,
    paid_on,
    unrecorded: !paid_on && !!today && tenseOf(month, today) === "past",
    limit_used_cents: used,
    limit_share: card.limit_cents && used !== null ? Math.min(1, used / card.limit_cents) : null,
  };
}

/** Dia da cobrança mensal ancorado no mês. Recorrente NOVA cujo dia já passou no mês de hoje começa
 *  no próximo ciclo (#68): nunca nasce atrasada. `hoje` é a data no fuso da conta. */
export function primeiraCobrancaMensal(ancora: string, dia: number, hoje: string, nova: boolean): string {
  const data = dayInMonth(ancora, dia);
  if (!nova || data >= hoje) return data;
  const esteMes = dayInMonth(monthOf(hoje), dia);
  return esteMes >= hoje ? esteMes : dayInMonth(shiftMonth(monthOf(hoje), 1), dia);
}

/** Valor de cada parcela de um total: os centavos que sobram vão na última (100 em 3 = 33,33 + 33,33 + 33,34). */
export function installmentAmounts(total_cents: number, count: number): { each: number; last: number } {
  const n = Math.max(1, Math.trunc(count));
  const each = Math.floor(total_cents / n);
  return { each, last: total_cents - each * (n - 1) };
}

/** Valor da cobrança no mês. Numa compra parcelada com total guardado, a última parcela fecha o total. */
export function chargeAmount(sub: Subscription, month: string): number {
  const installment = sub.total_cents != null ? installmentOf(sub, month) : null;
  if (!installment || installment.index !== installment.total) return sub.amount_cents;
  return Math.max(0, sub.total_cents! - sub.amount_cents * (installment.total - 1));
}

function installmentOf(sub: Subscription, month: string): RecurringLine["installment"] {
  if (!sub.ends_on || sub.period !== "monthly") return null;
  const start = firstMonth(sub);
  return { index: monthsBetween(start, month) + 1, total: monthsBetween(start, monthOf(sub.ends_on)) + 1 };
}

function lineFor(
  sub: Subscription,
  month: string,
  today: string,
  transactions: Transaction[],
  cards: Set<string>,
  others: Set<string>,
  currency: string,
): RecurringLine | null {
  const charge = chargeInMonth(sub, month);
  if (!charge) return null;
  const tense = tenseOf(month, today);
  const card_id = sub.account_id && cards.has(sub.account_id) ? sub.account_id : null;
  // Cobrança ligada a uma conta que não é cartão é débito automático: paga sozinha na data.
  const autopay = !card_id && !!sub.account_id && others.has(sub.account_id);
  const expected = chargeAmount(sub, month) * charge.count;
  const registered = (sub.paid_charges ?? []).some((p) => monthOf(p.charge_on) === month);
  const paid = card_id ? 0 : paidInMonth(sub, month, transactions);
  const debited = autopay && (tense === "past" || (tense === "current" && (!charge.on || charge.on <= today)));
  const status: ChargeStatus = card_id
    ? "on_card"
    : registered || (paid > 0 && paid >= expected) || debited
      ? "paid"
      : paid > 0
        ? "partial"
        : autopay
          ? "scheduled"
          : tense === "past"
            ? "unrecorded"
            : // Semanal só atrasa depois da última ocorrência do mês; as outras ainda vão acontecer.
              tense === "current" && (charge.dates.at(-1) ?? charge.on ?? "9999") < today
              ? "overdue"
              : "pending";
  // Com registro, vale o que foi pago (conta de luz que veio maior ou menor).
  const amount = registered ? paid : expected;
  // No mês atual, a data mostrada de uma semanal é a próxima ocorrência.
  const on =
    tense === "current" && charge.dates.length > 1
      ? (charge.dates.find((d) => d >= today) ?? charge.dates.at(-1)!)
      : charge.on;
  return {
    sub,
    on,
    count: charge.count,
    card_id,
    autopay,
    amount_cents: amount,
    expected_cents: expected,
    paid_cents: status === "paid" ? amount : Math.min(paid, amount),
    status,
    foreign: (sub.currency || currency) !== currency,
    installment: installmentOf(sub, month),
  };
}

const byDate = (a: RecurringLine, b: RecurringLine) =>
  (a.on ?? "9999") < (b.on ?? "9999")
    ? -1
    : (a.on ?? "9999") > (b.on ?? "9999")
      ? 1
      : a.sub.name.localeCompare(b.sub.name);

/** Transações podem vir de meses vizinhos (o período da fatura atravessa o mês); os gastos soltos
 *  e as categorias usam só as datas do mês. */
export function monthView(input: {
  month: string;
  today: string;
  currency: string;
  accounts: Account[];
  subscriptions: Subscription[];
  transactions: Transaction[];
}): MonthView {
  const { month, today, currency, accounts, subscriptions, transactions } = input;
  const tense = tenseOf(month, today);
  const cardsAll = accounts.filter((a) => a.kind === "card");
  const cardIds = new Set(cardsAll.map((c) => c.id));
  const otherIds = new Set(accounts.filter((a) => a.kind !== "card").map((a) => a.id));
  const sameCurrency = (s: Subscription) => (s.currency || currency) === currency;

  // Conta única sem data e sem pagamento não pertence a mês nenhum; fica no mês atual para não sumir.
  const undated = (s: Subscription) => s.period === "one_time" && !s.next_charge && !(s.paid_charges ?? []).length;
  const lines = subscriptions
    .map((s): RecurringLine | null => {
      if (!undated(s)) return lineFor(s, month, today, transactions, cardIds, otherIds, currency);
      if (tense !== "current") return null;
      const line = lineFor({ ...s, next_charge: today }, month, today, transactions, cardIds, otherIds, currency);
      return line && { ...line, sub: s, on: null };
    })
    .filter((l): l is RecurringLine => l !== null);
  const recurring = lines.filter((l) => l.sub.period !== "one_time").sort(byDate);
  const oneOff = lines.filter((l) => l.sub.period === "one_time").sort(byDate);
  const inList = new Set(recurring.map((l) => l.sub.id));
  const upcoming = subscriptions
    .filter((s) => s.active && s.period !== "one_time" && !inList.has(s.id))
    .map((s) => ({ sub: s, next_month: nextChargeMonth(s, month), foreign: !sameCurrency(s) }))
    .filter((u) => u.next_month !== null || (u.sub.ends_on && monthOf(u.sub.ends_on) >= shiftMonth(month, -2)))
    .sort((a, b) => ((a.next_month ?? "9999") < (b.next_month ?? "9999") ? -1 : 1));

  const statements = cardsAll
    .map((card) => cardStatement(card, month, subscriptions, transactions, currency, today))
    .filter((s) => !s.card.archived || s.amount_cents > 0 || s.paid_on);

  const inMonth = transactions.filter((t) => monthOf(t.occurred_on) === month);
  const knownSubs = new Set(subscriptions.map((s) => s.id));
  // Lançamento ligado a uma cobrança já conta como pagamento dela, não como gasto à parte.
  const spending = inMonth.filter(
    (t) =>
      t.kind === "expense" && !cardIds.has(t.account_id) && !(t.subscription_id && knownSubs.has(t.subscription_id)),
  );
  const income = inMonth.filter((t) => t.kind === "income");

  const counted = lines.filter((l) => !l.card_id && !l.foreign);
  const spent = spending.reduce((total, t) => total + t.amount_cents, 0);
  const total =
    counted.reduce((sum, l) => sum + l.amount_cents, 0) +
    statements.reduce((sum, s) => sum + s.amount_cents, 0) +
    spent;
  const paid =
    counted.reduce((sum, l) => sum + l.paid_cents, 0) +
    statements.reduce((sum, s) => sum + (s.paid_on ? s.amount_cents : 0), 0) +
    spent;
  const unrecorded =
    counted.filter((l) => l.status === "unrecorded").reduce((sum, l) => sum + l.amount_cents, 0) +
    statements.filter((s) => s.unrecorded).reduce((sum, s) => sum + s.amount_cents, 0);

  const recurring_monthly_cents = subscriptions
    .filter((s) => s.active && s.period !== "one_time" && sameCurrency(s) && !ended(s, monthOf(today)))
    .reduce(
      (sum, s) =>
        sum +
        (s.period === "annual"
          ? Math.round(s.amount_cents / 12)
          : s.period === "weekly"
            ? Math.round((s.amount_cents * 52) / 12)
            : s.amount_cents),
      0,
    );

  const categories = new Map<string, number>();
  const addCategory = (key: string | null, cents: number) => {
    const k = key ?? "uncategorized";
    categories.set(k, (categories.get(k) ?? 0) + cents);
  };
  for (const line of lines) if (!line.foreign) addCategory(line.sub.category, line.amount_cents);
  for (const t of inMonth) {
    if (t.kind !== "expense" || (t.subscription_id && knownSubs.has(t.subscription_id))) continue;
    addCategory(t.category, t.amount_cents);
  }
  // Fatura informada maior que o detalhado: a diferença aparece, para o gráfico não esconder dinheiro.
  for (const s of statements) {
    if (s.informed_cents !== null && s.informed_cents > s.computed_cents)
      addCategory("card_unsorted", s.informed_cents - s.computed_cents);
  }
  const largest = Math.max(1, ...categories.values());
  const byCategory = [...categories.entries()]
    .filter(([, cents]) => cents > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([category, cents]) => ({
      category: category as MonthView["byCategory"][number]["category"],
      cents,
      share: cents / largest,
    }));

  return {
    month,
    tense,
    recurring,
    upcoming,
    oneOff,
    statements,
    spending,
    income,
    income_cents: income.reduce((sum, t) => sum + t.amount_cents, 0),
    total_cents: total,
    paid_cents: paid,
    due_cents: tense === "past" ? 0 : Math.max(0, total - paid),
    unrecorded_cents: tense === "past" ? unrecorded : 0,
    recurring_monthly_cents,
    byCategory,
  };
}

/** Registra o mês como pago (ou desfaz), preservando outros meses. `amount` é o valor deste mês
 *  quando difere do cadastro (conta variável). */
export function togglePaidCharge(
  sub: Subscription,
  month: string,
  on: string | null,
  today: string,
  paid: boolean,
  amount?: number,
): Subscription["paid_charges"] {
  const others = (sub.paid_charges ?? []).filter((p) => monthOf(p.charge_on) !== month);
  if (!paid) return others;
  const charge = chargeInMonth(sub, month);
  const value = amount ?? sub.amount_cents * (charge?.count ?? 1);
  return [...others, { charge_on: on ?? `${month}-01`, paid_on: today, amount_cents: value }].sort((a, b) =>
    a.charge_on < b.charge_on ? -1 : a.charge_on > b.charge_on ? 1 : 0,
  );
}

/** Atualiza a fatura de um mês. Entrada vazia (sem valor nem pagamento) sai da lista. */
export function withStatement(
  card: Pick<Account, "statements">,
  month: string,
  patch: Partial<Omit<StatementEntry, "month">>,
): StatementEntry[] {
  const current = statementEntry(card, month) ?? { month, amount_cents: null, paid_on: null };
  const next = { ...current, ...patch };
  const others = (card.statements ?? []).filter((s) => s.month !== month);
  const list = next.amount_cents === null && next.paid_on === null ? others : [...others, next];
  return list.sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0)).slice(-240);
}

/** Data de fim de uma compra parcelada: a última das `count` parcelas mensais a partir da compra. */
export function installmentEnd(firstCharge: string, count: number): string {
  return dayInMonth(shiftMonth(monthOf(firstCharge), count - 1), dayOf(firstCharge));
}
