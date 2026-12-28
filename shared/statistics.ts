import { hitsDow } from "./engines";
import { parseKey } from "./keys";
import { instantToZonedWall } from "./zonedTime";
import { isWorkoutSetKey } from "./workout";

export type StatisticsPeriod = "week" | "month" | "year";
export const STATISTICS_PERIODS: readonly StatisticsPeriod[] = ["week", "month", "year"];
/** Dias anteriores a hoje que a consulta alcança; o histórico de sequências usa a mesma janela. */
export const STATISTICS_HISTORY_DAYS = 731;

/** Cobertura diz respeito só ao PREVISTO do Ritmo: conclusões contam sempre, desde o início da conta.
 *  `schedule_changed` = a programação mudou nesse dia; o previsto usa o estado do fim do dia. */
export type StatisticsCoverage = "covered" | "before_tracking" | "schedule_changed";
export type DayPart = "morning" | "afternoon" | "evening" | "night";

export interface StatisticsDay {
  date: string;
  coverage: StatisticsCoverage;
  planned: number | null;
  performed: number;
  completions: number;
  tasks: number;
}
export interface StatisticsHabit {
  item_id: string;
  source_id: string;
  title: string | null;
  /** Current state; historical planned/done counts still use the schedule ledger. */
  status?: "active" | "paused" | "removed";
  /** Previstas e realizadas nos dias com programação registrada. */
  planned: number;
  performed: number;
  /** Todas as marcas do período, inclusive em dias sem programação registrada. */
  done: number;
  /** Ocorrências previstas seguidas e realizadas, contando para trás a partir de hoje. */
  streak: number;
  best_streak: number;
}
export interface StatisticsSummary {
  day_count: number;
  planned: number | null;
  performed: number;
  /** Feitas só nos dias com previsto registrado: é o numerador da taxa. `performed` soma também os
   *  dias antes do registro, e dividir isso pelo previsto dava taxas acima de 100%. */
  performed_planned: number;
  completions: number;
  tasks: number;
  active_days: number;
}
export interface StatisticsStreak {
  current: number;
  best: number;
}
export interface StatisticsResponse extends StatisticsSummary {
  period: StatisticsPeriod;
  start: string;
  end: string;
  today: string;
  coverage_started_at: string;
  /** Dia local em que o previsto do Ritmo passou a ser registrado. */
  coverage_day: string;
  covered_days: number;
  total_days: number;
  /** O mesmo trecho do período anterior (mesmo número de dias já vividos). */
  previous: StatisticsSummary;
  streaks: { active: StatisticsStreak; rhythm: StatisticsStreak };
  /** Segunda a domingo (dow 1..6, 0). */
  weekdays: { dow: number; planned: number; performed: number; completions: number }[];
  parts: { part: DayPart; completions: number }[];
  days: StatisticsDay[];
  habits: StatisticsHabit[];
  tools: { type: string; completions: number }[];
  sources: { source_id: string; type: string; title: string | null; completions: number }[];
  areas: { category_id: string; name: string; completions: number }[];
  /** Tudo o que já foi contado na conta, independentemente do período. */
  history: StatisticsHistory;
  /** Prévia sem Premium: os últimos dias (`shared/premium/limits.ts`), sem comparação nem outro período. */
  preview?: true;
}
export interface StatisticsHistory {
  since: string | null;
  completions: number;
  active_days: number;
  rhythm_done: number;
}

export interface RhythmEvent {
  source_id: string;
  item_id: string;
  dow_json: string | null;
  active: number;
  recorded_at: string;
  id: number;
}
export interface RhythmSourceEvent {
  source_id: string;
  active: number;
  recorded_at: string;
  id: number;
}
export interface CompletionState {
  source_key: string;
  source_id: string;
  source_type: string;
  scope_key: string | null;
  completed_at: string;
  active: number;
}

/** Séries do Treino são progresso dentro da sessão; só a sessão concluída conta como conclusão. */
function countsAsCompletion(row: CompletionState): boolean {
  return row.active === 1 && !(row.source_type === "workout" && isWorkoutSetKey(row.source_key));
}
export interface SourceArea {
  source_id: string;
  category_id: string;
  name: string;
}

const parseDate = (day: string) => new Date(`${day}T12:00:00Z`);
const iso = (date: Date) => date.toISOString().slice(0, 10);
export function addDays(day: string, amount: number): string {
  const date = parseDate(day);
  date.setUTCDate(date.getUTCDate() + amount);
  return iso(date);
}
function normalizeInstant(value: string): Date {
  return new Date(/[zZ]|[+-]\d{2}:\d{2}$/.test(value) ? value : `${value.replace(" ", "T")}Z`);
}
export function localDay(value: string, timeZone: string): string {
  return instantToZonedWall(normalizeInstant(value), timeZone).date;
}
/** `weekStart` (0=domingo…6=sábado) vem de `accountWeekStart`; o padrão segunda mantém chamadas antigas. */
export function periodBounds(
  period: StatisticsPeriod,
  anchor: string,
  weekStart = 1,
): { start: string; end: string; dates: string[] } {
  const date = parseDate(anchor);
  if (Number.isNaN(date.getTime()) || iso(date) !== anchor) throw new Error("invalid_date");
  let start: string, end: string;
  if (period === "week") {
    start = addDays(anchor, -((date.getUTCDay() - weekStart + 7) % 7));
    end = addDays(start, 6);
  } else if (period === "month") {
    start = `${anchor.slice(0, 7)}-01`;
    end = iso(new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0, 12)));
  } else {
    start = `${anchor.slice(0, 4)}-01-01`;
    end = `${anchor.slice(0, 4)}-12-31`;
  }
  const dates: string[] = [];
  for (let day = start; day <= end; day = addDays(day, 1)) dates.push(day);
  return { start, end, dates };
}
/** Âncora do período imediatamente anterior. */
export function previousAnchor(period: StatisticsPeriod, anchor: string, weekStart = 1): string {
  const { start } = periodBounds(period, anchor, weekStart);
  return periodBounds(period, addDays(start, -1), weekStart).start;
}
function dow(value: string | null): unknown {
  if (value === null) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    const n = Number(value);
    return Number.isInteger(n) ? n : undefined;
  }
}
/** Dia da ocorrência de uma chave semanal do Ritmo (`week-<segunda>-dow-N`); null fora desse formato. */
export function occurrenceDate(key: string): string | null {
  const match = /^week-(\d{4}-\d{2}-\d{2})-dow-([0-6])$/.exec(key);
  if (!match) return null;
  const monday = match[1];
  return monday ? addDays(monday, (Number(match[2]) + 6) % 7) : null;
}
function dayPart(time: string): DayPart {
  const hour = Number(time.slice(0, 2));
  return hour >= 5 && hour < 12 ? "morning" : hour >= 12 && hour < 18 ? "afternoon" : hour >= 18 ? "evening" : "night";
}

interface LedgerDay extends StatisticsDay {
  scheduled: { item_id: string; source_id: string; done: boolean }[];
}
interface Marked {
  row: CompletionState;
  day: string;
  part: DayPart;
}

/** Marcas por dia local (no fuso da conta) e, no Ritmo, as práticas feitas por dia de ocorrência. */
function indexCompletions(completions: CompletionState[], timeZone: string, today: string, since?: string) {
  const byDay = new Map<string, Marked[]>();
  const rhythmByDay = new Map<string, Set<string>>();
  let firstDay: string | null = null;
  for (const row of completions) {
    if (!countsAsCompletion(row)) continue;
    const wall = instantToZonedWall(normalizeInstant(row.completed_at), timeZone);
    if (wall.date > today || (since && wall.date < since)) continue;
    const list = byDay.get(wall.date) ?? [];
    list.push({ row, day: wall.date, part: dayPart(wall.time) });
    byDay.set(wall.date, list);
    if (!firstDay || wall.date < firstDay) firstDay = wall.date;
    if (row.source_type !== "rhythm") continue;
    try {
      const parsed = parseKey(row.source_key);
      const occurrence = occurrenceDate(parsed.occurrenceKey);
      if (!occurrence || (since && occurrence < since)) continue;
      const set = rhythmByDay.get(occurrence) ?? new Set<string>();
      set.add(`${parsed.sourceId}|${parsed.itemKey}`);
      rhythmByDay.set(occurrence, set);
    } catch {
      /* chaves antigas malformadas não provam uma ocorrência */
    }
  }
  return { byDay, rhythmByDay, firstDay };
}

export interface RhythmLedgerDay {
  date: string;
  scheduled: { item_id: string; source_id: string; done: boolean }[];
}

/** O previsto do Ritmo dia a dia (`from` até `today`), com a programação de cada dia e o que foi
 *  feito nele: a mesma régua das Estatísticas, para os Padrões da rotina. */
export function rhythmLedger(input: {
  from: string;
  today: string;
  timeZone: string;
  coverageStartedAt: string;
  itemEvents: RhythmEvent[];
  sourceEvents: RhythmSourceEvent[];
  completions: CompletionState[];
}): RhythmLedgerDay[] {
  const { byDay, rhythmByDay } = indexCompletions(input.completions, input.timeZone, input.today);
  const dates: string[] = [];
  for (let day = input.from; day <= input.today; day = addDays(day, 1)) dates.push(day);
  return buildLedger(dates, {
    today: input.today,
    timeZone: input.timeZone,
    coverageStartedAt: input.coverageStartedAt,
    itemEvents: input.itemEvents,
    sourceEvents: input.sourceEvents,
    byDay,
    rhythmByDay,
  }).map((day) => ({ date: day.date, scheduled: day.scheduled }));
}

/** Um dia de cada vez, do primeiro ao último: estado da programação no fim do dia e marcas do dia. */
function buildLedger(
  dates: string[],
  input: {
    today: string;
    timeZone: string;
    coverageStartedAt: string;
    itemEvents: RhythmEvent[];
    sourceEvents: RhythmSourceEvent[];
    byDay: Map<string, Marked[]>;
    rhythmByDay: Map<string, Set<string>>;
  },
): LedgerDay[] {
  const withDay = <T extends { recorded_at: string; id: number }>(events: T[]) =>
    events
      .map((event) => ({ event, day: localDay(event.recorded_at, input.timeZone) }))
      .sort((a, b) => a.event.recorded_at.localeCompare(b.event.recorded_at) || a.event.id - b.event.id);
  const items = withDay(input.itemEvents);
  const sources = withDay(input.sourceEvents);
  const itemState = new Map<string, RhythmEvent>();
  const sourceState = new Map<string, RhythmSourceEvent>();
  const coverageDay = localDay(input.coverageStartedAt, input.timeZone);
  let itemCursor = 0,
    sourceCursor = 0;
  const ledger: LedgerDay[] = [];
  for (const date of dates) {
    let changed = false;
    while (itemCursor < items.length && items[itemCursor]!.day <= date) {
      const { event, day } = items[itemCursor++]!;
      itemState.set(event.item_id, event);
      if (day === date) changed = true;
    }
    while (sourceCursor < sources.length && sources[sourceCursor]!.day <= date) {
      const { event, day } = sources[sourceCursor++]!;
      sourceState.set(event.source_id, event);
      if (day === date) changed = true;
    }
    const future = date > input.today;
    const covered = !future && date >= coverageDay;
    const coverage: StatisticsCoverage = !covered
      ? "before_tracking"
      : changed || date === coverageDay
        ? "schedule_changed"
        : "covered";
    const doneKeys = input.rhythmByDay.get(date) ?? new Set<string>();
    const scheduled: LedgerDay["scheduled"] = [];
    if (covered) {
      const weekday = parseDate(date).getUTCDay();
      for (const event of itemState.values()) {
        if (
          event.active !== 1 ||
          sourceState.get(event.source_id)?.active !== 1 ||
          !hitsDow(dow(event.dow_json), weekday)
        )
          continue;
        scheduled.push({
          item_id: event.item_id,
          source_id: event.source_id,
          done: doneKeys.has(`${event.source_id}|${event.item_id}`),
        });
      }
    }
    const records = future ? [] : (input.byDay.get(date) ?? []);
    ledger.push({
      date,
      coverage,
      scheduled,
      planned: covered ? scheduled.length : null,
      // Sem programação registrada, o realizado continua sendo o que foi marcado de fato.
      performed: covered ? scheduled.filter((entry) => entry.done).length : future ? 0 : doneKeys.size,
      completions: records.length,
      tasks: records.filter((entry) => entry.row.source_type === "tasks").length,
    });
  }
  return ledger;
}

function summarize(days: LedgerDay[]): StatisticsSummary {
  const planned = days.filter((day) => day.planned !== null);
  return {
    day_count: days.length,
    planned: planned.length ? planned.reduce((sum, day) => sum + day.planned!, 0) : null,
    performed: days.reduce((sum, day) => sum + day.performed, 0),
    performed_planned: planned.reduce((sum, day) => sum + day.performed, 0),
    completions: days.reduce((sum, day) => sum + day.completions, 0),
    tasks: days.reduce((sum, day) => sum + day.tasks, 0),
    active_days: days.filter((day) => day.completions > 0).length,
  };
}

/** Sequência atual e melhor. `hit` = o dia conta; `skip` = o dia não conta nem quebra; hoje sem
 *  marca ainda não quebra a sequência atual. */
function streak(
  days: LedgerDay[],
  today: string,
  judge: (day: LedgerDay) => "hit" | "miss" | "skip",
): StatisticsStreak {
  let best = 0,
    run = 0;
  for (const day of days) {
    if (day.date > today) break;
    const verdict = judge(day);
    if (verdict === "hit") {
      run++;
      best = Math.max(best, run);
    } else if (verdict === "miss") run = 0;
  }
  let current = 0;
  for (let index = days.length - 1; index >= 0; index--) {
    const day = days[index]!;
    if (day.date > today) continue;
    const verdict = judge(day);
    if (verdict === "hit") current++;
    else if (verdict === "miss") {
      if (day.date === today) continue;
      break;
    }
  }
  return { current, best };
}

export function calculateStatistics(input: {
  period: StatisticsPeriod;
  anchor: string;
  today: string;
  timeZone: string;
  coverageStartedAt: string;
  weekStart?: number;
  itemEvents: RhythmEvent[];
  sourceEvents: RhythmSourceEvent[];
  completions: CompletionState[];
  titles?: Map<string, string>;
  habitStatuses?: Map<string, NonNullable<StatisticsHabit["status"]>>;
  sourceTitles?: Map<string, string>;
  areas?: SourceArea[];
  /** Janela fixa no lugar do período (a prévia sem Premium); o anterior é o mesmo número de dias antes. */
  range?: { start: string; end: string };
  /** Marcas anteriores a este dia não entram: a prévia não alcança o resto do histórico. */
  since?: string;
}): StatisticsResponse {
  const weekStart = input.weekStart ?? 1;
  const span = (from: string, to: string) => {
    const dates: string[] = [];
    for (let day = from; day <= to; day = addDays(day, 1)) dates.push(day);
    return { start: from, end: to, dates };
  };
  const { start, end, dates } = input.range
    ? span(input.range.start, input.range.end)
    : periodBounds(input.period, input.anchor, weekStart);
  const previous = input.range
    ? span(addDays(input.range.start, -dates.length), addDays(input.range.start, -1))
    : periodBounds(input.period, previousAnchor(input.period, input.anchor, weekStart), weekStart);

  const { byDay, rhythmByDay, firstDay } = indexCompletions(
    input.completions,
    input.timeZone,
    input.today,
    input.since,
  );

  // Um razão contínuo do dia mais antigo necessário até o fim do período: período atual,
  // anterior e a janela das sequências saem do mesmo cálculo.
  const historyStart = addDays(input.today, -STATISTICS_HISTORY_DAYS);
  const ledgerStart = [previous.start, historyStart].sort()[0]!;
  const ledgerEnd = end > input.today ? end : input.today;
  const allDates: string[] = [];
  for (let day = ledgerStart; day <= ledgerEnd; day = addDays(day, 1)) allDates.push(day);
  const ledger = buildLedger(allDates, {
    today: input.today,
    timeZone: input.timeZone,
    coverageStartedAt: input.coverageStartedAt,
    itemEvents: input.itemEvents,
    sourceEvents: input.sourceEvents,
    byDay,
    rhythmByDay,
  });
  const byDate = new Map(ledger.map((day) => [day.date, day]));
  const periodDays = dates.map((date) => byDate.get(date)!);
  const lived = periodDays.filter((day) => day.date <= input.today);
  const previousDays = previous.dates.slice(0, Math.max(lived.length, 1)).map((date) => byDate.get(date)!);
  const historyDays = ledger.filter((day) => day.date >= historyStart && day.date <= input.today);

  const habits = new Map<string, StatisticsHabit>();
  const habitFor = (item_id: string, source_id: string) => {
    const existing = habits.get(item_id);
    if (existing) return existing;
    const created: StatisticsHabit = {
      item_id,
      source_id,
      title: input.titles?.get(item_id) ?? null,
      status: input.habitStatuses?.get(item_id) ?? (input.titles?.has(item_id) ? "active" : "removed"),
      planned: 0,
      performed: 0,
      done: 0,
      streak: 0,
      best_streak: 0,
    };
    habits.set(item_id, created);
    return created;
  };
  const weekdays = Array.from({ length: 7 }, (_, i) => (weekStart + i) % 7).map((value) => ({
    dow: value,
    planned: 0,
    performed: 0,
    completions: 0,
  }));
  const parts = new Map<DayPart, number>([
    ["morning", 0],
    ["afternoon", 0],
    ["evening", 0],
    ["night", 0],
  ]);
  const tools = new Map<string, number>();
  const sources = new Map<string, { source_id: string; type: string; completions: number }>();
  for (const day of lived) {
    const weekday = weekdays.find((entry) => entry.dow === parseDate(day.date).getUTCDay())!;
    weekday.completions += day.completions;
    for (const entry of day.scheduled) {
      const habit = habitFor(entry.item_id, entry.source_id);
      habit.planned++;
      weekday.planned++;
      if (entry.done) {
        habit.performed++;
        weekday.performed++;
      }
    }
    for (const key of rhythmByDay.get(day.date) ?? []) {
      const [sourceId, itemId] = key.split("|") as [string, string];
      habitFor(itemId, sourceId).done++;
    }
    for (const marked of byDay.get(day.date) ?? []) {
      parts.set(marked.part, parts.get(marked.part)! + 1);
      tools.set(marked.row.source_type, (tools.get(marked.row.source_type) ?? 0) + 1);
      const source = sources.get(marked.row.source_id) ?? {
        source_id: marked.row.source_id,
        type: marked.row.source_type,
        completions: 0,
      };
      source.completions++;
      sources.set(marked.row.source_id, source);
    }
  }
  // Sequência por prática: ocorrências previstas em ordem, na janela do histórico. Uma prática de
  // hoje ainda não marcada não quebra a sequência.
  for (const habit of habits.values()) {
    const occurrences: boolean[] = [];
    for (const day of historyDays) {
      const entry = day.scheduled.find((value) => value.item_id === habit.item_id);
      if (!entry || (day.date === input.today && !entry.done)) continue;
      occurrences.push(entry.done);
    }
    let run = 0;
    for (const done of occurrences) {
      run = done ? run + 1 : 0;
      habit.best_streak = Math.max(habit.best_streak, run);
    }
    for (let index = occurrences.length - 1; index >= 0 && occurrences[index]; index--) habit.streak++;
  }

  const areaTotals = new Map<string, { category_id: string; name: string; completions: number }>();
  for (const area of input.areas ?? []) {
    const count = sources.get(area.source_id)?.completions ?? 0;
    if (!count) continue;
    const total = areaTotals.get(area.category_id) ?? {
      category_id: area.category_id,
      name: area.name,
      completions: 0,
    };
    total.completions += count;
    areaTotals.set(area.category_id, total);
  }

  const summary = summarize(lived);
  return {
    period: input.period,
    start,
    end,
    today: input.today,
    coverage_started_at: input.coverageStartedAt,
    coverage_day: localDay(input.coverageStartedAt, input.timeZone),
    covered_days: lived.filter((day) => day.planned !== null).length,
    total_days: lived.length,
    ...summary,
    previous: summarize(previousDays),
    streaks: {
      active: streak(historyDays, input.today, (day) => (day.completions > 0 ? "hit" : "miss")),
      rhythm: streak(historyDays, input.today, (day) =>
        !day.planned ? "skip" : day.performed >= day.planned ? "hit" : "miss",
      ),
    },
    weekdays,
    parts: [...parts].map(([part, completions]) => ({ part, completions })),
    days: periodDays.map(({ scheduled: _scheduled, ...day }) => day),
    habits: [...habits.values()].sort(
      (a, b) => b.planned - a.planned || b.done - a.done || a.item_id.localeCompare(b.item_id),
    ),
    tools: [...tools]
      .map(([type, completions]) => ({ type, completions }))
      .sort((a, b) => b.completions - a.completions),
    sources: [...sources.values()]
      .map((source) => ({ ...source, title: input.sourceTitles?.get(source.source_id) ?? null }))
      .sort((a, b) => b.completions - a.completions)
      .slice(0, 8),
    areas: [...areaTotals.values()].sort((a, b) => b.completions - a.completions),
    history: {
      since: firstDay,
      completions: historyDays.reduce((sum, day) => sum + day.completions, 0),
      active_days: historyDays.filter((day) => day.completions > 0).length,
      rhythm_done: historyDays.reduce((sum, day) => sum + (rhythmByDay.get(day.date)?.size ?? 0), 0),
    },
  };
}

/** O que a tela bloqueada pode mostrar: só totais que a pessoa já vê espalhados pelo app. */
export function statisticsPreview(input: {
  today: string;
  timeZone: string;
  completions: CompletionState[];
}): StatisticsHistory {
  const days = new Set<string>();
  let completions = 0,
    rhythm = 0,
    since: string | null = null;
  for (const row of input.completions) {
    if (!countsAsCompletion(row)) continue;
    const day = localDay(row.completed_at, input.timeZone);
    if (day > input.today || day < addDays(input.today, -STATISTICS_HISTORY_DAYS)) continue;
    completions++;
    if (row.source_type === "rhythm") rhythm++;
    days.add(day);
    if (!since || day < since) since = day;
  }
  return { since, completions, active_days: days.size, rhythm_done: rhythm };
}
