// shared/workoutLog.ts: the gym workout RECORD: weight × reps PER SET.
//
// WHY THIS FILE EXISTS (an argument of STRUCTURE, not optimization):
//   1. What was DONE was never recorded. There was only the PRESCRIPTION (repMin/repMax) and ONE load per (day,
//      exercise), a free string in item_flags. With a single value per day, drop sets, pyramids and ramps (weight
//      changing between sets) are impossible to record: people who really train note weight × reps of EVERY set.
//      The prescription is the plan; the log is what happened.
//   2. `lastEntryLog` returns ONE point (the last load) and scans the WHOLE flags Map per exercise: O(N×F). The
//      data for ALL dates is already on the client; what was missing was an index. Here there is ONE single pass
//      (O(F+D)) returning the HISTORICAL SERIES, not the point.
//
// HOW IT STORES (no migration, no new key): the `load` and `reps` flags go on the SET key that already exists:
// `setKey(srcId, occ, sessionId, exId, n)` (itemKey `sessionId:exId:sN`). item_flags is ANOTHER table, with ANOTHER
// fetch: `completedDates` (shared/workout.ts) iterates completion_log doneKeys and ignores every itemKey with ":",
// so a set flag NEVER advances the rotation. INVARIANT (documented in tests/workoutLog.test.ts, because the
// breaking vector is someone "optimizing" that filter later): if `completedDates` stops ignoring itemKey with ":",
// checking ONE set starts advancing the whole cycle.
//
// BACKWARD COMPATIBILITY (CONTRACTS §4: history is never erased): the old load lives in `loadKey`
// (`sessionId:exId`, without `:sN`) and is still READ; nothing rewrites or deletes it. PRECEDENCE: if the day has
// ANY per-set record, it is read per set only; otherwise the legacy load synthesizes the sets, WITHOUT reps (the
// old format never had reps: none are invented).
//
// VERBATIM: load and reps are STRINGS exactly as the person typed ("102,5" in pt/fr/it/de). Nothing here compares
// numbers, rounds or sums: summing kg×reps would be tonnage, that is, a score.

import { parseKey } from "./keys";

/** A set of an exercise on a day. `load`/`reps` are what the person typed (verbatim). */
export interface SetLog {
  n: number; // set index (0-based), the same as in setKey
  load?: string;
  reps?: string;
  done: boolean; // checked in completion_log
}

/** One DAY of an exercise. `legacy` = sets synthesized from the old load (no per-set record). */
export interface DayLog {
  occ: string;
  sets: SetLog[]; // sorted by n
  /** load in the OLD format for that day, when it exists (never deleted, §4). */
  legacyLoad?: string;
  legacy: boolean;
}

/** exId → days from MOST RECENT to oldest. */
export type WorkoutLog = Map<string, DayLog[]>;

const SET_SUFFIX = /^s(\d+)$/;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

interface Acc {
  perSet: Map<number, { load?: string; reps?: string }>;
  done: Set<number>;
  legacyLoad?: string;
}

/**
 * Splits the itemKey of a key of this session: `sessionId:exId:sN` → { exId, n }, or `sessionId:exId` (old format)
 * → { exId, n: null }. `null` when the key is not from this session. Cuts from the RIGHT: the `:sN` suffix decides,
 * so a strange exId does not fool the parser.
 */
function splitItemKey(itemKey: string, sessionId: string): { exId: string; n: number | null } | null {
  const head = sessionId + ":";
  if (!itemKey.startsWith(head)) return null;
  const rest = itemKey.slice(head.length);
  if (!rest) return null;
  const cut = rest.lastIndexOf(":");
  if (cut > 0) {
    const m = SET_SUFFIX.exec(rest.slice(cut + 1));
    if (m) return { exId: rest.slice(0, cut), n: Number(m[1]) };
  }
  return { exId: rest, n: null };
}

/**
 * The record index of ONE session: exId → days → sets. ONE pass over the flags and ONE over the done-keys (O(F+D)
 * for the whole plan, not per exercise), reading BOTH formats.
 */
export function buildWorkoutLog(
  sourceId: string,
  sessionId: string,
  flags: Map<string, Map<string, string | null>> | undefined,
  doneKeys: Set<string>,
): WorkoutLog {
  const acc = new Map<string, Map<string, Acc>>();
  const bucket = (exId: string, occ: string): Acc => {
    let byOcc = acc.get(exId);
    if (!byOcc) acc.set(exId, (byOcc = new Map()));
    let b = byOcc.get(occ);
    if (!b) byOcc.set(occ, (b = { perSet: new Map(), done: new Set() }));
    return b;
  };
  /** sourceId + date + "is it from this session?": the common filter of both passes. */
  const locate = (key: string) => {
    let parsed;
    try {
      parsed = parseKey(key);
    } catch {
      return null;
    }
    if (parsed.sourceId !== sourceId) return null;
    if (!ISO.test(parsed.occurrenceKey)) return null;
    const split = splitItemKey(parsed.itemKey, sessionId);
    return split ? { occ: parsed.occurrenceKey, ...split } : null;
  };

  if (flags) {
    for (const [key, inner] of flags) {
      const at = locate(key);
      if (!at) continue;
      const load = inner.get("load")?.trim() || undefined;
      const reps = inner.get("reps")?.trim() || undefined;
      if (!load && !reps) continue;
      const b = bucket(at.exId, at.occ);
      if (at.n == null) {
        // OLD format: one load for the whole day. Never had reps; whatever comes along is ignored.
        if (load) b.legacyLoad = load;
      } else {
        b.perSet.set(at.n, { load, reps });
      }
    }
  }
  for (const key of doneKeys) {
    const at = locate(key);
    if (!at || at.n == null) continue; // SESSION/load key is not a checked set
    bucket(at.exId, at.occ).done.add(at.n);
  }

  const out: WorkoutLog = new Map();
  for (const [exId, byOcc] of acc) {
    const days: DayLog[] = [];
    for (const [occ, b] of byOcc) {
      const perSet = b.perSet.size > 0; // PRECEDENCE: per-set record rules the day
      const idx = new Set<number>(b.done);
      if (perSet) for (const n of b.perSet.keys()) idx.add(n);
      else if (b.legacyLoad && idx.size === 0) idx.add(0); // legacy load without a checked set: 1 row
      if (idx.size === 0) continue;
      const sets = [...idx]
        .sort((x, y) => x - y)
        .map<SetLog>((n) =>
          perSet ? { n, ...b.perSet.get(n), done: b.done.has(n) } : { n, load: b.legacyLoad, done: b.done.has(n) },
        );
      days.push({ occ, sets, legacyLoad: b.legacyLoad, legacy: !perSet && !!b.legacyLoad });
    }
    days.sort((a, z) => z.occ.localeCompare(a.occ)); // most recent first
    out.set(exId, days);
  }
  return out;
}

/** Day `occ` of an exercise (what is recorded today, for example). */
export function dayLog(log: WorkoutLog, exId: string, occ: string): DayLog | undefined {
  return log.get(exId)?.find((d) => d.occ === occ);
}

/** The last days BEFORE `occ` (most recent first): the exercise's "before". Never includes today. */
export function daysBefore(log: WorkoutLog, exId: string, occ: string, limit = 5): DayLog[] {
  const days = log.get(exId);
  if (!days) return [];
  const out: DayLog[] = [];
  for (const d of days) {
    if (d.occ >= occ) continue;
    out.push(d);
    if (out.length >= limit) break;
  }
  return out;
}

/** A set as text: "57×8" · load only "57" · reps only "×8" · done and no number "✓". */
export function formatSet(s: SetLog): string {
  if (s.load && s.reps) return `${s.load}×${s.reps}`;
  if (s.load) return s.load;
  if (s.reps) return `×${s.reps}`;
  return s.done ? "✓" : "";
}

/** The day as text: "57×8 · 57×8 · 55×7". No sum, no average, no comparison: only what was done. */
export function formatSets(day: DayLog): string {
  return day.sets.map(formatSet).filter(Boolean).join(" · ");
}

/**
 * The GHOST of a set (placeholder, never defaultValue: nothing is saved without an explicit act): the value at the
 * SAME index on the last recorded day; if that day had fewer sets, its last one. TODAY's legacy load takes
 * precedence (it is the day's own value, just in the old format). Without history, falls back to the exercise
 * prescription (which is the user's, not an app guess).
 */
export function setSuggestion(
  log: WorkoutLog,
  exId: string,
  occToday: string,
  n: number,
  fallback?: { load?: number | string; repMin?: number; repMax?: number },
): { load?: string; reps?: string } {
  const prev = daysBefore(log, exId, occToday, 1)[0];
  const ref = prev ? (prev.sets.find((s) => s.n === n) ?? prev.sets[prev.sets.length - 1]) : undefined;
  const legacyToday = dayLog(log, exId, occToday)?.legacyLoad;
  const fbLoad = fallback?.load != null && String(fallback.load).trim() ? String(fallback.load) : undefined;
  const fbReps = fallback?.repMax ?? fallback?.repMin;
  return {
    load: legacyToday ?? ref?.load ?? fbLoad,
    reps: ref?.reps ?? (fbReps != null ? String(fbReps) : undefined),
  };
}
