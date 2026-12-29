// shared/workout.ts: engine of the `workout` source (Gym / workouts).
//
// Two MODES, the user's choice in config.mode (ARCHITECTURE §5):
//   • "sequence": A→B→C→…→A rotation that advances ON EACH COMPLETED SESSION, NOT by date. Missing a day does not
//     disrupt the order: the "next" is always the one following in the cycle. Index of the next = (number of
//     sessions completed BEFORE the date) mod N, DERIVED from completion_log (mirror, CONTRACTS §1/§4), with no
//     parallel mutable cursor.
//   • "fixed": each workout pinned to weekdays (payload.dow 0=Sun..6=Sat). The day shows the workout(s) of that
//     weekday; none match = rest.
//
// Both check by DATE key (`date` granularity): a "session" is "I trained on such a day". Letters (A, B, C…) derive
// from the item's POSITION: the number of workouts is free (AB, ABC, ABCDE…).

import type { Source, SourceItem } from "./types";
import { isoDate } from "./occurrence";
import { pausedOn } from "./routinePause";
import { sourceKey, parseKey } from "./keys";

export type WorkoutMode = "fixed" | "sequence";

/** Source mode; sequence is the default (rotation by completion). */
export function workoutMode(source: Source): WorkoutMode {
  return source.config.mode === "fixed" ? "fixed" : "sequence";
}

/**
 * Rest timer on? SIMPLE opt-out through the SOURCE config: `config.rest_timer === false` turns off the countdown
 * that appears when checking a set. Absent (or any other value) = on (the default). Pure read: there is no new
 * config UI; the owner edits the config if/when they want to turn it off.
 */
export function restTimerEnabled(source: Source): boolean {
  return source.config.rest_timer !== false;
}

/** Seconds → "m:ss" (rest counter; same m:ss style as pacePerKm). Clamps negatives to 0. */
export function mmss(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

const visibleWorkouts = (items: SourceItem[]) => items.filter((i) => !i.hidden).sort((a, b) => a.position - b.position);

/** Workout letter by position (0→A, 1→B…). payload.label overrides. Above Z, a number. */
export function workoutLetter(item: SourceItem | undefined, index: number): string {
  const custom = item?.payload?.label;
  if (typeof custom === "string" && custom.trim()) return custom.trim();
  return index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
}

/** Weekdays (0=Sun..6=Sat) of a workout in fixed mode. */
export function workoutDows(item: SourceItem): number[] {
  const raw = item.payload?.dow;
  const arr = Array.isArray(raw) ? raw : typeof raw === "number" ? [raw] : [];
  return arr.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
}

/**
 * Dates (ISO) on which this source had the SESSION completed, derived from the set of done-keys. COUNTS ONLY
 * session keys: itemKey = session id, WITHOUT `:`. Individual set keys (composite itemKey `sessionId:exId:sN`,
 * introduced with exercises) do NOT count, otherwise checking a single set would inject the date into the counter
 * and the `sequence` rotation would advance without the session being finished. Existing session keys never have
 * `:`, so the filter is backward compatible.
 */
function completedDates(sourceId: string, doneKeys: Set<string>): Set<string> {
  const dates = new Set<string>();
  for (const k of doneKeys) {
    let parsed;
    try {
      parsed = parseKey(k);
    } catch {
      continue; // key in an unexpected format: ignore
    }
    if (parsed.sourceId !== sourceId) continue;
    if (parsed.itemKey.includes(":")) continue; // set key, not session key: does not advance the cycle
    if (/^\d{4}-\d{2}-\d{2}$/.test(parsed.occurrenceKey)) dates.add(parsed.occurrenceKey);
  }
  return dates;
}

/** Key of ONE set (`sessionId:exId:sN`), not of the session. A checked set is not a completed workout. */
export function isWorkoutSetKey(key: string): boolean {
  try {
    return parseKey(key).itemKey.includes(":");
  } catch {
    return false;
  }
}

/** Completed sessions (date + session), without the set keys. */
function completedSessions(sourceId: string, doneKeys: Set<string>): { date: string; item: string }[] {
  const out: { date: string; item: string }[] = [];
  for (const k of doneKeys) {
    let parsed;
    try {
      parsed = parseKey(k);
    } catch {
      continue;
    }
    if (parsed.sourceId !== sourceId || parsed.itemKey.includes(":")) continue;
    if (/^\d{4}-\d{2}-\d{2}$/.test(parsed.occurrenceKey))
      out.push({ date: parsed.occurrenceKey, item: parsed.itemKey });
  }
  return out;
}

/**
 * Rotation training days (0=Sun..6=Sat), `null` = every day (#90 C1). Only applies in sequence mode: the A→B→C
 * order still advances per completed session; on other days Today does not ask for a workout.
 */
export function workoutTrainingDays(source: Source): number[] | null {
  const raw = source.config.training_days;
  if (!Array.isArray(raw)) return null;
  const days = [...new Set(raw.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6))].sort();
  return days.length > 0 && days.length < 7 ? days : null;
}

/** Number of sessions (completed dates) BEFORE `date`: the rotation pointer in sequence mode. */
export function completedSessionsBefore(sourceId: string, doneKeys: Set<string>, date: Date): number {
  const today = isoDate(date);
  let n = 0;
  for (const d of completedDates(sourceId, doneKeys)) if (d < today) n++;
  return n;
}

export interface WorkoutRotationAnchor {
  date: string;
  item_id: string;
  /**
   * If the day already had a completed session when the person redefined the cycle, it belongs to the previous
   * state and must not immediately advance the new starting point.
   */
  completed_on_date: boolean;
  /**
   * Present on the "one more workout today" anchors (#90 C2): the sessions already done that day. From this anchor
   * on, the cycle advances per completed SESSION, not per day, and two on the same day count as two. Anchors
   * without the field follow the per-day rule, so existing history does not shift.
   */
  done_items?: string[];
}

function rotationAnchor(source: Source): WorkoutRotationAnchor | null {
  const raw = source.config.rotation_anchor;
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value.date)) return null;
  if (typeof value.item_id !== "string" || !value.item_id) return null;
  const done = Array.isArray(value.done_items)
    ? value.done_items.filter((id): id is string => typeof id === "string")
    : null;
  return {
    date: value.date,
    item_id: value.item_id,
    completed_on_date: value.completed_on_date === true,
    ...(done ? { done_items: done } : {}),
  };
}

/** Narrow snapshot used by the "make current" button. Creates no completion and rewrites no history. */
export function makeWorkoutRotationAnchor(
  sourceId: string,
  doneKeys: Set<string>,
  date: Date,
  itemId: string,
): WorkoutRotationAnchor {
  const iso = isoDate(date);
  return { date: iso, item_id: itemId, completed_on_date: completedDates(sourceId, doneKeys).has(iso) };
}

/**
 * "One more workout today" (#90 C2): the next session becomes the current one today, and those already done that
 * day are recorded on the anchor so the following one counts per session. Creates no completion.
 */
export function makeSameDaySessionAnchor(
  sourceId: string,
  doneKeys: Set<string>,
  date: Date,
  itemId: string,
): WorkoutRotationAnchor {
  const iso = isoDate(date);
  const doneToday = completedSessions(sourceId, doneKeys)
    .filter((s) => s.date === iso)
    .map((s) => s.item);
  return { date: iso, item_id: itemId, completed_on_date: doneToday.length > 0, done_items: [...new Set(doneToday)] };
}

/**
 * Current index of the cycle in sequence mode. Without an anchor, it preserves exactly the historical rule. A valid
 * anchor makes the chosen session the current one on that day and counts only new completions from there on;
 * retroactively checking older days does not shift the redefined cycle again.
 */
export function workoutSequenceIndex(source: Source, items: SourceItem[], doneKeys: Set<string>, date: Date): number {
  const vis = visibleWorkouts(items);
  if (vis.length === 0) return 0;
  const legacy = completedSessionsBefore(source.id, doneKeys, date) % vis.length;
  const anchor = rotationAnchor(source);
  const target = isoDate(date);
  if (!anchor || target < anchor.date) return legacy;
  const anchorIndex = vis.findIndex((item) => item.id === anchor.item_id);
  if (anchorIndex < 0) return legacy;

  if (anchor.done_items) {
    // Per session: on the anchor day, only those not already done; after it, all. Those of the queried day itself
    // do not advance (the day shows the current session, done or not).
    let advances = 0;
    for (const session of completedSessions(source.id, doneKeys)) {
      if (session.date >= target) continue;
      if (session.date > anchor.date || (session.date === anchor.date && !anchor.done_items.includes(session.item)))
        advances++;
    }
    return (anchorIndex + advances) % vis.length;
  }
  const completed = completedDates(source.id, doneKeys);
  let advances = target > anchor.date && completed.has(anchor.date) && !anchor.completed_on_date ? 1 : 0;
  for (const day of completed) if (day > anchor.date && day < target) advances++;
  return (anchorIndex + advances) % vis.length;
}

export interface WorkoutLine {
  item: SourceItem;
  index: number; // position in the rotation (0-based) → letter
  letter: string; // "A", "B"…
  source_key: string; // completion key (date granularity)
  done: boolean;
}

/**
 * Workout(s) of ONE workout source for `date`, already with key + state:
 *   • sequence → ALWAYS 1 (the next in the rotation); checking advances the cycle the next day.
 *   • fixed → the workouts whose dow matches the day; empty = rest.
 */
export function workoutForDate(source: Source, items: SourceItem[], doneKeys: Set<string>, date: Date): WorkoutLine[] {
  if (source.hidden || pausedOn(source, isoDate(date))) return [];
  const vis = visibleWorkouts(items);
  if (vis.length === 0) return [];
  const occ = isoDate(date);

  const lineFor = (it: SourceItem, index: number): WorkoutLine => {
    const key = sourceKey(source.id, occ, it.id);
    return { item: it, index, letter: workoutLetter(it, index), source_key: key, done: doneKeys.has(key) };
  };

  if (workoutMode(source) === "fixed") {
    const dow = date.getDay();
    return vis.filter((it) => workoutDows(it).includes(dow)).map((it) => lineFor(it, vis.indexOf(it)));
  }

  // sequence: the next in the rotation; outside training days, it only appears if already done (#90 C1)
  const index = workoutSequenceIndex(source, items, doneKeys, date);
  const line = lineFor(vis[index]!, index);
  const days = workoutTrainingDays(source);
  if (days && !days.includes(date.getDay()) && !line.done) return [];
  return [line];
}

// EXERCISES INSIDE A SESSION (Phase B, expert level). They live in the session payload (`payload.entries[]`,
// additive: no new table/column). Each checked set is its OWN completion key with composite itemKey
// `sessionId:exId:sN` (does not count as the "session of the day": see completedDates). The load goes to item_flags
// (a value, not a completion). Progress is DERIVED.

/** An exercise of a session (user data, verbatim, §8). `id` is STABLE (base of the itemKey). */
export interface WorkoutEntry {
  id: string;
  order?: number;
  name: string;
  target?: string;
  sets: number;
  repMin?: number;
  repMax?: number;
  restSec?: number;
  rir?: number;
  load?: number;
  unit?: string;
  cue?: string;
  alt?: string;
}

/** Reads a session's exercises (payload.entries), sorted and sanitized. Tolerant of garbage. */
export function sessionEntries(item: SourceItem): WorkoutEntry[] {
  const raw = (item.payload as { entries?: unknown }).entries;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (e): e is WorkoutEntry =>
        !!e &&
        typeof e === "object" &&
        typeof (e as WorkoutEntry).id === "string" &&
        typeof (e as WorkoutEntry).name === "string",
    )
    .map((e, i) => ({
      ...e,
      sets: Math.max(1, Math.min(12, Math.round(Number(e.sets) || 1))),
      order: typeof e.order === "number" ? e.order : i,
    }))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

/** Completion key of ONE set. Composite itemKey `sessionId:exId:sN` (uses `:`, never `|`). */
export function setKey(sourceId: string, occ: string, sessionId: string, exId: string, setIndex: number): string {
  return sourceKey(sourceId, occ, `${sessionId}:${exId}:s${setIndex}`);
}

/** source_key of the LOAD of an exercise on a day (used with item_flags, "load" flag). No `:sN`. */
export function loadKey(sourceId: string, occ: string, sessionId: string, exId: string): string {
  return sourceKey(sourceId, occ, `${sessionId}:${exId}`);
}

/** Checked sets of ONE exercise on the day (to know whether the card is "complete"). */
export function entryDoneCount(
  sourceId: string,
  occ: string,
  sessionId: string,
  entry: WorkoutEntry,
  doneKeys: Set<string>,
): number {
  let n = 0;
  for (let j = 0; j < entry.sets; j++) if (doneKeys.has(setKey(sourceId, occ, sessionId, entry.id, j))) n++;
  return n;
}

/** DERIVED X/Y progress of a session on a day: Y = Σ sets; X = checked sets. Never a score. */
export function sessionProgress(
  sourceId: string,
  occ: string,
  sessionId: string,
  entries: WorkoutEntry[],
  doneKeys: Set<string>,
): { done: number; total: number } {
  let done = 0,
    total = 0;
  for (const e of entries) {
    total += e.sets;
    done += entryDoneCount(sourceId, occ, sessionId, e, doneKeys);
  }
  return { done, total };
}

/**
 * "Last time": the PREVIOUS occurrence (date < occToday) in which THIS exercise had a LOAD recorded: the load
 * (item_flags, "load" flag, the SAME one the session writes via loadKey) and how many sets were done that day
 * (derived from completion_log, mirror, §1). It is INFORMATION, never a target: no arrow, no "beat yourself", no
 * progress color. `null` when there never was a load (then the card whispers nothing). `reps` stays OPTIONAL, ready
 * for when/if reps per set start being recorded (today the app does not record reps per occurrence → the whisper
 * shows only the load).
 */
export interface LastEntryLog {
  occ: string;
  load: string;
  sets: number;
  reps?: string;
}
export function lastEntryLog(
  sourceId: string,
  occToday: string,
  sessionId: string,
  entry: WorkoutEntry,
  flags: Map<string, Map<string, string | null>> | undefined,
  doneKeys: Set<string>,
): LastEntryLog | null {
  if (!flags) return null;
  const wantItem = `${sessionId}:${entry.id}`; // itemKey of the LOAD (loadKey, without `:sN`)
  let best: { occ: string; load: string; reps?: string } | null = null;
  for (const [key, inner] of flags) {
    let parsed;
    try {
      parsed = parseKey(key);
    } catch {
      continue;
    }
    if (parsed.sourceId !== sourceId) continue;
    if (parsed.itemKey !== wantItem) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(parsed.occurrenceKey)) continue;
    if (parsed.occurrenceKey >= occToday) continue; // past only (today is not "last time")
    const load = inner.get("load");
    if (load == null || !load.trim()) continue;
    if (!best || parsed.occurrenceKey > best.occ) {
      best = { occ: parsed.occurrenceKey, load: load.trim(), reps: inner.get("reps")?.trim() || undefined };
    }
  }
  if (!best) return null;
  const sets = entryDoneCount(sourceId, best.occ, sessionId, entry, doneKeys);
  return { occ: best.occ, load: best.load, sets, reps: best.reps };
}

// GHOST SUGGESTIONS for an EMPTY gym session (autocomplete pattern: accept on top or ignore, nothing to delete,
// [[eutimea-empty-ghost]]). Picks an exercise family from the session words (title+focus). NEVER seeded: they only
// appear gray in the empty state and become a real entry on tap.
const EX_SUGGESTIONS: Record<string, Record<string, string[]>> = {
  pt: {
    push: ["Supino reto", "Desenvolvimento", "Elevação lateral", "Tríceps na polia"],
    pull: ["Puxada frontal", "Remada baixa", "Rosca direta", "Face pull"],
    legs: ["Agachamento", "Leg press", "Mesa flexora", "Panturrilha em pé"],
    upper: ["Supino reto", "Puxada frontal", "Desenvolvimento", "Rosca direta"],
    default: ["Supino reto", "Agachamento", "Puxada frontal", "Desenvolvimento"],
  },
  en: {
    push: ["Bench press", "Overhead press", "Lateral raise", "Triceps pushdown"],
    pull: ["Lat pulldown", "Seated row", "Barbell curl", "Face pull"],
    legs: ["Squat", "Leg press", "Leg curl", "Standing calf raise"],
    upper: ["Bench press", "Lat pulldown", "Overhead press", "Barbell curl"],
    default: ["Bench press", "Squat", "Lat pulldown", "Overhead press"],
  },
  es: {
    push: ["Press banca", "Press militar", "Elevación lateral", "Tríceps en polea"],
    pull: ["Jalón al pecho", "Remo sentado", "Curl con barra", "Face pull"],
    legs: ["Sentadilla", "Prensa", "Curl femoral", "Pantorrilla de pie"],
    upper: ["Press banca", "Jalón al pecho", "Press militar", "Curl con barra"],
    default: ["Press banca", "Sentadilla", "Jalón al pecho", "Press militar"],
  },
};

/**
 * Ghost suggestions for a gym session, only when the NAME/FOCUS the PERSON gave matches a known family
 * (push/pull/legs/upper). A session without a name, or with a name that does not match, gets NO recommendation: the
 * app never guesses an exercise into a blank (the person builds their own). This is the ghost autocomplete
 * answering what the user wrote, never an unsolicited prescription.
 */
export function suggestedExercises(
  item: { title: string; payload: Record<string, unknown> },
  locale: string | null | undefined,
): string[] {
  const focus = typeof item.payload.focus === "string" ? item.payload.focus : "";
  const hay = `${item.title} ${focus}`.trim().toLowerCase();
  if (!hay) return []; // session without name/focus → no recommendation
  const base = (locale ?? "en").slice(0, 2).toLowerCase();
  const pack = EX_SUGGESTIONS[base] ?? EX_SUGGESTIONS.en;
  const has = (...ws: string[]) => ws.some((w) => hay.includes(w));
  if (has("empurr", "push", "peito", "chest", "pecho", "ombro", "shoulder", "hombro", "tríceps", "triceps"))
    return pack.push;
  if (has("puxar", "pull", "costas", "back", "espalda", "bíceps", "biceps", "dorsal")) return pack.pull;
  if (has("perna", "leg", "pierna", "quadr", "quad", "glúteo", "gluteo", "inferior", "lower")) return pack.legs;
  if (has("superior", "upper")) return pack.upper;
  return []; // name given but no recognized family → nothing either (never a guessed "default")
}

/** Readable prescription "4 × 6–8" (or "4 × 8" when fixed). Data, not localized. */
export function prescription(e: WorkoutEntry): string {
  const reps =
    e.repMin != null && e.repMax != null && e.repMin !== e.repMax
      ? `${e.repMin}–${e.repMax}`
      : String(e.repMax ?? e.repMin ?? "");
  return reps ? `${e.sets} × ${reps}` : String(e.sets);
}

/** The whole rotation (order A,B,C…), for the source page to show the cycle and mark the next. */
export function workoutRotation(items: SourceItem[]): WorkoutLine[] {
  return visibleWorkouts(items).map((it, index) => ({
    item: it,
    index,
    letter: workoutLetter(it, index),
    source_key: "",
    done: false,
  }));
}

/** True if the workout source contributes any card to Today on the given date. */
export function workoutAppearsToday(source: Source, items: SourceItem[], doneKeys: Set<string>, date: Date): boolean {
  return workoutForDate(source, items, doneKeys, date).length > 0;
}

// GUIDED SETUP: "how do you train?" (modality → split).
//
// The user picks the MODALITY (gym / running / other). At the gym they pick the SPLIT. Each choice SEEDS the
// sessions (workout items) with sensible names and sets the config (sequence with N sessions, or fixed days). It
// all becomes editable DATA afterwards.
//
// The setup LABELS (the options) are CHROME → i18n on the client. The SEEDED NAMES of the sessions are DATA in the
// user's language (CONTRACTS §8): chosen here by locale at setup time and stored VERBATIM, never re-translated
// afterwards. Same pact as STARTER_POOL / DEFAULT_AREAS (shared/templates.ts).

/** Modality of the first setup screen. */
export type WorkoutModality = "gym" | "running" | "swimming" | "cycling" | "team" | "other";
/**
 * Gym split (2nd screen): a SINGLE LADDER by number of sessions, without duplication: the choice is "how many
 * sessions" (the letters). The FOCUS of each session (upper/push/legs…) is a suggested and EDITABLE NAME, not a
 * second family of choice. "free" = the person builds from scratch. (Before there were "upperlower" ≡ AB and "ppl"
 * ≡ ABC as separate families, a redundancy that paralyzed beginners; they became the AB and ABC rungs.)
 */
export type WorkoutDivision = "fullbody" | "ab" | "abc" | "abcd" | "abcde" | "free";
/** What the setup can seed: a rung of the gym ladder OR a simple modality. */
export type WorkoutSetupKind = WorkoutDivision | "running" | "swimming" | "cycling" | "team" | "other";

/** A seeded session (data in the user's language). `dow` is only used in fixed mode. */
export interface WorkoutSeedSession {
  title: string;
  focus?: string;
  dow?: number[];
}
export interface WorkoutSeed {
  mode: WorkoutMode;
  modality?: string;
  sessions: WorkoutSeedSession[];
}

/**
 * Modality (config.modality) per setup choice: decides the RECORD (gym=sets/load, running=distance/time/pace…). The
 * gym rungs are all "gym".
 */
const GYM_DIVISIONS = new Set<string>(["fullbody", "ab", "abc", "abcd", "abcde", "free"]);
export function setupModality(kind: WorkoutSetupKind): string {
  return GYM_DIVISIONS.has(kind) ? "gym" : kind; // running/swimming/cycling/team/other = itself
}

/** Modality of an existing source (config.modality); "gym" is the backward compatible default. */
export function sourceModality(source: Source): string {
  const m = source.config.modality;
  return typeof m === "string" && m ? m : "gym";
}

/**
 * Pace in min/km from distance (km) and time (min), derived, "m:ss /km". Running only: see speedKmH (cycling) and
 * pacePer100m (swimming): each modality reads effort in the right unit.
 */
export function pacePerKm(distKm: number, timeMin: number): string {
  if (!(distKm > 0) || !(timeMin > 0)) return "";
  const secPerKm = Math.round((timeMin * 60) / distKm);
  return `${Math.floor(secPerKm / 60)}:${String(secPerKm % 60).padStart(2, "0")}`;
}

/**
 * Speed in km/h from distance (km) and time (min), derived, 1 decimal formatted in the user's locale
 * (Intl/toLocaleString, e.g. "30.0" en / "30,0" pt-BR). Cycling shows THIS, never min/km: no cyclist reads pedaling
 * effort as pace (TR1).
 */
export function speedKmH(distKm: number, timeMin: number, locale?: string | null): string {
  if (!(distKm > 0) || !(timeMin > 0)) return "";
  const kmh = distKm / (timeMin / 60);
  return kmh.toLocaleString(locale ?? undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

/**
 * Pace per 100m from distance (m) and time (min), derived, "m:ss /100m". Swimming is measured in meters and the
 * pool reference pace is per 100m, not per km (TR2).
 */
export function pacePer100m(distM: number, timeMin: number): string {
  if (!(distM > 0) || !(timeMin > 0)) return "";
  const secPer100 = Math.round((timeMin * 60) / (distM / 100));
  return `${Math.floor(secPer100 / 60)}:${String(secPer100 % 60).padStart(2, "0")}`;
}

// STRUCTURE-ONLY: setup seeds the SKELETON, never the content. The soul of the app: it does not prescribe workouts
// ([[eutimea-empty-ghost]], never seed real values). Each choice defines only how many sessions (letters A, B, C…),
// the mode (rotation vs. fixed days) and a default weekday in fixed mode (editable). Sessions are born WITHOUT NAME
// and WITHOUT FOCUS: whoever trains names each one; "push pull A / leg day" is theirs, not the app's (which used to
// guess "Chest/Back/Legs" and even contradicted itself: triceps in chest AND in arms). With no content to localize,
// there is a single catalog.
const emptySessions = (n: number): WorkoutSeedSession[] => Array.from({ length: n }, () => ({ title: "" }));
const fixedDays = (...dows: number[]): WorkoutSeedSession[] => dows.map((d) => ({ title: "", dow: [d] }));

const SEEDS: Record<WorkoutSetupKind, WorkoutSeed> = {
  // gym: the ladder is PURE session COUNT (the letters). No muscle prescribed.
  fullbody: { mode: "fixed", sessions: [{ title: "", dow: [1, 3, 5] }] },
  ab: { mode: "sequence", sessions: emptySessions(2) },
  abc: { mode: "sequence", sessions: emptySessions(3) },
  abcd: { mode: "sequence", sessions: emptySessions(4) },
  abcde: { mode: "sequence", sessions: emptySessions(5) },
  free: { mode: "sequence", sessions: [] },
  // outside the gym: default fixed days (Tue/Thu/Sun), editable; sessions without a name, you name them.
  running: { mode: "fixed", sessions: fixedDays(2, 4, 0) },
  swimming: { mode: "fixed", sessions: fixedDays(2, 4, 0) },
  cycling: { mode: "fixed", sessions: fixedDays(2, 4, 0) },
  team: { mode: "sequence", sessions: emptySessions(2) },
  other: { mode: "sequence", sessions: emptySessions(1) },
};

/**
 * The skeleton of a setup choice: structure only (number of sessions + mode + days). Sessions are born unnamed;
 * whoever trains names each one. Locale no longer matters (there is no content to translate); the parameter stays
 * so as not to break the call, but it is ignored.
 */
export function workoutSeed(kind: WorkoutSetupKind, _locale?: string | null): WorkoutSeed {
  return { ...SEEDS[kind], modality: setupModality(kind) };
}

// CHANGE SPLIT: switch Full body↔AB↔ABC↔ABCD↔ABCDE↔Free WITHOUT recreating the source (N28). Requested: the split
// could only be chosen in the setup of a newly created workout; later, going from AB to ABC forced recreating the
// source and DELETING the old one (losing loads and history). Here the switch becomes a choice INSIDE the source
// and is NON-DESTRUCTIVE: it reuses the same `workoutSeed` by merge, never replace:
//   • INCREASE → brings back the sessions that were collapsed; creates NEW empty sessions only if still missing.
//     Ids, load (item_flags) and history (completion_log) of the returning ones stay INTACT: the app prescribes
//     nothing new, it only reopens what existed.
//   • DECREASE → collapses (hidden=1) the extra sessions beyond the target. NEVER deletes (completion_log is never
//     erased, CONTRACTS §1): they return the same if switched back. The `sequence` rotation and the letters derive
//     from the POSITION of the VISIBLE ones (visibleWorkouts filters hidden), so A→B→C becomes A→B by itself when C
//     is collapsed: no mutable cursor to fix.
//   • FREE → does not touch the sessions; only releases the mode to sequence (no prescribed count).
// The order by `position` decides who survives: the FIRST N stay visible, the rest collapse.

/**
 * Number of sessions a split prescribes (Full body=1 … ABCDE=5). "Free" holds no count → null: the sessions stay as
 * they are (Free only releases the mode to sequence).
 */
export function divisionCount(kind: WorkoutDivision): number | null {
  switch (kind) {
    case "fullbody":
      return 1;
    case "ab":
      return 2;
    case "abc":
      return 3;
    case "abcd":
      return 4;
    case "abcde":
      return 5;
    case "free":
      return null;
  }
}

/**
 * Which rung of the ladder matches the CURRENT state (to mark "· atual" when reopening the ladder). Fixed + 1
 * session = full body; sequence + 2..5 = AB..ABCDE; any other arrangement = Free (no prescribed rung, e.g. fixed
 * with several days, or sequence with 1/6+ sessions).
 */
export function currentDivision(mode: WorkoutMode, visibleCount: number): WorkoutDivision {
  if (mode === "fixed") return visibleCount === 1 ? "fullbody" : "free";
  switch (visibleCount) {
    case 2:
      return "ab";
    case 3:
      return "abc";
    case 4:
      return "abcd";
    case 5:
      return "abcde";
    default:
      return "free";
  }
}

/**
 * The NON-DESTRUCTIVE plan of a split switch: narrow lists that the client applies with the existing mutations
 * (reveal/collapse item + switch the source mode).
 */
export interface DivisionChangePlan {
  /** mode of the target split (fixed for full body; sequence for the rest). */
  mode: WorkoutMode;
  /** ids of COLLAPSED sessions to bring back (restore), in position order. */
  unhide: string[];
  /** ids of VISIBLE sessions to collapse (the extras beyond the target). NEVER deleted. */
  hide: string[];
  /** NEW empty sessions to create (only when there are not enough collapsed sessions to reveal). */
  add: WorkoutSeedSession[];
  /** position (0 = A) of the first session in `add`, for the default name "Treino <letra>". */
  firstAddIndex: number;
  /**
   * weekdays to give to a SURVIVING session that still has no day, when the target split is FIXED (full body only):
   * without this, a session inherited from a sequence mode would have no `dow` and would NEVER show in the fixed
   * week (the source would become "rest" every day). Preserves the rest of the payload (load/focus/exercises): the
   * client merges. Empty when the target is sequence.
   */
  setDow: { id: string; dow: number[] }[];
}

/**
 * Computes the merge to switch a workout split (Full body↔AB↔…↔Free) without recreating the source. PURE and
 * derived from `items` (all sessions, including hidden ones: GET /sources returns the hidden ones precisely for
 * this). See the block above for semantics; proof in tests/workout.test.ts.
 */
export function planDivisionChange(kind: WorkoutDivision, items: SourceItem[]): DivisionChangePlan {
  const seed = workoutSeed(kind);
  const target = divisionCount(kind);
  const sorted = [...items].sort((a, b) => a.position - b.position);

  if (target == null) {
    // Free: the sessions stay as they are; only releases the mode to sequence.
    return { mode: seed.mode, unhide: [], hide: [], add: [], setDow: [], firstAddIndex: sorted.length };
  }

  const survivors = sorted.slice(0, target); // the FIRST N (by position) → visible
  const extras = sorted.slice(target); // beyond N → collapsed
  const unhide = survivors.filter((i) => i.hidden).map((i) => i.id); // reopens the ones that were hidden
  const hide = extras.filter((i) => !i.hidden).map((i) => i.id); // collapses the extra visible ones
  // Creates a new session only for what is still missing after reopening the collapsed ones. Inherits the SHAPE of
  // the seed (e.g. the full body dow); born empty: whoever trains names it (never the app, §empty-ghost).
  const missing = Math.max(0, target - sorted.length);
  const add: WorkoutSeedSession[] = [];
  for (let i = 0; i < missing; i++) add.push(seed.sessions[sorted.length + i] ?? { title: "" });
  const firstAddIndex = sorted.length;
  // FIXED target (full body): a session surviving from a sequence mode has no `dow` and would vanish from the fixed
  // week. Gives it the seed days (editable) WITHOUT touching anything else in the payload. One that already has a
  // day (e.g. came back from a previous full body) keeps ITS day: no overwrite.
  const setDow: { id: string; dow: number[] }[] = [];
  if (seed.mode === "fixed") {
    survivors.forEach((it, i) => {
      if (workoutDows(it).length === 0) {
        const dow = seed.sessions[i]?.dow;
        if (dow && dow.length) setDow.push({ id: it.id, dow });
      }
    });
  }
  return { mode: seed.mode, unhide, hide, add, setDow, firstAddIndex };
}

// ── EXECUTED PLAN (immutable history) ──
// Completing the session records, once per day, what was in the workout plan that day: a `sheet` flag per exercise,
// on the exercise key of the day (`loadKey`). The summary and history of that day then read this snapshot; editing
// or deleting exercises afterwards does not rewrite the past. Same encryption level as the plan (payload.entries)
// and same offline sync as the loads (workout flags). Days completed before this rule have no snapshot: they are
// still read from the current plan.
export const SHEET_FLAG = "sheet";
const FLAG_VALUE_MAX = 256;

export interface ExecutedEntry {
  id: string;
  order: number;
  name: string;
  sets: number;
  repMin?: number;
  repMax?: number;
  unit?: string;
}

/** The value of an exercise's `sheet` flag (fits in the schema's 256: the name shrinks if needed). */
export function encodeExecutedEntry(entry: WorkoutEntry, order: number): string {
  const base = {
    o: order,
    s: entry.sets,
    ...(entry.repMin != null ? { a: entry.repMin } : {}),
    ...(entry.repMax != null ? { b: entry.repMax } : {}),
    ...(entry.unit ? { u: entry.unit.slice(0, 12) } : {}),
  };
  let name = entry.name;
  let value = JSON.stringify({ ...base, n: name });
  while (value.length > FLAG_VALUE_MAX && name.length > 0) {
    name = name.slice(0, Math.max(0, name.length - (value.length - FLAG_VALUE_MAX) - 1));
    value = JSON.stringify({ ...base, n: name });
  }
  return value;
}

/** The executed plan of a session on a day, read from the flags; null when the day has no snapshot. */
export function executedSheet(
  sourceId: string,
  occ: string,
  sessionId: string,
  flags: Map<string, Map<string, string | null>> | undefined,
): ExecutedEntry[] | null {
  if (!flags) return null;
  const prefix = `${sourceId}|${occ}|${sessionId}:`;
  const out: ExecutedEntry[] = [];
  for (const [key, inner] of flags) {
    if (!key.startsWith(prefix)) continue;
    const exId = key.slice(prefix.length);
    if (!exId || exId.includes(":")) continue; // set key, not exercise key
    const raw = inner.get(SHEET_FLAG);
    if (!raw) continue;
    try {
      const v = JSON.parse(raw) as { o?: unknown; n?: unknown; s?: unknown; a?: unknown; b?: unknown; u?: unknown };
      if (typeof v.n !== "string" || typeof v.s !== "number") continue;
      out.push({
        id: exId,
        order: typeof v.o === "number" ? v.o : out.length,
        name: v.n,
        sets: v.s,
        ...(typeof v.a === "number" ? { repMin: v.a } : {}),
        ...(typeof v.b === "number" ? { repMax: v.b } : {}),
        ...(typeof v.u === "string" ? { unit: v.u } : {}),
      });
    } catch {
      /* corrupted value: ignores only this exercise */
    }
  }
  return out.length ? out.sort((x, y) => x.order - y.order) : null;
}
