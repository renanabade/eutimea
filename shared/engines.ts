// shared/engines.ts: getItemsForDate per source ENGINE (ARCHITECTURE §5–6, CONTRACTS §1).
//
// Today is a MIRROR: for each non-hidden source, the engine recomputes which items appear today and
// returns the CANONICAL KEY of each (shared/keys.ts): checking is by key, never by local
// state. Kinds with no "item of the day" (reading_list, note, picker, calendar, timetable)
// return []; the timetable is read separately as information, never as a checkable row.

import type { Source, SourceItem } from "./types";
import type { OccurrenceGranularity } from "./occurrence";
import { occurrenceKey, isoDate } from "./occurrence";
import { sourceKey } from "./keys";
import { activePlannerPeriod, disciplineInPeriod, readDisciplinePeriods } from "./plannerConfig";
import { pausedOn } from "./routinePause";
import { taskCompletionKey, taskRecurrence, taskRecursOn } from "./taskRecurrence";

/** Rhythm period of the day: loose, with NO clock time (CONTRACTS/ARCHITECTURE §6: anti-schedule). */
export type Moment = "manha" | "tarde" | "noite";
export const MOMENTS: Moment[] = ["manha", "tarde", "noite"];

/** A crossable row that Today renders (already with the completion key ready). */
export interface TodayLine {
  source_key: string;
  item_id: string;
  title: string; // user data, verbatim
  moment?: Moment | null; // Rhythm only; null = no period set
  time?: string | null; // Rhythm: optional TIME ("HH:MM" note), NEVER scheduling; the Calendar does that
}

/** Effective granularity: the config's, with a fallback by kind (CONTRACTS §3). */
export function granularityOf(source: Source): OccurrenceGranularity | null {
  const explicit = source.config.occurrence_granularity;
  if (explicit) return explicit;
  switch (source.type) {
    case "list":
    case "cycle":
    case "planner":
    case "workout":
      return "date"; // workout checks by day (the "session"); see shared/workout.ts
    case "rhythm":
      return "week";
    case "reading_list":
    case "shopping":
      return "identity"; // shopping: "in the cart" is per item and persistent, NEVER reset by date
    case "tasks":
      // Default rule for old tasks. Recurring series opt into a per-item date key,
      // without changing the granularity of the whole source or migrating existing items.
      return "identity";
    default:
      return null; // picker, note, calendar and timetable do not enter Today by key
  }
}

const visible = (items: SourceItem[]) => items.filter((i) => !i.hidden).sort((a, b) => a.position - b.position);

/** Is it really "HH:MM"? Anything else (garbage, empty, absent) counts as NO time. */
const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export function rhythmTime(v: unknown): string {
  return typeof v === "string" && HHMM_RE.test(v) ? v : "";
}

/**
 * Which period of the day an "HH:MM" time belongs to: the SAME scale as the Calendar (eventPeriod, in
 * src/features/today/day.ts): before noon morning, before 18h afternoon, otherwise evening.
 *
 * It serves to SUGGEST the period when the person notes a time, never to impose it: one could choose
 * "morning" and note 21:00, and the two pieces of information clashed on the same row (2026-08-05).
 * The manual choice still wins: this only fills what is empty and, when it disagrees,
 * quietly offers the swap.
 */
export function momentOfTime(hhmm: unknown): Moment | null {
  const t = rhythmTime(hhmm);
  if (!t) return null;
  const h = Number(t.slice(0, 2));
  if (h < 12) return "manha";
  if (h < 18) return "tarde";
  return "noite";
}

/** Position of the period on the day's scale. No period (or garbage) goes last: "whenever". */
const MOMENT_RANK: Record<string, number> = { manha: 0, tarde: 1, noite: 2 };
function momentRank(moment: unknown): number {
  return typeof moment === "string" && moment in MOMENT_RANK ? MOMENT_RANK[moment]! : 3;
}

/**
 * THE RHYTHM ORDER, a single one for the whole app: **period → time ASC → position**.
 *
 *   1. morning < afternoon < evening < no period. The period is the primary structure and is NEVER flattened:
 *      sorting everything by time would mix the three columns into one line.
 *   2. within a period, those with a noted time come first, in ascending order;
 *   3. those without come after those with one;
 *   4. tie → the sort is stable and the list already arrives ordered by `position`, so the manual order
 *      the person chose is preserved for free.
 *
 * It does NOT turn the Rhythm into a calendar: the time remains an optional NOTE (ARCHITECTURE §1,
 * routine without fixed times) and whoever notes nothing does not lose the place they chose.
 *
 * Why the period is included here: Today already sorted by time (2026-08-05, "8h and 10h created
 * out of order read 10h before 8h"), but the Rhythm PAGE sorted only by `position`: the two
 * screens showed the same week in different orders, and the matrix could read 22:00 above 07:00.
 * The comparator lives here, in shared/, precisely so there is no second scale.
 */
export function compareRhythmOrder(
  a: { moment?: unknown; time?: unknown },
  b: { moment?: unknown; time?: unknown },
): number {
  const ra = momentRank(a.moment);
  const rb = momentRank(b.moment);
  if (ra !== rb) return ra - rb;

  const ta = rhythmTime(a.time);
  const tb = rhythmTime(b.time);
  if (ta && tb && ta !== tb) return ta < tb ? -1 : 1;
  if (ta && !tb) return -1;
  if (!ta && tb) return 1;
  return 0; // tie: the stable sort preserves the manual order (position)
}

/**
 * Does `payload.dow` fall on this weekday?
 *
 * ONE rule for the whole app (Rhythm AND cycle): the list `[1,3,5]` is "Mon/Wed/Fri" in a single task;
 * the scalar `1` is the legacy format (the cycle form saved one day); absent/empty = every day.
 *
 * Previously the cycle (Home) only compared scalars: "sweep Mon/Wed/Fri" required creating "sweep" 3 times, and
 * the user fled to the Rhythm, which already accepted a list. The Home matrix (H3) already drew 1 task × 7
 * days: the screen promised what the engine did not deliver.
 */
export function hitsDow(d: unknown, dow: number): boolean {
  if (d == null || d === "") return true; // no days = every day
  if (Array.isArray(d)) return d.length === 0 || d.map(Number).includes(dow); // empty list likewise
  return Number(d) === dow;
}

/**
 * Items of ONE source that appear on the given date, already with source_key.
 * `items` must contain only that source's items.
 */
export function getItemsForDate(source: Source, items: SourceItem[], date: Date): TodayLine[] {
  if (source.hidden || pausedOn(source, isoDate(date))) return [];

  switch (source.type) {
    // Day's tasks: each item appears today; key by (date, item) → daily reset.
    case "list": {
      const occ = occurrenceKey("date", { date });
      // One-off item (payload.day) is valid only on its own day: at midnight it leaves the screen, without deleting
      // data.
      const day = isoDate(date);
      return visible(items)
        .filter((it) => typeof it.payload?.day !== "string" || it.payload.day === day)
        .map((it) => ({
          item_id: it.id,
          title: it.title,
          source_key: sourceKey(source.id, occ, it.id),
        }));
    }

    // Weekly Rhythm: THE DAY HAS IDENTITY (firelink DNA: getRotinaForDate = plan[dow]).
    // Each item belongs to weekdays via payload.dow (array 0=Sun..6=Sat; ABSENT = every
    // day; single number = legacy kind "weekday", which is now checkable). Key by (week+dow,
    // item) → each day's check persists the whole week (auditing what was not done) and resets
    // every Monday. payload.moment (morning/afternoon/evening) groups on Today, never a clock time.
    // Anchors (kind "anchor") remain a fixed reference: they do not become checkboxes.
    case "rhythm": {
      const dow = date.getDay();
      const occ = occurrenceKey("week", { date, dow });
      return (
        visible(items)
          .filter((it) => it.kind !== "anchor")
          .filter((it) => hitsDow(it.payload.dow, dow))
          .map((it) => {
            const raw = it.payload.moment;
            const moment = MOMENTS.includes(raw as Moment) ? (raw as Moment) : null;
            const time = rhythmTime(it.payload.time) || null;
            return {
              item_id: it.id,
              title: it.title,
              source_key: sourceKey(source.id, occ, it.id),
              moment,
              time,
            };
          })
          // period → time → position, the SAME scale as the Rhythm page (compareRhythmOrder)
          .sort(compareRhythmOrder)
      );
    }

    // Cycle (cycle): weekly routine that CYCLES over N weeks (default 4). Each item has payload.dow
    // (0=Sun..6=Sat) and a recurrence. payload.cycle accepts one legacy week OR several explicit
    // weeks; when empty, payload.freq defines a CONTINUOUS interval on the timeline.
    // The interval never depends on the cycle length: biweekly is always 2 weeks and the old
    // "mensal" key means 4 weeks. This avoids 8→8 and the 13→1 break in odd cycles.
    // "diaria"/"semanal" appear every week. Key by (date, item) → check per day.
    case "cycle": {
      const weeks = Math.max(1, Number(source.config.cycle_weeks ?? 4));
      const epochIso = typeof source.config.epoch === "string" ? source.config.epoch : CYCLE_EPOCH;
      const dow = date.getDay();
      const cycle = cycleOfDate(date, epochIso, weeks);
      const occ = occurrenceKey("date", { date });
      return visible(items)
        .filter((it) => {
          const freq = typeof it.payload.freq === "string" ? it.payload.freq : "semanal";
          // "Diária" appears on all 7 days: it IGNORES the dow filter (before, it fell on a single
          // day, like "semanal", and "take medicine · Diária" became a one-day task). The others
          // (weekly/biweekly/monthly) fall on the item's days, which can now be SEVERAL
          // (hitsDow: "sweep Mon/Wed/Fri" is ONE task, not three). freq still decides the
          // WEEKS; the day decides the DAYS.
          if (freq !== "diaria" && !hitsDow(it.payload.dow, dow)) return false;
          const explicitWeeks = cycleWeeksOf(it.payload.cycle, weeks);
          // Explicit weeks win (compat: the old format was a single number).
          if (explicitWeeks.length > 0) return explicitWeeks.includes(cycle);
          // No explicit week: the interval is absolute and does not restart at the cycle boundary.
          const weekIndex = weeksSinceEpoch(date, epochIso);
          if (freq === "quinzenal") return positiveMod(weekIndex, 2) === 0;
          if (freq === "mensal") return positiveMod(weekIndex, 4) === 0;
          return true; // daily/weekly: every week
        })
        .map((it) => ({
          item_id: it.id,
          title: it.title,
          source_key: sourceKey(source.id, occ, it.id),
        }));
    }

    // Planner: items pinned to a concrete DATE (payload.date 'YYYY-MM-DD'); they appear only that day.
    // Key by (date, item) → check on that day. Subject/color/due date are display decoration.
    case "planner": {
      const today = isoDate(date);
      const occ = occurrenceKey("date", { date });
      // Semesters: only the subjects of the current term reach Today.
      const period = activePlannerPeriod(source.config, today);
      const outside = new Set(
        readDisciplinePeriods(source.config)
          .filter((d) => !disciplineInPeriod(d, period))
          .map((d) => d.key),
      );
      return visible(items)
        .filter((it) => it.payload.date === today && !outside.has(String(it.payload.discipline ?? "")))
        .map((it) => ({
          item_id: it.id,
          title: it.title,
          source_key: sourceKey(source.id, occ, it.id),
        }));
    }

    // Regular tasks: stable key per item. Recurring series: key by occurrence date,
    // keeping the item's identity as a series and the history of each completion separately.
    // Returns only the ACTIVE ones (absent state = "active"); archived/trash do not make up the day.
    // Today shows the OPEN ones (it filters those already done via doneKeys at render time).
    //
    // OPTIONAL DATE (2026-07-29, `payload.date` 'YYYY-MM-DD'): a task dated for next week
    // LEAVES today until the day arrives. It was the missing verb, and the reason the Today card dumped
    // the whole board and cut it at an arbitrary cap. Without a date it still shows (the board is the home
    // of what has no set day): nothing disappears for existing users. Today's date or earlier comes
    // FIRST, in date order: whoever set a day gets ahead of whoever set none.
    // There is no "overdue": yesterday's date is just a date that already passed, and it stays here.
    case "tasks": {
      const todayIso = isoDate(date);
      const dateOf = (it: SourceItem) => (typeof it.payload.date === "string" ? it.payload.date : "");
      const deadlineReached = (it: SourceItem) =>
        typeof it.payload.deadline === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(it.payload.deadline) &&
        it.payload.deadline <= todayIso;
      // "For later" (payload.later) leaves Today until the person brings it back; pinned on Today wins.
      return (
        visible(items)
          .filter((it) => (it.payload.state ?? "active") === "active")
          // A deadline (payload.deadline) that has arrived brings the task to Today, even with "when to do"
          // further ahead or left for later: the deadline does not wait.
          .filter((it) => it.payload.later !== true || it.payload.today === true || deadlineReached(it))
          .filter((it) => {
            if (taskRecurrence(it.payload)) return taskRecursOn(it.payload, todayIso);
            const d = dateOf(it);
            return !d || d <= todayIso || deadlineReached(it);
          })
          .sort((a, b) => {
            const da = dateOf(a),
              db = dateOf(b);
            if (da && db) return da < db ? -1 : da > db ? 1 : 0;
            if (da) return -1;
            if (db) return 1;
            return 0; // no date on either side: board order (stable sort)
          })
          .map((it) => ({
            item_id: it.id,
            title: it.title,
            source_key: taskCompletionKey(source.id, it.id, it.payload, todayIso),
          }))
      );
    }

    // No keyed item-of-the-day THROUGH HERE: browsable, but they enter Today by their own path.
    // - calendar: its rows live in agenda_events (not in source_items).
    // - workout: the "next" of the rotation depends on completion_log (shared/workout.ts), which this
    //   pure engine does not receive; Today treats it as a special case, like calendar/reading_list.
    // - shopping: persistent list (identity); Today treats it as a special case (card with the
    //   total), rendering price/quantity that this simple crossing-out engine does not carry.
    default:
      return [];
  }
}

/** Cycle epoch (a MONDAY) when the source does not define `config.epoch`. 2024-01-01 is a Monday. */
export const CYCLE_EPOCH = "2024-01-01";

/** ISO ('YYYY-MM-DD') of the Monday of `date`'s week (local). */
export function mondayIso(date: Date): string {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); // 0=Sun → back 6; 1=Mon → back 0
  return isoDate(d);
}

/** Cycle week (1..weeks) that `date` falls in, counted in whole weeks since `epochIso`. */
export function cycleOfDate(date: Date, epochIso: string, weeks: number): number {
  const wk = weeksSinceEpoch(date, epochIso);
  return (((wk % weeks) + weeks) % weeks) + 1;
}

/** Normalizes the manual week selection. Accepts the legacy number and the new list, without migrating data. */
export function cycleWeeksOf(value: unknown, cycleLength: number): number[] {
  const raw = Array.isArray(value) ? value : value == null || value === "" ? [] : [value];
  return [...new Set(raw.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= cycleLength))].sort(
    (a, b) => a - b,
  );
}

/** Integer index of the week on the source timeline; zero is the epoch week. */
function weeksSinceEpoch(date: Date, epochIso: string): number {
  return Math.floor(daysBetweenIso(epochIso, mondayIso(date)) / 7);
}

const positiveMod = (value: number, divisor: number): number => ((value % divisor) + divisor) % divisor;

/** Whole days between two ISO dates ('YYYY-MM-DD'), in local time (noon, DST-free). */
function daysBetweenIso(aIso: string, bIso: string): number {
  const MS = 86_400_000;
  const [ay, am, ad] = aIso.split("-").map(Number);
  const [by, bm, bd] = bIso.split("-").map(Number);
  const a = new Date(ay!, (am ?? 1) - 1, ad ?? 1, 12, 0, 0, 0).getTime();
  const b = new Date(by!, (bm ?? 1) - 1, bd ?? 1, 12, 0, 0, 0).getTime();
  return Math.round((b - a) / MS);
}

/** True if the source contributes any card to Today on the given date. */
export function appearsToday(source: Source, items: SourceItem[], date: Date): boolean {
  return getItemsForDate(source, items, date).length > 0;
}

export interface BehindLine {
  source_id: string;
  item_id: string;
  title: string;
  date: string;
  source_key: string;
}

/**
 * "Ficou para trás": tasks with a past due date and Studies activities from past days (up to
 *  `windowDays`, current term only). Rhythm, lists and Home are deliberately left out: they are
 *  routine that starts over, and piling up what passed would become nagging. The screen filters out what is done.
 */
export function behindCandidates(source: Source, items: SourceItem[], date: Date, windowDays = 30): BehindLine[] {
  if (source.hidden || pausedOn(source, isoDate(date))) return [];
  const today = isoDate(date);
  const oldest = isoDate(new Date(date.getFullYear(), date.getMonth(), date.getDate() - windowDays));
  const dateOf = (it: SourceItem) => (typeof it.payload.date === "string" ? it.payload.date : "");
  if (source.type === "tasks") {
    return (
      visible(items)
        // Pinned on Today stays in the day block, not in "Ficou para trás", until completed or unpinned.
        .filter(
          (it) =>
            (it.payload.state ?? "active") === "active" &&
            it.payload.today !== true &&
            it.payload.later !== true &&
            !taskRecurrence(it.payload) &&
            dateOf(it) !== "" &&
            dateOf(it) < today,
        )
        .map((it) => ({
          source_id: source.id,
          item_id: it.id,
          title: it.title,
          date: dateOf(it),
          source_key: taskCompletionKey(source.id, it.id, it.payload, today),
        }))
    );
  }
  if (source.type === "planner") {
    const period = activePlannerPeriod(source.config, today);
    const outside = new Set(
      readDisciplinePeriods(source.config)
        .filter((d) => !disciplineInPeriod(d, period))
        .map((d) => d.key),
    );
    return visible(items)
      .filter((it) => {
        const d = dateOf(it);
        return (
          d !== "" &&
          d < today &&
          d >= oldest &&
          !pausedOn(source, d) &&
          !outside.has(String(it.payload.discipline ?? ""))
        );
      })
      .map((it) => ({
        source_id: source.id,
        item_id: it.id,
        title: it.title,
        date: dateOf(it),
        source_key: sourceKey(source.id, dateOf(it), it.id),
      }));
  }
  return [];
}

/** Date of an item still to come: `date` is the day of the exam, assignment or deadline. */
export type ComingLine = BehindLine;

/**
 * "Próximos dias": Studies exams and assignments and tasks with a deadline, from tomorrow up to `windowDays`.
 *  Reviews, classes and tasks with only "when to do" are left out: they have their own day and would fill up
 *  Today. The subject's term is that of the exam date. The screen filters out what is done.
 */
export function comingCandidates(source: Source, items: SourceItem[], date: Date, windowDays = 14): ComingLine[] {
  if (source.hidden) return [];
  const today = isoDate(date);
  const last = isoDate(new Date(date.getFullYear(), date.getMonth(), date.getDate() + windowDays));
  const inWindow = (value: unknown): value is string =>
    typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && value > today && value <= last;
  if (source.type === "tasks") {
    return visible(items).flatMap((it) => {
      const deadline = it.payload.deadline;
      if ((it.payload.state ?? "active") !== "active" || taskRecurrence(it.payload) || !inWindow(deadline)) return [];
      return [
        {
          source_id: source.id,
          item_id: it.id,
          title: it.title,
          date: deadline,
          source_key: taskCompletionKey(source.id, it.id, it.payload, today),
        },
      ];
    });
  }
  if (source.type === "planner") {
    const disciplines = readDisciplinePeriods(source.config);
    return visible(items).flatMap((it) => {
      const day = it.payload.date;
      if (!it.payload.exam || !inWindow(day) || pausedOn(source, day)) return [];
      const discipline = disciplines.find((d) => d.key === it.payload.discipline);
      if (discipline && !disciplineInPeriod(discipline, activePlannerPeriod(source.config, day))) return [];
      return [
        {
          source_id: source.id,
          item_id: it.id,
          title: it.title,
          date: day,
          source_key: sourceKey(source.id, day, it.id),
        },
      ];
    });
  }
  return [];
}
