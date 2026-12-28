// shared/routineInsights.ts — PADRÕES DA ROTINA (Insights determinísticos, sem IA). Núcleo puro: quem
// lê o banco é o Worker (worker/lib/statistics.ts); aqui só entram os dias do Ritmo já no fuso da
// conta, e sai o que cada cartão pode dizer.
//
// A regra, inteira:
//
//   • Três padrões: melhor período do dia (#1), dia mais difícil da semana (#2) e o efeito de
//     começar antes das 10h (#3). Para o Premium, uma linha extra compara os últimos 30 dias com os
//     30 anteriores.
//   • Tudo no fuso da conta. Dia em pausa (ou coberto pelo suporte) sai do numerador e do
//     denominador. Dia anterior à primeira marca da conta também: antes disso a pessoa não usava o
//     Ritmo, e contar esses dias como falha inventaria um padrão.
//   • Hoje entra no #1 só com as práticas já feitas (a que ainda vai ser feita não pesa contra) e
//     fica fora do #2, do #3 e do comparativo, porque o dia ainda não acabou.
//   • Uma prática só é prevista num dia em que já existia e em que estava programada: é a mesma
//     régua das Estatísticas (`rhythmLedger`), que lê a história da agenda.
//   • Sem Premium, só o #1 sai calculado, na janela de 7 dias. Os outros vão apenas como metadados
//     ({ id, locked, ready, minDays, observedDays }): nenhum valor real sai do servidor.
//   • Nunca divide por zero: sem amostra, o valor é null e a tela diz que ainda está juntando dias.

import {
  addDays,
  occurrenceDate,
  rhythmLedger,
  type CompletionState,
  type RhythmEvent,
  type RhythmSourceEvent,
} from "./statistics";
import { parseKey } from "./keys";
import { instantToZonedWall } from "./zonedTime";

export type InsightPeriod = "morning" | "afternoon" | "evening";
export const INSIGHT_PERIODS: readonly InsightPeriod[] = ["morning", "afternoon", "evening"];
export type InsightId = "best_period" | "hardest_weekday" | "early_start_impact" | "month_delta";

/** Dias com marca no Ritmo que cada padrão pede antes de aparecer. */
export const INSIGHT_MIN_DAYS: Readonly<Record<InsightId, number>> = {
  best_period: 3,
  hardest_weekday: 14,
  early_start_impact: 14,
  month_delta: 28,
};
export const FREE_INSIGHT_WINDOW = 7;
export const PREMIUM_INSIGHT_WINDOW = 30;
/** Hora local (exclusiva) até a qual o primeiro hábito do dia conta como "cedo". */
export const EARLY_HOUR = 10;
/** Teto do multiplicador do #3: amostra pequena não vira "7× mais". */
export const EARLY_MULT_CAP = 3;

export type BestPeriodValue =
  | { kind: "compare"; period: InsightPeriod; pct: number; done: number }
  | { kind: "single"; period: InsightPeriod; pct: number }
  | {
      kind: "habit";
      item_id: string;
      title: string | null;
      period: InsightPeriod | null;
      homonym: boolean;
      pct: number;
    };
export type HardestWeekdayValue = { kind: "steady"; pct: number } | { kind: "hardest"; weekday: number; pct: number };
export type EarlyStartValue =
  | { kind: "ratio"; mult: string; early_pct: number; late_pct: number }
  | { kind: "percent"; early_pct: number; late_pct: number }
  | { kind: "late"; early_pct: number; late_pct: number };
export type MonthDeltaValue = { curr_pct: number; delta_pp: number };

interface InsightMeta<I extends InsightId> {
  id: I;
  ready: boolean;
  minDays: number;
  observedDays: number;
}
export type LockedInsight = InsightMeta<InsightId> & { locked: true };
type Open<I extends InsightId, V> = InsightMeta<I> & { locked: false; window: number; value: V | null };
export type OpenInsight =
  | Open<"best_period", BestPeriodValue>
  | Open<"hardest_weekday", HardestWeekdayValue>
  | Open<"early_start_impact", EarlyStartValue>
  | Open<"month_delta", MonthDeltaValue>;
export type RoutineInsight = LockedInsight | OpenInsight;

export interface RoutineInsightsResponse {
  premium: boolean;
  window: number;
  /** Dias distintos com alguma prática do Ritmo feita, desde sempre. */
  observedDays: number;
  insights: RoutineInsight[];
}

export interface InsightDay {
  date: string;
  /** Práticas previstas no dia e se foram feitas. */
  items: { id: string; done: boolean }[];
  /** Hora local (0–23) da primeira prática do Ritmo feita no próprio dia; null sem horário. */
  firstHour: number | null;
}

export interface InsightInput {
  today: string;
  days: readonly InsightDay[];
  /** Dias em pausa planejada (ou cobertos pelo suporte). */
  paused: ReadonlySet<string>;
  periods: ReadonlyMap<string, InsightPeriod | null>;
  titles?: ReadonlyMap<string, string>;
  observedDays: number;
  firstMarkDay: string | null;
  premium: boolean;
}

const pct = (done: number, scheduled: number) => Math.round((done / scheduled) * 100);

function counted(input: InsightInput, from: string, to: string): InsightDay[] {
  return input.days.filter(
    (day) =>
      day.date >= from &&
      day.date <= to &&
      day.date <= input.today &&
      !input.paused.has(day.date) &&
      (!input.firstMarkDay || day.date >= input.firstMarkDay),
  );
}

/** #1. Melhor período do dia; sem período, a prática mais firme; sem amostra, null. */
export function bestPeriod(input: InsightInput, window: number): BestPeriodValue | null {
  const days = counted(input, addDays(input.today, -(window - 1)), input.today)
    // Hoje: só o que já foi feito entra (uma prática ainda por fazer não pesa contra).
    .map((day) => (day.date === input.today ? { ...day, items: day.items.filter((item) => item.done) } : day));
  if (days.filter((day) => day.items.some((item) => item.done)).length < 3) return null;
  const scheduled = new Map<InsightPeriod, number>(),
    done = new Map<InsightPeriod, number>();
  const habits = new Map<string, { scheduled: number; done: number }>();
  for (const day of days)
    for (const item of day.items) {
      const period = input.periods.get(item.id) ?? null;
      const habit = habits.get(item.id) ?? { scheduled: 0, done: 0 };
      habit.scheduled++;
      if (item.done) habit.done++;
      habits.set(item.id, habit);
      if (!period) continue;
      scheduled.set(period, (scheduled.get(period) ?? 0) + 1);
      if (item.done) done.set(period, (done.get(period) ?? 0) + 1);
    }
  const used = INSIGHT_PERIODS.filter((period) => (scheduled.get(period) ?? 0) > 0);
  const periodTotal = used.reduce((sum, period) => sum + scheduled.get(period)!, 0);
  if (used.length === 0) {
    // Nenhuma prática com período: a mais consistente, com pelo menos 3 ocorrências previstas.
    const minimum = 3;
    let best: { id: string; rate: number; done: number } | null = null;
    for (const [id, habit] of habits) {
      if (habit.scheduled < minimum) continue;
      const rate = pct(habit.done, habit.scheduled);
      if (
        !best ||
        rate > best.rate ||
        (rate === best.rate && (habit.done > best.done || (habit.done === best.done && id < best.id)))
      )
        best = { id, rate, done: habit.done };
    }
    if (!best) return null;
    const title = input.titles?.get(best.id) ?? null;
    const norm = (value: string) => value.trim().toLocaleLowerCase();
    const homonym =
      !!title &&
      [...(input.titles ?? new Map<string, string>())].some(
        ([id, other]) => id !== best!.id && norm(other) === norm(title),
      );
    return {
      kind: "habit",
      item_id: best.id,
      title,
      period: input.periods.get(best.id) ?? null,
      homonym,
      pct: best.rate,
    };
  }
  if (periodTotal < 5) return null;
  if (used.length === 1) {
    const period = used[0]!;
    return { kind: "single", period, pct: pct(done.get(period) ?? 0, scheduled.get(period)!) };
  }
  const minimum = window <= FREE_INSIGHT_WINDOW ? 2 : 3;
  const valid = used.filter((period) => scheduled.get(period)! >= minimum);
  if (valid.length < 2) return null;
  // Maior taxa; empate no inteiro → mais feitas; depois manhã > tarde > noite (ordem de INSIGHT_PERIODS).
  let winner = valid[0]!;
  for (const period of valid.slice(1)) {
    const a = pct(done.get(period) ?? 0, scheduled.get(period)!),
      b = pct(done.get(winner) ?? 0, scheduled.get(winner)!);
    if (a > b || (a === b && (done.get(period) ?? 0) > (done.get(winner) ?? 0))) winner = period;
  }
  return {
    kind: "compare",
    period: winner,
    pct: pct(done.get(winner) ?? 0, scheduled.get(winner)!),
    done: done.get(winner) ?? 0,
  };
}

/** Dias fechados da janela (hoje fica de fora) com alguma prática prevista. */
function closedDays(input: InsightInput, window: number): InsightDay[] {
  return counted(input, addDays(input.today, -(window - 1)), addDays(input.today, -1)).filter(
    (day) => day.items.length > 0,
  );
}

/** #2. Dia da semana com a menor taxa (0 = domingo); acima de 90% em todos, semana equilibrada. */
export function hardestWeekday(input: InsightInput, window: number): HardestWeekdayValue | null {
  const byDow = Array.from({ length: 7 }, () => ({ days: 0, scheduled: 0, done: 0 }));
  for (const day of closedDays(input, window)) {
    const entry = byDow[new Date(`${day.date}T12:00:00Z`).getUTCDay()]!;
    entry.days++;
    entry.scheduled += day.items.length;
    entry.done += day.items.filter((item) => item.done).length;
  }
  const candidates = byDow.map((entry, weekday) => ({ ...entry, weekday })).filter((entry) => entry.days >= 2);
  if (candidates.length < 3) return null;
  let worst = candidates[0]!;
  for (const entry of candidates.slice(1)) {
    const a = pct(entry.done, entry.scheduled),
      b = pct(worst.done, worst.scheduled);
    if (a < b || (a === b && entry.scheduled - entry.done > worst.scheduled - worst.done)) worst = entry;
  }
  if (worst.done / worst.scheduled >= 0.9) return { kind: "steady", pct: pct(worst.done, worst.scheduled) };
  return { kind: "hardest", weekday: worst.weekday, pct: pct(worst.done, worst.scheduled) };
}

/** #3. Dias Perfeitos quando o primeiro hábito sai antes das 10h, contra depois. */
export function earlyStartImpact(input: InsightInput, window: number): EarlyStartValue | null {
  let early = 0,
    earlyPerfect = 0,
    late = 0,
    latePerfect = 0;
  for (const day of closedDays(input, window)) {
    if (day.firstHour === null) continue;
    const perfect = day.items.every((item) => item.done);
    if (day.firstHour < EARLY_HOUR) {
      early++;
      if (perfect) earlyPerfect++;
    } else {
      late++;
      if (perfect) latePerfect++;
    }
  }
  if (early < 3 || late < 3) return null;
  const earlyPct = pct(earlyPerfect, early),
    latePct = pct(latePerfect, late);
  // P_early ≥ P_late + 0,10, em inteiros (sem erro de ponto flutuante): 10·(Pe·Nl − Pl·Ne) ≥ Ne·Nl.
  const clearlyBetter = 10 * (earlyPerfect * late - latePerfect * early) >= early * late;
  if (!clearlyBetter) return { kind: "late", early_pct: earlyPct, late_pct: latePct };
  if (latePerfect > 0) {
    const ratio = earlyPerfect / early / (latePerfect / late);
    if (ratio >= 1.5)
      return {
        kind: "ratio",
        mult: ratio >= EARLY_MULT_CAP ? `${EARLY_MULT_CAP}+` : ratio.toFixed(1),
        early_pct: earlyPct,
        late_pct: latePct,
      };
  }
  return { kind: "percent", early_pct: earlyPct, late_pct: latePct };
}

/** Comparativo do Premium: os 30 dias fechados mais recentes contra os 30 anteriores. */
export function monthDelta(input: InsightInput): MonthDeltaValue | null {
  const rate = (from: string, to: string) => {
    const days = counted(input, from, to).filter((day) => day.items.length > 0);
    const scheduled = days.reduce((sum, day) => sum + day.items.length, 0);
    const done = days.reduce((sum, day) => sum + day.items.filter((item) => item.done).length, 0);
    return { days: days.length, rate: scheduled ? done / scheduled : null };
  };
  const current = rate(addDays(input.today, -30), addDays(input.today, -1));
  const previous = rate(addDays(input.today, -60), addDays(input.today, -31));
  if (current.rate === null || previous.rate === null || previous.days < 7) return null;
  return { curr_pct: Math.round(current.rate * 100), delta_pp: Math.round((current.rate - previous.rate) * 100) };
}

/** O painel inteiro. Sem Premium, só o #1 (7 dias) sai com valor; o resto vai só como metadado. */
export function routineInsights(input: InsightInput): RoutineInsightsResponse {
  const window = input.premium ? PREMIUM_INSIGHT_WINDOW : FREE_INSIGHT_WINDOW;
  const meta = <I extends InsightId>(id: I): InsightMeta<I> => ({
    id,
    ready: input.observedDays >= INSIGHT_MIN_DAYS[id],
    minDays: INSIGHT_MIN_DAYS[id],
    observedDays: input.observedDays,
  });
  const locked = (id: InsightId): LockedInsight => ({ ...meta(id), locked: true });
  const first = meta("best_period");
  const insights: RoutineInsight[] = [
    { ...first, locked: false, window, value: first.ready ? bestPeriod(input, window) : null },
  ];
  if (!input.premium) {
    insights.push(locked("hardest_weekday"), locked("early_start_impact"), locked("month_delta"));
  } else {
    const weekday = meta("hardest_weekday"),
      early = meta("early_start_impact"),
      month = meta("month_delta");
    insights.push(
      { ...weekday, locked: false, window, value: weekday.ready ? hardestWeekday(input, window) : null },
      { ...early, locked: false, window, value: early.ready ? earlyStartImpact(input, window) : null },
      { ...month, locked: false, window, value: month.ready ? monthDelta(input) : null },
    );
  }
  return { premium: input.premium, window, observedDays: input.observedDays, insights };
}

const MOMENT_PERIOD: Record<string, InsightPeriod> = { manha: "morning", tarde: "afternoon", noite: "evening" };

/** Período do dia gravado na prática (`payload_json.moment`); null sem período ou payload inválido. */
export function periodFromPayload(payload: string | null | undefined): InsightPeriod | null {
  if (!payload) return null;
  try {
    const moment = (JSON.parse(payload) as { moment?: unknown }).moment;
    return typeof moment === "string" ? (MOMENT_PERIOD[moment] ?? null) : null;
  } catch {
    return null;
  }
}

function normalizeInstant(value: string): Date {
  return new Date(/[zZ]|[+-]\d{2}:\d{2}$/.test(value) ? value : `${value.replace(" ", "T")}Z`);
}

/** Linhas do banco → dias do Ritmo no fuso da conta. Só o Ritmo conta nos padrões. */
export function insightInputFromRows(input: {
  today: string;
  timeZone: string;
  coverageStartedAt: string;
  itemEvents: RhythmEvent[];
  sourceEvents: RhythmSourceEvent[];
  completions: CompletionState[];
  pausedDays: Iterable<string>;
  periods: ReadonlyMap<string, InsightPeriod | null>;
  titles?: ReadonlyMap<string, string>;
  premium: boolean;
}): InsightInput {
  const rhythm = input.completions.filter((row) => row.active === 1 && row.source_type === "rhythm");
  const firstHour = new Map<string, number>();
  const marked = new Set<string>();
  for (const row of rhythm) {
    let occurrence: string | null = null;
    try {
      occurrence = occurrenceDate(parseKey(row.source_key).occurrenceKey);
    } catch {
      continue;
    }
    if (!occurrence || occurrence > input.today) continue;
    marked.add(occurrence);
    const wall = instantToZonedWall(normalizeInstant(row.completed_at), input.timeZone);
    // O horário só vale quando a marca foi feita no próprio dia (marcar ontem hoje não diz nada sobre ontem).
    if (wall.date !== occurrence) continue;
    const hour = Number(wall.time.slice(0, 2));
    if (Number.isInteger(hour) && hour < (firstHour.get(occurrence) ?? 24)) firstHour.set(occurrence, hour);
  }
  const firstMarkDay = [...marked].sort()[0] ?? null;
  const ledger = rhythmLedger({
    from: addDays(input.today, -60),
    today: input.today,
    timeZone: input.timeZone,
    coverageStartedAt: input.coverageStartedAt,
    itemEvents: input.itemEvents,
    sourceEvents: input.sourceEvents,
    completions: rhythm,
  });
  return {
    today: input.today,
    days: ledger.map((day) => ({
      date: day.date,
      items: day.scheduled.map((entry) => ({ id: entry.item_id, done: entry.done })),
      firstHour: firstHour.get(day.date) ?? null,
    })),
    paused: new Set(input.pausedDays),
    periods: input.periods,
    titles: input.titles,
    observedDays: marked.size,
    firstMarkDay,
    premium: input.premium,
  };
}
