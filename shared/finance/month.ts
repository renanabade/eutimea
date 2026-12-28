// The Finance month: what goes out, what is already paid and what is left, without requiring an account balance.
//
// Recurring charges count in every month from the first, even without a set day, until the end date.
// Charges linked to a card go into its statement; on automatic debit they pay themselves on the
// date; the others the person marks as paid. The statement belongs to the month it is due; paying does not
// change the amount, only marks it paid. A past month with no record does not become debt: it stays neutral.

import type { Account, FinanceCategory, StatementEntry, Subscription, Transaction } from "./contracts";

const pad = (n: number) => String(n).padStart(2, "0");
const DAY = 86_400_000;

/** Shifts YYYY-MM by months, without depending on time zone. */
export function shiftMonth(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number);
  const total = y! * 12 + (m! - 1) + n;
  return `${Math.floor(total / 12)}-${pad((total % 12) + 1)}`;
}

/** Months from `from` to `to` (negative when `to` comes before). */
export function monthsBetween(from: string, to: string): number {
  const [fy, fm] = from.split("-").map(Number);
  const [ty, tm] = to.split("-").map(Number);
  return (ty! - fy!) * 12 + (tm! - fm!);
}

function lastDay(month: string): number {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y!, m!, 0)).getUTCDate();
}

/** Day of the month, using the last day when the month is short (31 in February becomes 28/29). */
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

/** Known dates of the charge, oldest to newest. */
function knownDates(sub: Subscription): string[] {
  return [sub.next_charge, ...(sub.paid_charges ?? []).map((p) => p.charge_on)].filter((d): d is string => !!d).sort();
}

/** First month the recurring charge exists: the oldest known date, or the creation month. */
export function firstMonth(sub: Subscription): string {
  return monthOf(knownDates(sub)[0] ?? createdDay(sub));
}

/** Reference day: that of the stored date, or of an already recorded payment. */
function anchorDate(sub: Subscription): string | null {
  return sub.next_charge ?? knownDates(sub).at(-1) ?? null;
}

export interface MonthCharge {
  /** First date of the charge in the month; null when the person did not set the day. */
  on: string | null;
  /** All dates in the month (weekly has several). Empty when there is no day. */
  dates: string[];
  /** How many times it charges in the month. */
  count: number;
}

const ended = (sub: Subscription, month: string) => !!sub.ends_on && month > monthOf(sub.ends_on);

/**
 * Whether the charge happens in the month and on which days. Monthly: every month since the first; yearly: in the
 *  same month of the year; weekly: every 7 days; one-off: only in the month of its own date. All stop at the
 *  end date. Paused only appears where there is already a payment.
 */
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
    // With no chosen day, the week has no fixed day: it counts the occurrences, with no date on screen.
    if (dates.length === 0) return null;
    return sub.next_charge || (sub.paid_charges ?? []).length
      ? { on: dates[0]!, dates, count: dates.length }
      : { on: null, dates: [], count: dates.length };
  }
  return one(anchor ? dayInMonth(month, dayOf(anchor)) : null);
}

/** First month, from `from`, in which the recurring charge bills. null if ended or paused. */
export function nextChargeMonth(sub: Subscription, from: string): string | null {
  if (!sub.active || sub.period === "one_time") return null;
  for (let i = 0; i <= 13; i++) {
    const m = shiftMonth(from, i);
    if (ended(sub, m)) return null;
    if (chargeInMonth(sub, m)) return m;
  }
  return null;
}

/** How much has already been recorded as paid for the charge in the month (confirmations and linked entries). */
export function paidInMonth(sub: Subscription, month: string, transactions: Transaction[]): number {
  const confirmed = (sub.paid_charges ?? [])
    .filter((p) => monthOf(p.charge_on) === month)
    .reduce((total, p) => total + p.amount_cents, 0);
  const linked = transactions
    .filter((t) => t.kind === "expense" && t.subscription_id === sub.id && monthOf(t.occurred_on) === month)
    .reduce((total, t) => total + t.amount_cents, 0);
  return confirmed + linked;
}

/** Closing day used: the one entered or, without it, one week before the due date. */
export function closingDay(card: Pick<Account, "closing_day" | "due_day">): { day: number | null; estimated: boolean } {
  if (card.closing_day) return { day: card.closing_day, estimated: false };
  if (!card.due_day) return { day: null, estimated: false };
  const day = card.due_day - 7;
  return { day: day < 1 ? day + 30 : day, estimated: true };
}

/**
 * Purchase period of the statement due in the month. Without due or closing day, it is the calendar
 *  month. It never includes purchases after the due date.
 */
export function statementWindow(
  card: Pick<Account, "closing_day" | "due_day">,
  month: string,
): { from: string; to: string } {
  const closing = closingDay(card).day;
  if (!closing) return { from: `${month}-01`, to: dayInMonth(month, 31) };
  const closingFor = (m: string) => {
    // A closing day after the due day in the calendar means it closed in the previous month.
    const closesBefore = card.due_day && closing >= card.due_day ? shiftMonth(m, -1) : m;
    return dayInMonth(closesBefore, closing);
  };
  return { from: plusDays(closingFor(shiftMonth(month, -1)), 1), to: closingFor(month) };
}

/** Due month of the statement that a card purchase made on this date falls into. */
export function statementMonthFor(card: Pick<Account, "closing_day" | "due_day">, date: string): string {
  for (const n of [-1, 0, 1, 2]) {
    const m = shiftMonth(monthOf(date), n);
    const w = statementWindow(card, m);
    if (date >= w.from && date <= w.to) return m;
  }
  return monthOf(date);
}

/**
 * paid: recorded; partial: a payment smaller than expected linked by entry; overdue: fell due
 *  in the current month; pending: still to fall due; scheduled: automatic debit not yet debited;
 *  on_card: follows the statement; unrecorded: past month without record, no attention prompt.
 */
export type ChargeStatus = "paid" | "partial" | "overdue" | "pending" | "scheduled" | "on_card" | "unrecorded";

export interface RecurringLine {
  sub: Subscription;
  on: string | null;
  /**
   * Month amount: what was paid when there is a record (variable bill), otherwise the expected times the
   * occurrences.
   */
  amount_cents: number;
  expected_cents: number;
  paid_cents: number;
  count: number;
  status: ChargeStatus;
  card_id: string | null;
  autopay: boolean;
  /** Currency different from the book's: it appears but stays out of the sums. */
  foreign: boolean;
  /** Current and total installment when there is an end date (e.g. 3 of 10). */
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
  /** Sum of what is entered; the statement amount entered by the person prevails when it exists. */
  computed_cents: number;
  informed_cents: number | null;
  amount_cents: number;
  paid_on: string | null;
  /** Past month with no recorded payment: neutral, no attention prompt. */
  unrecorded: boolean;
  /** Limit used: this statement while open plus the purchases already in the next one. */
  limit_used_cents: number | null;
  limit_share: number | null;
}

export interface UpcomingRecurring {
  sub: Subscription;
  /** Month of the next charge, or null if ended. */
  next_month: string | null;
  foreign: boolean;
}

export interface MonthView {
  month: string;
  /** "past" | "current" | "future", relative to today. */
  tense: "past" | "current" | "future";
  recurring: RecurringLine[];
  /** Active recurring charges that do not bill this month (yearly, future) or have already ended. */
  upcoming: UpcomingRecurring[];
  /** One-time bills (boleto, tax), outside the recurring ones. */
  oneOff: RecurringLine[];
  statements: CardStatement[];
  /** Expenses entered off-card, paid by definition. */
  spending: Transaction[];
  income: Transaction[];
  income_cents: number;
  total_cents: number;
  paid_cents: number;
  due_cents: number;
  /** Past month: what was not marked either as paid or stayed pending. */
  unrecorded_cents: number;
  /** Monthly cost of active recurring charges: yearly ones divided by 12, weekly ones times 52/12. */
  recurring_monthly_cents: number;
  byCategory: Array<{ category: FinanceCategory | "uncategorized" | "card_unsorted"; cents: number; share: number }>;
}

export function statementEntry(card: Pick<Account, "statements">, month: string): StatementEntry | null {
  return (card.statements ?? []).find((s) => s.month === month) ?? null;
}

const tenseOf = (month: string, today: string): MonthView["tense"] =>
  month < monthOf(today) ? "past" : month > monthOf(today) ? "future" : "current";

/**
 * Builds the statement due in the month: card recurring charges billed in the period and purchases entered in it.
 */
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
        // Without a set day, the charge stays in that month's own statement.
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

/**
 * Monthly charge day anchored in the month. A NEW recurring charge whose day has already passed in the current
 * month starts
 *  in the next cycle (#68): it is never born overdue. `hoje` is the date in the account's time zone.
 */
export function primeiraCobrancaMensal(ancora: string, dia: number, hoje: string, nova: boolean): string {
  const data = dayInMonth(ancora, dia);
  if (!nova || data >= hoje) return data;
  const esteMes = dayInMonth(monthOf(hoje), dia);
  return esteMes >= hoje ? esteMes : dayInMonth(shiftMonth(monthOf(hoje), 1), dia);
}

/** Amount of each installment of a total: leftover cents go on the last (100 in 3 = 33,33 + 33,33 + 33,34). */
export function installmentAmounts(total_cents: number, count: number): { each: number; last: number } {
  const n = Math.max(1, Math.trunc(count));
  const each = Math.floor(total_cents / n);
  return { each, last: total_cents - each * (n - 1) };
}

/**
 * Charge amount in the month. For an installment purchase with stored total, the last installment closes the total.
 */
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
  // A charge linked to an account that is not a card is automatic debit: it pays itself on the date.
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
            : // Weekly is overdue only after the month's last occurrence; the others are still to happen.
              tense === "current" && (charge.dates.at(-1) ?? charge.on ?? "9999") < today
              ? "overdue"
              : "pending";
  // With a record, what was paid counts (an electricity bill that came higher or lower).
  const amount = registered ? paid : expected;
  // In the current month, the date shown for a weekly one is the next occurrence.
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

/**
 * Transactions may come from neighboring months (the statement period crosses the month); loose expenses
 *  and categories use only the month's dates.
 */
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

  // A one-time bill with no date and no payment belongs to no month; it stays in the current month so it does not
  // vanish.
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
  // An entry linked to a charge already counts as its payment, not as a separate expense.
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
  // Entered statement larger than the itemized one: the difference appears, so the chart does not hide money.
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

/**
 * Records the month as paid (or undoes it), preserving other months. `amount` is this month's amount
 *  when it differs from the registered one (variable bill).
 */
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

/** Updates a month's statement. An empty entry (no amount and no payment) leaves the list. */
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

/** End date of an installment purchase: the last of the `count` monthly installments from the purchase. */
export function installmentEnd(firstCharge: string, count: number): string {
  return dayInMonth(shiftMonth(monthOf(firstCharge), count - 1), dayOf(firstCharge));
}
