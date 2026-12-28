// shared/accountStreak.ts — A SEQUÊNCIA DA CONTA (ARCHITECTURE.md §13). Núcleo puro: sem D1 e sem
// relógio; quem diz que dia é hoje é o chamador, no fuso da conta.
//
// A regra, inteira:
//
//   • Cada marca dá crédito a UM dia, uma vez só (o registro é por chave). Desmarcar retira o
//     crédito só enquanto o dia ainda está aberto; dia fechado não perde o que ganhou.
//   • O dia do crédito é o da OCORRÊNCIA quando a chave tem data (lista, ciclo, plano, treino,
//     Ritmo) e ela é hoje ou ontem: uma marca feita offline e sincronizada depois conta no dia em
//     que foi feita. Ocorrência mais antiga, futura ou sem data (tarefa) credita o dia da marca.
//   • Só sustenta a sequência o que estava PLANEJADO: o item já existia antes do dia do crédito.
//     Criar e marcar no mesmo dia não conta. Prática do Ritmo e treino são plano por natureza e
//     contam desde o dia em que nascem: a primeira prática marcada no dia do cadastro é o dia 1.
//   • Calendário, Compras, Sorteio, Grade e Notas não dão crédito.
//   • Um dia sem crédito QUEBRA a sequência se era programado; senão é NEUTRO. Programado é o dia
//     em que o Ritmo tinha alguma prática (que já existia); conta sem Ritmo tem todo dia programado.
//   • HOJE nunca quebra: ainda está aberto. Ele soma quando ganha crédito.

import { hitsDow } from "./engines";
import { fromIso, isoDate } from "./occurrence";
import type { SourceType } from "./types";

/** Tipos cuja marca é uma ação de rotina. O resto é informação ou fácil demais de inflar. */
const CREDITED_TYPES: ReadonlySet<SourceType> = new Set<SourceType>([
  "rhythm",
  "list",
  "tasks",
  "cycle",
  "planner",
  "workout",
  "reading_list",
]);

export const ACCOUNT_STREAK_WINDOW_DAYS = 730;

function shiftDay(day: string, amount: number): string {
  const date = fromIso(day);
  date.setDate(date.getDate() + amount);
  return isoDate(date);
}

/** A data de uma ocorrência: 'YYYY-MM-DD' (granularidade date) ou 'week-<segunda>-dow-<n>' (Ritmo,
 *  com n no padrão getDay, domingo = 0). Identidade e formatos desconhecidos não têm data. */
export function occurrenceDate(occurrenceKey: string): string | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(occurrenceKey)) return occurrenceKey;
  const week = /^week-(\d{4}-\d{2}-\d{2})-dow-([0-6])$/.exec(occurrenceKey);
  if (!week) return null;
  const dow = Number(week[2]);
  return shiftDay(week[1]!, dow === 0 ? 6 : dow - 1);
}

/** O dia que recebe o crédito de uma marca feita em `markedOn` (dia local da conta). */
export function creditDate(occurrenceKey: string, markedOn: string): string {
  const occurrence = occurrenceDate(occurrenceKey);
  if (occurrence && (occurrence === markedOn || occurrence === shiftDay(markedOn, -1))) return occurrence;
  return markedOn;
}

/** O dia do crédito, considerando o tipo da fonte. No Ritmo a marca é de um dia da grade: ela só
 *  credita o próprio dia, e só se ele é hoje ou ontem. Marcar um dia mais antigo da semana fica
 *  registrado na grade sem virar crédito (nem XP) de hoje. */
export function creditDay(sourceType: SourceType, occurrenceKey: string, markedOn: string): string | null {
  const day = creditDate(occurrenceKey, markedOn);
  if (sourceType === "rhythm") {
    const occurrence = occurrenceDate(occurrenceKey);
    if (occurrence && occurrence !== day) return null;
  }
  return day;
}

export interface MarkCreditInput {
  sourceType: SourceType;
  itemKey: string;
  /** Dia local em que o item passou a existir; null quando não se sabe (item apagado, legado). */
  itemCreatedOn: string | null;
  creditOn: string;
}

/** 'planned' sustenta a sequência; 'unplanned' fica registrada sem sustentar; null não dá crédito. */
export function markCredit(input: MarkCreditInput): "planned" | "unplanned" | null {
  if (!CREDITED_TYPES.has(input.sourceType)) return null;
  if (input.sourceType === "workout" || input.sourceType === "rhythm") return "planned";
  if (input.itemCreatedOn == null) return "planned";
  return input.itemCreatedOn < input.creditOn ? "planned" : "unplanned";
}

/** Uma prática do Ritmo, reduzida ao que decide se um dia era programado. */
export interface ProgrammedSlot {
  dow: unknown;
  /** Dia local em que a prática passou a existir. */
  since: string | null;
}

export function programmedOn(slots: readonly ProgrammedSlot[]): (day: string) => boolean {
  if (!slots.length) return () => true;
  return (day) => {
    const dow = fromIso(day).getDay();
    return slots.some((slot) => (!slot.since || slot.since <= day) && hitsDow(slot.dow, dow));
  };
}

/** Um estado registrado da agenda de uma prática (ou de uma fonte do Ritmo), a partir do dia
 *  local em que foi gravado. `dow` só importa para prática. */
export interface ScheduleEvent {
  day: string;
  active: boolean;
  dow?: unknown;
}

/** Uma prática do Ritmo com a história da própria agenda (statistics_rhythm_item_events). */
export interface PracticeHistory {
  sourceId: string;
  /** Dia local em que a prática passou a existir; null quando não se sabe. */
  since: string | null;
  /** Dia local em que foi apagada (deixa de existir nesse dia); null se ainda existe. */
  deletedOn: string | null;
  /** Estados gravados, do mais antigo ao mais novo. */
  events: readonly ScheduleEvent[];
  /** Estado de agora, para prática que ainda existe (o último evento costuma ser igual). */
  current: { active: boolean; dow: unknown } | null;
}

/** O estado vigente num dia: o último gravado até ele; antes do primeiro registro (história de
 *  antes da cobertura), o primeiro conhecido; sem registro nenhum, o atual. */
function stateOn<T extends ScheduleEvent>(events: readonly T[], day: string, fallback: T | null): T | null {
  let found: T | null = null;
  for (const event of events) {
    if (event.day <= day) found = event;
    else break;
  }
  return found ?? events[0] ?? fallback;
}

/**
 * Dias programados pela história da agenda, não pela agenda de hoje (R2-06): editar ou pausar
 * uma prática hoje não reescreve o passado. Para cada dia:
 *   • sem prática do Ritmo existindo naquele dia, a conta "não tem Ritmo" e todo dia é programado;
 *   • com práticas, mas todas pausadas (ou a fonte escondida), é descanso;
 *   • senão, é programado se alguma prática ativa cai naquele dia da semana.
 */
export function programmedFromHistory(
  practices: readonly PracticeHistory[],
  sources: ReadonlyMap<string, { events: readonly ScheduleEvent[]; current: boolean | null }> = new Map(),
): (day: string) => boolean {
  return (day) => {
    const dow = fromIso(day).getDay();
    let exists = false;
    for (const practice of practices) {
      if (practice.since && practice.since > day) continue;
      if (practice.deletedOn && practice.deletedOn <= day) continue;
      exists = true;
      const state = stateOn(practice.events, day, practice.current ? { day, ...practice.current } : null);
      if (!state?.active) continue;
      const source = sources.get(practice.sourceId);
      if (source) {
        const sourceState = stateOn(
          source.events,
          day,
          source.current === null ? null : { day, active: source.current },
        );
        if (sourceState && !sourceState.active) continue;
      }
      if (hitsDow(state.dow, dow)) return true;
    }
    return !exists;
  };
}

export type AccountDayState = "credited" | "missed" | "frozen" | "repaired" | "rest" | "open" | "future";

/** Congelamentos guardados: Free até 2, Premium até 5. Toda conta começa com 2. */
export const FREEZE_START = 2;
export const FREEZE_CAP_FREE = 2;
export const FREEZE_CAP_PREMIUM = 5;
/** Pausa planejada (Premium): até 14 dias pausados a cada 90 dias corridos. */
export const PAUSE_MAX_DAYS = 14;
export const PAUSE_WINDOW_DAYS = 90;
/** Ganha 1 congelamento a cada tantos dias seguidos. */
export const FREEZE_EVERY = 7;
/** Recuperação: créditos seguidos depois da quebra, sequência mínima que vale recuperar e intervalo
 *  entre duas recuperações. */
export const REPAIR_DAYS = 3;
export const REPAIR_MIN_STREAK = 3;
export const REPAIR_GAP_DAYS = 30;

export interface AccountStreak {
  current: number;
  best: number;
  todayCredited: boolean;
  /** Os últimos 7 dias, terminando hoje, para o desenho. */
  week: { date: string; state: AccountDayState }[];
  /** Ontem, para avisar que um congelamento foi usado. */
  yesterday: AccountDayState;
  freezesAvailable: number;
  freezeCap: number;
  /** Quebra recente que ainda pode ser recuperada: o dia perdido e quantos créditos já vieram. */
  recovery: { missed: string; done: number; needed: number; streak: number } | null;
  /** Dias que esta leitura congelou ou recuperou e que o chamador precisa gravar. */
  newFreezes: string[];
  newRepairs: string[];
}

export interface AccountStreakInput {
  /** Dias com pelo menos um crédito planejado. */
  credited: ReadonlySet<string>;
  programmed: (day: string) => boolean;
  today: string;
  windowDays?: number;
  /** Dias já congelados ou recuperados, gravados: atravessam a sequência para sempre. */
  bridged?: ReadonlyMap<string, "freeze" | "repair">;
  /** Congelamento e recuperação valem só para dias DEPOIS desta data (fixada na primeira leitura da
   *  conta): o passado não ganha nada retroativo. Ausente = nada é apurado nesta leitura. */
  processedThrough?: string | null;
  freezeCap?: number;
  /** Dias em que congelamentos extras foram ganhos (cartão da semana, recompensa): um item por
   *  congelamento, o mesmo dia pode repetir. */
  bonusFreezes?: readonly string[];
  /** Dias em que a pessoa trocou XP por congelamento (um item por troca). Ficam num saldo à parte,
   *  que o teto de recarga (2 no Free, 5 no Premium) não corta: perder o Premium não apaga o que
   *  foi comprado com XP. São gastos depois dos ganhos. */
  boughtFreezes?: readonly string[];
}

export function computeAccountStreak(input: AccountStreakInput): AccountStreak {
  const window = Math.max(1, input.windowDays ?? ACCOUNT_STREAK_WINDOW_DAYS);
  const bridged = input.bridged ?? new Map<string, "freeze" | "repair">();
  const cap = input.freezeCap ?? FREEZE_CAP_FREE;
  const processed = input.processedThrough ?? input.today;
  const states = new Map<string, AccountDayState>();
  const newFreezes: string[] = [];
  const newRepairs: string[] = [];
  let current = 0;
  let best = 0;
  let freezes = Math.min(cap, FREEZE_START);
  const bonusByDay = new Map<string, number>();
  for (const day of input.bonusFreezes ?? []) bonusByDay.set(day, (bonusByDay.get(day) ?? 0) + 1);
  const boughtByDay = new Map<string, number>();
  for (const day of input.boughtFreezes ?? []) boughtByDay.set(day, (boughtByDay.get(day) ?? 0) + 1);
  let bought = 0;
  const spendFreeze = () => {
    if (freezes > 0) freezes -= 1;
    else if (bought > 0) bought -= 1;
  };
  let lastRepair: string | null = null;
  // Quebra aberta à recuperação: o dia perdido e a sequência que ele derrubou.
  let pending: { missed: string; streak: number } | null = null;

  const credit = (day: string) => {
    current += 1;
    if (current % FREEZE_EVERY === 0) freezes = Math.min(cap, freezes + 1);
    if (pending && current >= REPAIR_DAYS) {
      // Recuperou: o dia perdido vira ponte e a sequência antiga volta somada.
      if (pending.missed > processed) newRepairs.push(pending.missed);
      states.set(pending.missed, "repaired");
      lastRepair = pending.missed;
      current += pending.streak;
      pending = null;
    }
    if (current > best) best = current;
    states.set(day, "credited");
  };

  for (let back = window - 1; back >= 0; back--) {
    const day = shiftDay(input.today, -back);
    const bonus = bonusByDay.get(day) ?? 0;
    if (bonus) freezes = Math.min(cap, freezes + bonus);
    bought += boughtByDay.get(day) ?? 0;
    if (input.credited.has(day)) {
      credit(day);
      continue;
    }
    if (day === input.today) {
      states.set(day, "open");
      continue;
    }
    if (!input.programmed(day)) {
      states.set(day, "rest");
      continue;
    }
    const recorded = bridged.get(day);
    if (recorded) {
      if (recorded === "freeze") spendFreeze();
      else lastRepair = day;
      states.set(day, recorded === "freeze" ? "frozen" : "repaired");
      continue;
    }
    if (day > processed && current > 0 && freezes + bought > 0) {
      spendFreeze();
      newFreezes.push(day);
      states.set(day, "frozen");
      continue;
    }
    // Quebra. Só uma quebra nova, de uma sequência que valia, longe da última recuperação, pode
    // ser recuperada; uma segunda quebra antes de recuperar perde a chance.
    const canRepair: boolean =
      day > processed &&
      current >= REPAIR_MIN_STREAK &&
      !pending &&
      (lastRepair === null || (lastRepair as string) < shiftDay(day, -REPAIR_GAP_DAYS));
    pending = canRepair ? { missed: day, streak: current } : null;
    current = 0;
    states.set(day, "missed");
  }

  // Os últimos 7 dias até hoje: numa segunda, a semana de calendário não mostraria história nenhuma.
  const week = Array.from({ length: 7 }, (_, index) => {
    const date = shiftDay(input.today, index - 6);
    return { date, state: states.get(date) ?? "rest" };
  });
  const open = pending as { missed: string; streak: number } | null;
  return {
    current,
    best,
    todayCredited: input.credited.has(input.today),
    week,
    yesterday: states.get(shiftDay(input.today, -1)) ?? "rest",
    freezesAvailable: freezes + bought,
    freezeCap: cap,
    recovery: open ? { missed: open.missed, done: current, needed: REPAIR_DAYS, streak: open.streak } : null,
    newFreezes,
    newRepairs,
  };
}
