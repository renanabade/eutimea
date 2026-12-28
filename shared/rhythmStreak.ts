// shared/rhythmStreak.ts: THE RHYTHM STREAK. Pure core, no D1 and no clock.
//
// The 2026-09-03 decision ("information, never a charge", no XP or leaderboard) was REPLACED on 2026-11-02 by the
// progression in docs/ARCHITECTURE.md §13: account streak, XP, levels, freeze and friends. This core is still valid
// for the COMPLETE DAY of the Rhythm, which becomes the "perfect day" of progression; the account streak will have
// its own rule (planned item, not the whole Rhythm). The properties below still hold for both.
//
// The whole rule:
//
//   • A day is SCHEDULED when there is at least one Rhythm item that falls on it (payload.dow) and already existed
//     on that day.
//   • A scheduled day COUNTS when ALL of its scheduled items are checked.
//   • A day with NO scheduled item is NEUTRAL: it neither counts nor breaks. It is passed over as if it did not
//     exist: whoever rests on Sunday loses nothing by resting on Sunday.
//   • TODAY never breaks it. It is still open: the streak is computed up to yesterday and gains +1 when the day
//     closes. Without this, opening the app in the morning would show the streak at zero every day, which is
//     exactly the nagging look this product does not have.
//
// Two properties that are not a detail, they are the product:
//
//   1. NO DAY BEFORE THE ITEM EXISTED IS HELD AGAINST ANYONE (`since`). Without this, adding a new habit today
//      would make the app look back, decide you "missed" it over the last months and kill the streak: punishing the
//      person for wanting to improve the routine. That is the opposite of the product.
//   2. The computation is DETERMINISTIC and does not use the client clock. The caller says which day is today,
//      using the account time zone; the past is rebuilt from the completion keys, which already carry the local
//      date on which the check was made.
//
// HONEST LIMIT: "scheduled" is read from the CURRENT rhythm configuration. Changing an item's days rewrites its
// past (`since` protects only the start, not edits). Keeping a configuration history would be a whole system; the
// decision was not to build it.

import { hitsDow } from "./engines";
import { sourceKey } from "./keys";
import { fromIso, isoDate, weekOccurrenceKey } from "./occurrence";

/** A Rhythm item, reduced to what the streak needs to know. */
export interface RhythmStreakSlot {
  itemId: string;
  /** `payload.dow`: list, legacy scalar, or absent = every day (same rule as hitsDow). */
  dow: unknown;
  /** Local 'YYYY-MM-DD' of the day the item came to exist. Absent = always existed. */
  since?: string | null;
}

export interface RhythmStreak {
  /** Days in the current streak (computed up to yesterday; today joins when it closes). */
  current: number;
  /** The best streak within the scanned window. */
  best: number;
  /** Today, for the discreet line in the popover. No scoreboard. */
  today: { programmed: number; done: number };
}

export type RhythmDayState = "rest" | "future" | "complete" | "partial" | "open";
export interface RhythmDayProgress {
  date: string;
  state: RhythmDayState;
  programmed: number;
  done: number;
}

export function rhythmDayProgress(
  sourceId: string,
  slots: RhythmStreakSlot[],
  doneKeys: ReadonlySet<string>,
  date: string,
  today: string,
): RhythmDayProgress {
  const day = fromIso(date);
  const programmed = slots.filter((slot) => (!slot.since || slot.since <= date) && hitsDow(slot.dow, day.getDay()));
  if (date > today) return { date, state: "future", programmed: programmed.length, done: 0 };
  if (!programmed.length) return { date, state: "rest", programmed: 0, done: 0 };
  const occurrence = weekOccurrenceKey(day, day.getDay());
  const done = programmed.filter((slot) => doneKeys.has(sourceKey(sourceId, occurrence, slot.itemId))).length;
  const state: RhythmDayState = done === programmed.length ? "complete" : done > 0 ? "partial" : "open";
  return { date, state, programmed: programmed.length, done };
}

export interface RhythmProgress extends RhythmStreak {
  consideredSince: string;
  days: RhythmDayProgress[];
}

/**
 * Scan ceiling. Two years: covers any realistic streak and keeps the query cheap and predictable. A streak older
 * than that appears truncated, and that is fine.
 */
export const RHYTHM_STREAK_WINDOW_DAYS = 730;

export interface RhythmStreakInput {
  sourceId: string;
  slots: RhythmStreakSlot[];
  /** The checked `source_key`s of this source (the caller already filtered by user_id / access). */
  doneKeys: ReadonlySet<string>;
  /** Today's 'YYYY-MM-DD' IN THE ACCOUNT TIME ZONE. Never derived in here, on purpose. */
  today: string;
  windowDays?: number;
}

export function computeRhythmProgress(input: RhythmStreakInput): RhythmProgress {
  const { sourceId, slots, doneKeys } = input;
  const janela = Math.max(1, input.windowDays ?? RHYTHM_STREAK_WINDOW_DAYS);
  const hoje = fromIso(input.today);

  let sequencia = 0;
  let melhor = 0;
  const hojeConta = { programmed: 0, done: 0 };
  const days: RhythmDayProgress[] = [];

  // from oldest to newest: the streak is a run that only breaks on a FAILED day.
  for (let atras = janela - 1; atras >= 0; atras--) {
    const dia = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() - atras, 12, 0, 0, 0);
    const iso = isoDate(dia);
    const dow = dia.getDay();
    const ehHoje = atras === 0;

    const dayProgress = rhythmDayProgress(sourceId, slots, doneKeys, iso, input.today);
    days.push(dayProgress);
    const programados = slots.filter((s) => (!s.since || s.since <= iso) && hitsDow(s.dow, dow));
    // day with nothing scheduled: NEUTRAL. `continue` without touching the streak is what makes a rest Sunday be
    // passed over instead of becoming a miss.
    if (programados.length === 0) continue;

    const ocorrencia = weekOccurrenceKey(dia, dow);
    const feitos = programados.filter((s) => doneKeys.has(sourceKey(sourceId, ocorrencia, s.itemId))).length;
    if (ehHoje) {
      hojeConta.programmed = programados.length;
      hojeConta.done = feitos;
    }

    if (feitos === programados.length) {
      sequencia += 1;
      if (sequencia > melhor) melhor = sequencia;
      continue;
    }
    // today is still open: it does not count and does NOT break (the streak stays at yesterday's).
    if (ehHoje) continue;
    sequencia = 0;
  }

  return { current: sequencia, best: melhor, today: hojeConta, consideredSince: days[0]!.date, days };
}

export function computeRhythmStreak(input: RhythmStreakInput): RhythmStreak {
  const { current, best, today } = computeRhythmProgress(input);
  return { current, best, today };
}
