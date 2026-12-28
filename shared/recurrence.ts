// shared/recurrence.ts — motor de recorrência RRULE-like, MATERIALIZADO EM MEMÓRIA.
//
// CONTRACTS.md §7: só a fonte `calendar` escreve linhas; nunca pré-gravar N ocorrências.
// ARCHITECTURE.md §12: historicamente bugado (DST, count, escopo modificar-vs-cancelar) →
// fica isolado aqui e DEVE ter testes (tests/recurrence.test.ts).
//
// Trabalhamos só com datas locais 'YYYY-MM-DD' (sem horas) para a expansão — horário e fuso
// são responsabilidade da camada de exibição, não do gerador de ocorrências.

import { fromIso, isoDate } from "./occurrence";

export type Freq = "daily" | "weekly" | "monthly" | "yearly";

export interface Recurrence {
  freq: Freq;
  interval?: number; // a cada N períodos (default 1)
  byDays?: number[]; // 0=dom..6=sáb, só para weekly
  until?: string; // 'YYYY-MM-DD' inclusivo
  count?: number; // máximo de ocorrências (inclui a primeira)
  // Campos aditivos (#75), para regras que vêm de .ics e do Google. Cliente antigo que não os
  // conhece cai no dia do mês da 1ª ocorrência, sem quebrar.
  /** Dia da semana no mês (monthly/yearly): nth 1..5, -1..-5 (última, penúltima) ou 0 (todas). */
  byWeekdayNth?: { day: number; nth: number }[];
  /** Dias do mês (monthly/yearly): 1..31 ou -1..-31 (contando do fim do mês). */
  byMonthDay?: number[];
  /** Meses do ano (yearly): 1..12. */
  byMonth?: number[];
}

export type ExceptionAction = "cancel" | "modify";

export interface RecurrenceException {
  original_date: string; // 'YYYY-MM-DD' da ocorrência afetada
  action: ExceptionAction;
  /** 'modify' que muda o dia da ocorrência ("Este dia" com data nova, RECURRENCE-ID no .ics). */
  moved_to?: string | null;
}

export interface Occurrence {
  date: string; // 'YYYY-MM-DD' em que a ocorrência aparece (o dia novo, se foi movida)
  original_date: string; // o dia que a regra gerou: identidade da ocorrência e chave da exceção
  modified: boolean; // true se uma exceção 'modify' incide neste dia
}

/** A data nova guardada no payload de uma exceção 'modify', se for um dia válido. */
export function exceptionMovedTo(payload: unknown): string | null {
  const date = payload && typeof payload === "object" ? (payload as { date?: unknown }).date : null;
  return typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
}

/**
 * Expande uma série entre [rangeStart, rangeEnd] (ambos inclusivos, 'YYYY-MM-DD').
 * `start` é a data da primeira ocorrência (agenda_events.date). Exceções 'cancel' removem
 * o dia; 'modify' marcam-no como modificado (o conteúdo vem de agenda_exceptions.payload).
 */
export function expandSeries(
  start: string,
  rule: Recurrence | null,
  rangeStart: string,
  rangeEnd: string,
  exceptions: RecurrenceException[] = [],
): Occurrence[] {
  const moves = new Map(
    exceptions
      .filter((e) => e.action === "modify" && e.moved_to && e.moved_to !== e.original_date)
      .map((e) => [e.original_date, e.moved_to!]),
  );
  if (moves.size) {
    // Uma ocorrência movida aparece no dia novo, mesmo que o dia original fique fora da janela.
    const unmoved = exceptions.map((e) =>
      moves.has(e.original_date) ? { original_date: e.original_date, action: e.action } : e,
    );
    const inside = expandSeries(start, rule, rangeStart, rangeEnd, unmoved)
      .map((o) => (moves.has(o.original_date) ? { ...o, date: moves.get(o.original_date)! } : o))
      .filter((o) => o.date >= rangeStart && o.date <= rangeEnd);
    const seen = new Set(inside.map((o) => o.original_date));
    for (const [original, date] of moves) {
      if (seen.has(original) || date < rangeStart || date > rangeEnd) continue;
      if (expandSeries(start, rule, original, original, unmoved).length)
        inside.push({ date, original_date: original, modified: true });
    }
    return inside.sort((a, b) => a.date.localeCompare(b.date));
  }
  const cancelled = new Set(exceptions.filter((e) => e.action === "cancel").map((e) => e.original_date));
  const modified = new Set(exceptions.filter((e) => e.action === "modify").map((e) => e.original_date));

  const toOcc = (date: string): Occurrence => ({ date, original_date: date, modified: modified.has(date) });

  // Evento único (sem regra): aparece se cair na janela e não foi cancelado.
  if (!rule) {
    if (start >= rangeStart && start <= rangeEnd && !cancelled.has(start)) {
      return [toOcc(start)];
    }
    return [];
  }

  const interval = Math.max(1, rule.interval ?? 1);
  const out: Occurrence[] = [];
  let emitted = 0;
  let cursor = fromIso(start);
  const endIso = rule.until && rule.until < rangeEnd ? rule.until : rangeEnd;

  // Começa na JANELA, não no início da série. Nada antes de `rangeStart` é emitido, e matchesRule
  // calcula a fase sempre a partir de `start` — então varrer dia a dia desde o começo era trabalho
  // jogado fora E um bug silencioso: uma série de mais de ~27 anos (HARD_CAP dias) morria antes de
  // chegar na janela pedida e SUMIA da tela. Não vinha pela UI, que grava aniversário no ano
  // corrente, mas vinha por importação: .ics e Google trazem a data real de início.
  // Com `count` o passo continua desde o começo: ali a conta é de ocorrências da REGRA (mesmo as
  // canceladas e as fora da janela), então pular adiantaria o número errado.
  if (rule.count == null && start < rangeStart) cursor = fromIso(rangeStart);

  // Limite de segurança contra regras patológicas (ex: until ausente + count ausente).
  const HARD_CAP = 10_000;
  for (let guard = 0; guard < HARD_CAP; guard++) {
    const cur = isoDate(cursor);
    if (cur > endIso) break;
    if (rule.count != null && emitted >= rule.count) break;

    const matches = matchesRule(cursor, start, rule, interval);
    if (matches) {
      emitted++; // count conta ocorrências da REGRA, mesmo as canceladas/fora da janela
      if (cur >= rangeStart && !cancelled.has(cur)) out.push(toOcc(cur));
    }

    cursor = advance(cursor);
  }
  return out;
}

function matchesRule(cursor: Date, start: string, rule: Recurrence, interval: number): boolean {
  switch (rule.freq) {
    case "daily":
      return daysBetween(start, isoDate(cursor)) % interval === 0;
    case "weekly": {
      const byDays = rule.byDays && rule.byDays.length > 0 ? rule.byDays : [fromIso(start).getDay()];
      if (!byDays.includes(cursor.getDay())) return false;
      const weeks = Math.floor(daysBetween(weekStart(start), isoDate(weekStartDate(cursor))) / 7);
      return weeks % interval === 0;
    }
    case "monthly": {
      const s = fromIso(start);
      const months = (cursor.getFullYear() - s.getFullYear()) * 12 + (cursor.getMonth() - s.getMonth());
      if (months < 0 || months % interval !== 0) return false;
      if (rule.byWeekdayNth?.length || rule.byMonthDay?.length) return matchesDayInMonth(cursor, rule);
      return cursor.getDate() === s.getDate();
    }
    case "yearly": {
      if (rule.byMonth?.length || rule.byWeekdayNth?.length || rule.byMonthDay?.length) {
        const s = fromIso(start);
        const years = cursor.getFullYear() - s.getFullYear();
        if (years < 0 || years % interval !== 0) return false;
        const months = rule.byMonth?.length ? rule.byMonth : [s.getMonth() + 1];
        if (!months.includes(cursor.getMonth() + 1)) return false;
        if (rule.byWeekdayNth?.length || rule.byMonthDay?.length) return matchesDayInMonth(cursor, rule);
        return cursor.getDate() === s.getDate();
      }
      // Aniversário: mesmo mês+dia, a cada `interval` anos. Como andamos de 1 em 1 dia,
      // matchesRule só precisa dizer se ESTE cursor é uma ocorrência.
      const s = fromIso(start);
      const years = cursor.getFullYear() - s.getFullYear();
      if (years < 0 || years % interval !== 0) return false;
      const sMonth = s.getMonth();
      const sDay = s.getDate();
      if (cursor.getMonth() === sMonth && cursor.getDate() === sDay) return true;
      // 29/fev: em ano NÃO-bissexto o dia não existe → a ocorrência cai em 28/fev.
      // (Escolha explícita, como iOS/Google: antecipa para o último dia de fevereiro,
      // nunca pula para 1º de março.) Só dispara quando o aniversário é 29/fev, o ano do
      // cursor não é bissexto e o cursor é justamente 28/fev.
      if (
        sMonth === 1 &&
        sDay === 29 &&
        cursor.getMonth() === 1 &&
        cursor.getDate() === 28 &&
        !isLeapYear(cursor.getFullYear())
      ) {
        return true;
      }
      return false;
    }
  }
}

function daysInMonth(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth() + 1, 0, 12).getDate();
}

/** O cursor cai num dos dias pedidos do mês (BYDAY com ordinal ou BYMONTHDAY)? */
function matchesDayInMonth(cursor: Date, rule: Recurrence): boolean {
  const day = cursor.getDate();
  const last = daysInMonth(cursor);
  if (rule.byMonthDay?.length && !rule.byMonthDay.some((n) => (n > 0 ? n : last + n + 1) === day)) return false;
  if (rule.byWeekdayNth?.length) {
    const fromStart = Math.ceil(day / 7);
    const fromEnd = -Math.ceil((last - day + 1) / 7);
    return rule.byWeekdayNth.some(
      ({ day: weekday, nth }) => weekday === cursor.getDay() && (nth === 0 || nth === fromStart || nth === fromEnd),
    );
  }
  return true;
}

// ---------------------------------------------------------------------------
// RRULE (RFC 5545) <-> Recurrence. Um leitor e um escritor só, usados pelo .ics e pelo Google:
// antes cada um tinha o seu, e o do Google jogava fora o ordinal ("2ª terça" virava "toda terça").
// ---------------------------------------------------------------------------

const RRULE_DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/** Lê o valor de uma RRULE (sem o "RRULE:"). `supported: false` quando a regra não cabe aqui. */
export function parseRrule(value: string): { rule: Recurrence | null; supported: boolean } {
  const fields: Record<string, string> = {};
  for (const part of value.split(";")) {
    const at = part.indexOf("=");
    if (at > 0) fields[part.slice(0, at).toUpperCase()] = part.slice(at + 1).toUpperCase();
  }
  const allowed = new Set(["FREQ", "INTERVAL", "BYDAY", "BYMONTHDAY", "BYMONTH", "UNTIL", "COUNT", "WKST"]);
  if (Object.keys(fields).some((key) => !allowed.has(key))) return { rule: null, supported: false };
  const freq = fields.FREQ?.toLowerCase() as Freq | undefined;
  if (!freq || !["daily", "weekly", "monthly", "yearly"].includes(freq)) return { rule: null, supported: false };
  const rule: Recurrence = { freq };
  const int = (text: string | undefined) => (text !== undefined && /^[+-]?\d+$/.test(text) ? Number(text) : NaN);
  if (fields.INTERVAL !== undefined) {
    const interval = int(fields.INTERVAL);
    if (!Number.isInteger(interval) || interval < 1 || interval > 365) return { rule: null, supported: false };
    if (interval > 1) rule.interval = interval;
  }
  if (fields.COUNT !== undefined) {
    const count = int(fields.COUNT);
    if (!Number.isInteger(count) || count < 1 || count > 1000) return { rule: null, supported: false };
    rule.count = count;
  }
  if (fields.UNTIL) {
    if (!/^\d{8}/.test(fields.UNTIL)) return { rule: null, supported: false };
    rule.until = `${fields.UNTIL.slice(0, 4)}-${fields.UNTIL.slice(4, 6)}-${fields.UNTIL.slice(6, 8)}`;
  }
  if (fields.BYDAY) {
    const tokens = fields.BYDAY.split(",").map((token) => /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(token));
    if (tokens.some((match) => !match)) return { rule: null, supported: false };
    const parsed = tokens.map((match) => ({
      nth: match![1] ? Number(match![1]) : 0,
      day: RRULE_DAYS.indexOf(match![2]!),
    }));
    if (parsed.some(({ nth }) => nth < -5 || nth > 5)) return { rule: null, supported: false };
    if (freq === "weekly") {
      if (parsed.some(({ nth }) => nth !== 0)) return { rule: null, supported: false };
      rule.byDays = parsed.map(({ day }) => day);
    } else if (freq === "monthly" || freq === "yearly") {
      rule.byWeekdayNth = parsed;
    } else {
      return { rule: null, supported: false };
    }
  }
  if (fields.BYMONTHDAY) {
    if (freq !== "monthly" && freq !== "yearly") return { rule: null, supported: false };
    const days = fields.BYMONTHDAY.split(",").map(int);
    if (days.some((d) => !Number.isInteger(d) || d === 0 || d < -31 || d > 31)) return { rule: null, supported: false };
    rule.byMonthDay = days;
  }
  if (fields.BYMONTH) {
    if (freq !== "yearly") return { rule: null, supported: false };
    const months = fields.BYMONTH.split(",").map(int);
    if (months.some((m) => !Number.isInteger(m) || m < 1 || m > 12)) return { rule: null, supported: false };
    rule.byMonth = months;
  }
  return { rule, supported: true };
}

/** Escreve o valor da RRULE. `untilSuffix` é o que o Google exige depois da data (ex.: "T235959Z"). */
export function formatRrule(rule: Recurrence, untilSuffix = ""): string {
  const parts = [`FREQ=${rule.freq.toUpperCase()}`];
  if (rule.interval && rule.interval !== 1) parts.push(`INTERVAL=${rule.interval}`);
  if (rule.byDays?.length) parts.push(`BYDAY=${rule.byDays.map((day) => RRULE_DAYS[day]).join(",")}`);
  else if (rule.byWeekdayNth?.length)
    parts.push(`BYDAY=${rule.byWeekdayNth.map(({ day, nth }) => `${nth || ""}${RRULE_DAYS[day]}`).join(",")}`);
  if (rule.byMonthDay?.length) parts.push(`BYMONTHDAY=${rule.byMonthDay.join(",")}`);
  if (rule.byMonth?.length) parts.push(`BYMONTH=${rule.byMonth.join(",")}`);
  if (rule.until) parts.push(`UNTIL=${rule.until.replace(/-/g, "")}${untilSuffix}`);
  if (rule.count) parts.push(`COUNT=${rule.count}`);
  return parts.join(";");
}

/** Ano bissexto (gregoriano): divisível por 4, exceto séculos não divisíveis por 400. */
function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

// Andamos SEMPRE de 1 em 1 dia e deixamos matchesRule filtrar — simples e à prova de DST.
// (Pular de mês em mês no monthly foi considerado e descartado; o HARD_CAP limita o custo.)
function advance(cursor: Date): Date {
  const next = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate(), 12, 0, 0, 0);
  next.setDate(next.getDate() + 1);
  return next;
}

function daysBetween(aIso: string, bIso: string): number {
  const MS = 86_400_000;
  return Math.round((fromIso(bIso).getTime() - fromIso(aIso).getTime()) / MS);
}

function weekStartDate(d: Date): Date {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12, 0, 0, 0);
  const diffToMonday = (copy.getDay() + 6) % 7;
  copy.setDate(copy.getDate() - diffToMonday);
  return copy;
}
function weekStart(iso: string): string {
  return isoDate(weekStartDate(fromIso(iso)));
}
