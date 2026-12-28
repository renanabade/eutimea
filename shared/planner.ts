// shared/planner.ts — o motor de AGENDAMENTO do Estudos (planner): a partir de UMA escolha de cadastro,
// gera as DATAS concretas de uma vez (mata o "cadastrar tudo na mão"). Puro e testável; o cliente só
// materializa cada data num item do planner. Sem tabela/coluna nova — cada data vira um item com payload.date.
//
// REVISÃO ESPAÇADA: a partir do dia estudado, os intervalos consagrados D+1/D+3/D+7/D+14/D+30 (ciência da
// memória — SuperMemo/Leitner). O dia 0 é o estudo; os 5 seguintes são as revisões. Opt-in, editável, sem cobrança.

import { isoDate } from "./occurrence";
import type { SourceItem } from "./types";

export type RepeatMode = "once" | "weekly" | "everyN" | "spaced";

/** offsets em dias: 0 = o estudo de hoje; 1,3,7,14,30 = as 5 revisões. */
export const SPACED_OFFSETS = [0, 1, 3, 7, 14, 30] as const;

const HORIZON_DAYS = 8 * 7; // recorrência gera até ~8 semanas à frente (bounded, não explode)
const MAX_ITEMS = 40;

export interface RepeatInput {
  endDate?: string;
  reviewOffsets?: number[];
  mode: RepeatMode;
  weekdays?: number[]; // 0=dom … 6=sáb (usado no weekly)
  everyN?: number; // usado no everyN
}

/** ISO + n dias, no meio-dia (evita borda de DST). Puro. */
export function addDays(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(y!, m! - 1, d!, 12, 0, 0, 0);
  dt.setDate(dt.getDate() + n);
  return isoDate(dt);
}

function weekdayOf(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y!, m! - 1, d!, 12).getDay();
}

/**
 * As datas ISO de um cadastro, a partir de `startIso`. SEMPRE ao menos [startIso].
 * - once   → [start]
 * - spaced → start + as 5 revisões (D+1…D+30)
 * - everyN → start, start+n, … (até ~8 semanas / MAX_ITEMS)
 * - weekly → os dias-da-semana escolhidos, de start em diante (até ~8 semanas / MAX_ITEMS)
 */
export function planDates(startIso: string, cfg: RepeatInput): string[] {
  const end = cfg.endDate && /^\d{4}-\d{2}-\d{2}$/.test(cfg.endDate) ? cfg.endDate : undefined;
  if (end && end < startIso) return [];
  const horizon = end
    ? Math.min(3660, Math.max(0, Math.round((Date.parse(end) - Date.parse(startIso)) / 86400000)))
    : HORIZON_DAYS;
  const maximum = end ? 500 : MAX_ITEMS;
  if (cfg.mode === "once") return [startIso];
  if (cfg.mode === "spaced") {
    const offsets = cfg.reviewOffsets ?? [...SPACED_OFFSETS];
    return [...new Set([0, ...offsets.filter((n) => Number.isInteger(n) && n >= 0 && n <= 3660)])]
      .sort((a, b) => a - b)
      .map((o) => addDays(startIso, o))
      .filter((date) => !end || date <= end)
      .slice(0, 500);
  }

  if (cfg.mode === "everyN") {
    const n = Math.max(1, Math.min(60, Math.round(cfg.everyN ?? 1)));
    const out: string[] = [];
    for (let i = 0; i * n <= horizon && out.length < maximum; i++) out.push(addDays(startIso, i * n));
    return out;
  }

  // weekly
  const days = [...new Set((cfg.weekdays ?? []).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))];
  if (days.length === 0) return [startIso];
  const out: string[] = [];
  for (let i = 0; i <= horizon && out.length < maximum; i++) {
    const iso = addDays(startIso, i);
    if (days.includes(weekdayOf(iso))) out.push(iso);
  }
  return out.length ? out : [startIso];
}

/**
 * Corta as revisões que caem DEPOIS da prova. Revisar matéria que já foi cobrada não é estudo,
 * é lembrete de algo que passou — e uma série D+1…D+30 marcada 20 dias antes da prova enche o
 * Hoje de itens inúteis justamente na semana seguinte, quando a pessoa já virou a página.
 *
 * A primeira data (o estudo em si) NUNCA é cortada: se a prova é amanhã, estudar hoje continua
 * fazendo todo sentido — o que não faz é a revisão de daqui a 30 dias.
 * Sem prova conhecida (`examIso` nulo), devolve a série inteira.
 */
export function trimToExam(dates: string[], examIso: string | null): string[] {
  if (!examIso || dates.length <= 1) return dates;
  const kept = dates.filter((d, i) => i === 0 || d <= examIso);
  return kept.length ? kept : [dates[0]!];
}

/** Prova mais próxima JÁ cadastrada desta matéria, a partir de `startIso` (ou null). */
export function nextExamOf(items: Pick<SourceItem, "payload">[], discipline: string, startIso: string): string | null {
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  return (
    items
      .filter(
        (it) => it.payload.exam && text(it.payload.discipline) === discipline && text(it.payload.date) >= startIso,
      )
      .map((it) => text(it.payload.date))
      .sort()[0] ?? null
  );
}

/**
 * As datas que um cadastro do Estudos GRAVA. O contador do botão ("Criar N atividades") e a
 * gravação usam esta mesma função, com o mesmo limite e o mesmo corte pela prova da matéria.
 */
export function studySeriesDates(
  startIso: string,
  cfg: RepeatInput,
  items: Pick<SourceItem, "payload">[],
  discipline: string,
): string[] {
  return trimToExam(planDates(startIso, cfg), nextExamOf(items, discipline, startIso));
}

/** Rótulo curto de uma revisão espaçada ("d+3"). i = índice em SPACED_OFFSETS. */
export function spacedLabel(i: number): string {
  const o = SPACED_OFFSETS[i];
  return o == null || o === 0 ? "" : `d+${o}`;
}

/**
 * A revisão espaçada embutida no item (payload.rev), ou null se o item não for uma revisão.
 * `i` é o índice em SPACED_OFFSETS (1…5 → d+1…d+30); `of` é o total de revisões da série.
 * Fonte única p/ a página do Estudos E o card do Hoje lerem a mesma coisa.
 */
export function revOf(item: SourceItem): { i: number; of: number } | null {
  const r = (item.payload as { rev?: unknown }).rev;
  if (r && typeof r === "object" && typeof (r as { i?: unknown }).i === "number") {
    return { i: (r as { i: number }).i, of: Number((r as { of?: number }).of) || 0 };
  }
  return null;
}
