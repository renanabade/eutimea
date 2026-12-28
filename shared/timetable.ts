// shared/timetable.ts — leitura canônica de GRADE: horários fixos pertencentes a uma fonte.
//
// Por que na CONFIG da fonte e não em item: aula não é atividade a marcar, é o esqueleto do
// semestre/semana. Vira item e o Hoje ganharia caixinhas que ninguém pediu — placar por presença,
// exatamente o que a alma do app recusa. Grade é INFORMAÇÃO: aparece, diz a hora e o detalhe, e
// pronto. A estrutura continua na config; strings pessoais vão para o mapa cifrado da fonte antes
// de chegar ao D1.
//
// A hora é guardada CANÔNICA em 24h ("HH:MM"); quem exibe formata pela preferência da conta
// (`hour_cycle`), do mesmo jeito que a Agenda. Sala/professor são texto da pessoa — nunca
// passam por i18n (CONTRACTS §8).
//
// O período de cada aula sai de `momentOfTime` (shared/engines.ts): a MESMA régua da Agenda e
// do ritmo. Uma segunda régua aqui faria a mesma aula cair de tarde na grade e de noite no Hoje.

import { momentOfTime, rhythmTime, type Moment } from "./engines";

export interface ClassSlot {
  id: string;
  discipline: string; // key da matéria em config.disciplines ("" = sem matéria)
  weekday: number; // 0=dom … 6=sáb
  start: string; // "HH:MM"
  end: string; // "HH:MM" — "" quando a pessoa não quis marcar o fim
  room: string; // sala/prédio/professor: texto do usuário
}

/** Slot genérico de grade. `label` e `detail` são dados da pessoa; o vínculo opcional com
 * disciplina existe só para o adaptador legado do Estudos. */
export interface TimetableSlot {
  id: string;
  weekday: number;
  /** Dia dentro do ciclo, contando a partir da segunda-feira. Ausente nas grades semanais antigas. */
  cycle_day?: number;
  start: string;
  end: string;
  label: string;
  detail: string;
  discipline?: string;
}

/** Durações suportadas pela Grade. 7 mantém o formato antigo; as demais repetem o ciclo inteiro. */
export const TIMETABLE_CYCLE_OPTIONS = [7, 14, 21, 28] as const;
export const DEFAULT_TIMETABLE_CYCLE_DAYS = 7;
export type TimetableCycleDays = (typeof TIMETABLE_CYCLE_OPTIONS)[number];

/** Teto de sanidade: uma grade de semestre não passa disso, e evita config gigante. */
export const MAX_CLASS_SLOTS = 80;
export const MAX_TIMETABLE_SLOTS = MAX_CLASS_SLOTS;

const isWeekday = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 6;
const isCycleDay = (v: unknown, days: number): v is number =>
  Number.isInteger(v) && (v as number) >= 0 && (v as number) < days;

export function timetableCycleDays(config: Record<string, unknown>): TimetableCycleDays {
  const value = config.timetable_cycle_days;
  return (TIMETABLE_CYCLE_OPTIONS as readonly number[]).includes(value as number)
    ? (value as TimetableCycleDays)
    : DEFAULT_TIMETABLE_CYCLE_DAYS;
}

export function timetableCycleAnchor(config: Record<string, unknown>): string | null {
  const value = config.timetable_cycle_anchor;
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

/** Segunda-feira é o dia 0 do ciclo; o `weekday` continua 0=dom…6=sáb por compatibilidade. */
export const cycleDayFromWeekday = (weekday: number) => (weekday + 6) % 7;
export const weekdayFromCycleDay = (cycleDay: number) => (cycleDay + 1) % 7;
export const timetableSlotCycleDay = (slot: TimetableSlot) => slot.cycle_day ?? cycleDayFromWeekday(slot.weekday);

/** Lê a grade sem quebrar fonte criada antes dela. Linha inválida é descartada, não corrige. */
export function readClasses(config: Record<string, unknown>): ClassSlot[] {
  const raw = config.classes;
  if (!Array.isArray(raw)) return [];
  const out: ClassSlot[] = [];
  for (const c of raw) {
    if (!c || typeof c !== "object") continue;
    const o = c as Record<string, unknown>;
    const start = rhythmTime(o.start);
    if (!start || !isWeekday(o.weekday) || typeof o.id !== "string" || !o.id) continue;
    const end = rhythmTime(o.end);
    out.push({
      id: o.id,
      discipline: typeof o.discipline === "string" ? o.discipline : "",
      weekday: o.weekday,
      start,
      // fim antes do começo é dado quebrado: guarda o começo e ignora o fim, sem "consertar"
      // a hora da pessoa inventando duração.
      end: end && end > start ? end : "",
      room: typeof o.room === "string" ? o.room.trim().slice(0, 80) : "",
    });
    if (out.length >= MAX_CLASS_SLOTS) break;
  }
  return out;
}

/** Leitura única das grades novas e da grade legada de Estudos. O legado não é duplicado:
 * ele é adaptado na borda até a próxima edição especializada da própria fonte. */
export function readTimetable(config: Record<string, unknown>): TimetableSlot[] {
  const raw = Array.isArray(config.timetable) ? config.timetable : config.classes;
  if (!Array.isArray(raw)) return [];
  const cycleDays = timetableCycleDays(config);
  const disciplines = new Map<string, string>();
  if (Array.isArray(config.disciplines)) {
    for (const value of config.disciplines) {
      if (!value || typeof value !== "object") continue;
      const row = value as Record<string, unknown>;
      if (typeof row.key === "string" && typeof row.label === "string") disciplines.set(row.key, row.label);
    }
  }
  const out: TimetableSlot[] = [];
  for (const value of raw) {
    if (!value || typeof value !== "object") continue;
    const row = value as Record<string, unknown>;
    const start = rhythmTime(row.start);
    const hasCycleDay = row.cycle_day !== undefined;
    const cycleDay = hasCycleDay && isCycleDay(row.cycle_day, cycleDays) ? row.cycle_day : undefined;
    const weekday = isWeekday(row.weekday)
      ? row.weekday
      : cycleDay !== undefined
        ? weekdayFromCycleDay(cycleDay)
        : null;
    if (!start || weekday === null || (hasCycleDay && cycleDay === undefined) || typeof row.id !== "string" || !row.id)
      continue;
    const end = rhythmTime(row.end);
    const discipline = typeof row.discipline === "string" ? row.discipline : undefined;
    const label =
      typeof row.label === "string" && row.label.trim()
        ? row.label.trim().slice(0, 120)
        : discipline
          ? (disciplines.get(discipline) ?? discipline)
          : "";
    if (!label) continue;
    const detailValue = typeof row.detail === "string" ? row.detail : typeof row.room === "string" ? row.room : "";
    out.push({
      id: row.id,
      weekday,
      ...(cycleDay !== undefined ? { cycle_day: cycleDay } : {}),
      start,
      end: end && end > start ? end : "",
      label,
      detail: detailValue.trim().slice(0, 120),
      ...(discipline ? { discipline } : {}),
    });
    if (out.length >= MAX_TIMETABLE_SLOTS) break;
  }
  return out;
}
export function timetableOnWeekday(slots: TimetableSlot[], weekday: number): TimetableSlot[] {
  return [...slots]
    .filter((slot) => slot.weekday === weekday)
    .sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end) || a.label.localeCompare(b.label));
}
export function timetableOnCycleDay(slots: TimetableSlot[], cycleDay: number): TimetableSlot[] {
  return [...slots]
    .filter((slot) => timetableSlotCycleDay(slot) === cycleDay)
    .sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end) || a.label.localeCompare(b.label));
}

function localNoon(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12);
}

function isoNoon(iso: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Lê uma data concreta respeitando o início persistido do ciclo quinzenal. */
export function timetableOnDate(slots: TimetableSlot[], date: Date, config: Record<string, unknown>): TimetableSlot[] {
  const cycleDays = timetableCycleDays(config);
  if (cycleDays === 7) return timetableOnWeekday(slots, date.getDay());
  const anchor = timetableCycleAnchor(config);
  const anchorDate = anchor ? isoNoon(anchor) : null;
  if (!anchorDate) return timetableOnCycleDay(slots, cycleDayFromWeekday(date.getDay()));
  const diff = Math.round((localNoon(date).getTime() - anchorDate.getTime()) / 86_400_000);
  const cycleDay = ((diff % cycleDays) + cycleDays) % cycleDays;
  return timetableOnCycleDay(slots, cycleDay);
}

/** Ordem de leitura de uma coluna do dia: pela hora de começo, depois pelo fim. */
export function sortSlots(slots: ClassSlot[]): ClassSlot[] {
  return [...slots].sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
}

/** As aulas de um dia da semana, em ordem de hora. */
export function classesOnWeekday(slots: ClassSlot[], weekday: number): ClassSlot[] {
  return sortSlots(slots.filter((s) => s.weekday === weekday));
}

/** As aulas de uma célula da grade (dia × período), em ordem de hora. */
export function classesInCell(slots: ClassSlot[], weekday: number, moment: Moment): ClassSlot[] {
  return classesOnWeekday(slots, weekday).filter((s) => momentOfTime(s.start) === moment);
}

// A ordem das colunas (começo de semana da conta) vem de `weekdayOrderFrom`
// (src/features/calendar/weekStart.ts) — a mesma que o Calendário usa. Duas réguas de semana
// dariam grade começando na segunda e calendário no domingo na mesma conta.

/** A ordem dos períodos na grade. Quem desenha esconde o período sem nenhuma aula. */
export const TIMETABLE_MOMENTS: Moment[] = ["manha", "tarde", "noite"];

/** A grade editável mantém os três períodos como portas de criação. Na leitura compartilhada,
 * períodos sem aula continuam quietos para não transformar informação em espaço vazio. */
export function classMomentsForGrid(slots: ClassSlot[], editable: boolean): Moment[] {
  if (editable || slots.length === 0) return [...TIMETABLE_MOMENTS];
  return TIMETABLE_MOMENTS.filter((moment) => slots.some((slot) => momentOfTime(slot.start) === moment));
}
