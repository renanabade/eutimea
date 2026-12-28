import type { Moment } from "../../shared/engines";

export type ReadHorizon = "today" | "tomorrow" | "this_week" | "next_7" | "next_30";

export type AvailabilityRequest = {
  horizon: ReadHorizon;
  duration_minutes?: number;
  subject?: string;
  preferred_period?: Moment;
};

export type AvailabilityInterval = {
  start: string;
  end: string;
  kind: string;
  title: string;
};

export type AvailabilityTemporalPoint = {
  at: string;
  kind: string;
  title: string;
};

export type AvailabilitySoftLoad = {
  period?: Moment;
  kind: string;
  title: string;
};

export type AvailabilityPreference = {
  period: Moment;
  subject: string;
};

export type AvailabilityContext = {
  kind: string;
  title: string;
  at?: string;
};

export type AvailabilityWindow = { start: string; end: string; minutes: number };

export type StudyBlockRequest = { title: string; duration_minutes: number };
export type StudyBlockPlacement = { title: string; start: string; end: string };
export type PomodoroPhase = { kind: "focus" | "break"; start: string; end: string };

export function pomodoroPhases(
  start: string,
  cycles: number,
  focusMinutes: number,
  shortBreakMinutes: number,
): PomodoroPhase[] {
  const phases: PomodoroPhase[] = [];
  let cursor = timeToMinutes(start);
  for (let index = 0; index < cycles; index++) {
    phases.push({ kind: "focus", start: minutesToTime(cursor), end: minutesToTime(cursor + focusMinutes) });
    cursor += focusMinutes;
    if (index < cycles - 1) {
      phases.push({ kind: "break", start: minutesToTime(cursor), end: minutesToTime(cursor + shortBreakMinutes) });
      cursor += shortBreakMinutes;
    }
  }
  return phases;
}

/** Schedules the blocks as a set: each block consumes a window, and so does the break. */
export function scheduleStudyBlocks(
  days: readonly { date: string; free_windows: AvailabilityWindow[] }[],
  blocks: readonly StudyBlockRequest[],
  breakMinutes: number,
  startAfter?: string,
): Array<{ date: string; blocks: StudyBlockPlacement[] }> {
  const candidates: Array<{ date: string; blocks: StudyBlockPlacement[] }> = [];
  for (const day of days) {
    const placed: StudyBlockPlacement[] = [];
    let cursor = startAfter ? timeToMinutes(startAfter) : 0;
    for (const block of blocks) {
      const window = day.free_windows
        .map((entry) => ({
          start: Math.max(cursor, timeToMinutes(entry.start)),
          end: timeToMinutes(entry.end),
        }))
        .find((entry) => entry.start + block.duration_minutes <= entry.end);
      if (!window) break;
      const end = window.start + block.duration_minutes;
      placed.push({ title: block.title, start: minutesToTime(window.start), end: minutesToTime(end) });
      cursor = end + breakMinutes;
    }
    if (placed.length === blocks.length) candidates.push({ date: day.date, blocks: placed });
    if (candidates.length >= 3) break;
  }
  return candidates;
}

export type AvailabilityCandidate = {
  free_window: AvailabilityWindow;
  suggested_start: string;
  suggested_end?: string;
  requested_duration_minutes?: number;
  reasons: string[];
};

export type AvailabilityDayInput = {
  date: string;
  bounds: { start: string; end: string };
  hard_busy: AvailabilityInterval[];
  temporal_points: AvailabilityTemporalPoint[];
  soft_load: AvailabilitySoftLoad[];
  preferences: AvailabilityPreference[];
  day_context: AvailabilityContext[];
};

export type AvailabilityDay = AvailabilityDayInput & {
  free_windows: AvailabilityWindow[];
  candidates: AvailabilityCandidate[];
};

const PERIOD_BOUNDS: Record<Moment, { start: string; end: string }> = {
  manha: { start: "07:00", end: "12:00" },
  tarde: { start: "12:00", end: "18:00" },
  noite: { start: "18:00", end: "22:00" },
};

function timeToMinutes(value: string): number {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return Number.NaN;
  return Number(match[1]) * 60 + Number(match[2]);
}

function minutesToTime(value: number): string {
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}

function parseDurationMinutes(message: string): number | undefined {
  const normalized = message.toLocaleLowerCase("pt-BR");
  const hours = /(?:^|\s)(\d{1,2})(?:\s*)(?:h|hora|horas)(?![\p{L}])/u.exec(normalized);
  const minutes = /(?:^|\s)(\d{1,3})(?:\s*)(?:min|minuto|minutos)(?![\p{L}])/u.exec(normalized);
  const total = (hours ? Number(hours[1]) * 60 : 0) + (minutes ? Number(minutes[1]) : 0);
  return total > 0 && total <= 900 ? total : undefined;
}

function parseHorizon(message: string): ReadHorizon {
  const normalized = message.toLocaleLowerCase("pt-BR");
  if (/(?<![\p{L}])amanh[ãa](?![\p{L}])/u.test(normalized)) return "tomorrow";
  if (/(?<![\p{L}])hoje(?![\p{L}])/u.test(normalized)) return "today";
  if (/30\s+dias|(?<![\p{L}])m[êe]s(?![\p{L}])/u.test(normalized)) return "next_30";
  if (/(?<![\p{L}])semana(?![\p{L}])/u.test(normalized)) return "this_week";
  return "next_7";
}

function parsePreferredPeriod(message: string): Moment | undefined {
  const normalized = message.toLocaleLowerCase("pt-BR");
  if (/(?<![\p{L}])manh[ãa](?![\p{L}])/u.test(normalized)) return "manha";
  if (/(?<![\p{L}])tarde(?![\p{L}])/u.test(normalized)) return "tarde";
  if (/(?<![\p{L}])noite(?![\p{L}])/u.test(normalized)) return "noite";
  return undefined;
}

export function normalizeAvailabilityRequest(message: string): AvailabilityRequest {
  const duration = parseDurationMinutes(message);
  const preferredPeriod = parsePreferredPeriod(message);
  return {
    horizon: parseHorizon(message),
    ...(duration ? { duration_minutes: duration } : {}),
    ...(preferredPeriod ? { preferred_period: preferredPeriod } : {}),
  };
}

function subtractIntervals(
  bounds: { start: string; end: string },
  hardBusy: AvailabilityInterval[],
): AvailabilityWindow[] {
  const lower = timeToMinutes(bounds.start);
  const upper = timeToMinutes(bounds.end);
  const intervals = hardBusy
    .map((entry) => ({
      start: Math.max(lower, timeToMinutes(entry.start)),
      end: Math.min(upper, timeToMinutes(entry.end)),
    }))
    .filter((entry) => Number.isFinite(entry.start) && Number.isFinite(entry.end) && entry.end > entry.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const merged: Array<{ start: number; end: number }> = [];
  for (const interval of intervals) {
    const previous = merged[merged.length - 1];
    if (previous && interval.start <= previous.end) previous.end = Math.max(previous.end, interval.end);
    else merged.push({ ...interval });
  }

  const windows: AvailabilityWindow[] = [];
  let cursor = lower;
  for (const interval of merged) {
    if (interval.start > cursor) {
      windows.push({
        start: minutesToTime(cursor),
        end: minutesToTime(interval.start),
        minutes: interval.start - cursor,
      });
    }
    cursor = Math.max(cursor, interval.end);
  }
  if (cursor < upper)
    windows.push({ start: minutesToTime(cursor), end: minutesToTime(upper), minutes: upper - cursor });
  return windows;
}

function preferredPeriod(input: AvailabilityDayInput, request: AvailabilityRequest): Moment | undefined {
  return request.preferred_period ?? input.preferences[0]?.period;
}

function overlapsPeriod(window: AvailabilityWindow, period: Moment | undefined): boolean {
  if (!period) return false;
  const bounds = PERIOD_BOUNDS[period];
  return (
    timeToMinutes(window.start) < timeToMinutes(bounds.end) && timeToMinutes(window.end) > timeToMinutes(bounds.start)
  );
}

function softLoadCount(window: AvailabilityWindow, softLoad: AvailabilitySoftLoad[]): number {
  return softLoad.filter((entry) => entry.period && overlapsPeriod(window, entry.period)).length;
}

function chooseSuggestedStart(
  window: AvailabilityWindow,
  input: AvailabilityDayInput,
  request: AvailabilityRequest,
): number | null {
  const duration = request.duration_minutes ?? 0;
  const windowStart = timeToMinutes(window.start);
  const latestStart = timeToMinutes(window.end) - duration;
  const period = preferredPeriod(input, request);
  let start = windowStart;
  if (period && overlapsPeriod(window, period)) {
    start = Math.max(start, timeToMinutes(PERIOD_BOUNDS[period].start));
  }
  const forbidden = new Set(input.temporal_points.map((entry) => timeToMinutes(entry.at)));
  while (forbidden.has(start) && start <= latestStart) start += 15;
  return start <= latestStart ? start : null;
}

export function calculateAvailabilityDay(input: AvailabilityDayInput, request: AvailabilityRequest): AvailabilityDay {
  const freeWindows = subtractIntervals(input.bounds, input.hard_busy);
  const eligible = request.duration_minutes
    ? freeWindows.filter((window) => window.minutes >= request.duration_minutes!)
    : freeWindows;
  const period = preferredPeriod(input, request);
  const ranked = [...eligible].sort((a, b) => {
    const preference = Number(overlapsPeriod(b, period)) - Number(overlapsPeriod(a, period));
    if (preference !== 0) return preference;
    const load = softLoadCount(a, input.soft_load) - softLoadCount(b, input.soft_load);
    return load || b.minutes - a.minutes || a.start.localeCompare(b.start);
  });
  const candidates = ranked.flatMap((window): AvailabilityCandidate[] => {
    const start = chooseSuggestedStart(window, input, request);
    if (start === null) return [];
    const duration = request.duration_minutes;
    return [
      {
        free_window: window,
        suggested_start: minutesToTime(start),
        ...(duration
          ? {
              suggested_end: minutesToTime(start + duration),
              requested_duration_minutes: duration,
            }
          : {}),
        reasons: [
          ...(period && overlapsPeriod(window, period) ? [`matches_${period}`] : []),
          ...(softLoadCount(window, input.soft_load) === 0 ? ["low_soft_load"] : []),
        ],
      },
    ];
  });
  return { ...input, free_windows: freeWindows, candidates };
}

// --- Where a HABIT fits ---
// A habit is not an appointment: it repeats by WEEKDAY and PERIOD, with no set time (that is the Rhythm contract).
// Asking "where do I fit running?" and getting "Friday, 07:00–08:00" is answering in the wrong shape: the time was
// made up, and the person will write it into Calendar instead of Rhythm. That is why the aggregation below exists
// separately from the best-time candidates: same occupancy, same arithmetic, different question.

/**
 * The minimum the aggregation uses. Asking for a whole `AvailabilityDay` would force the caller to load `bounds`
 * and `candidates` just to satisfy the type, and neither goes into this count.
 */
export type HabitPlacementDay = Pick<AvailabilityDay, "date" | "hard_busy" | "soft_load" | "free_windows">;

export type HabitPeriodLoad = {
  weekday: number;
  period: Moment;
  /** How many occurrences of that weekday went into the count (the horizon may bring two). */
  days_sampled: number;
  /** WORST case of the sampled occurrences: a weekday is only free if it is always free. */
  free_minutes: number;
  /** Fixed classes and calendar events falling in the period: what actually prevents. */
  fixed: string[];
  /** What the person has already committed to doing in that period (Rhythm). It does not prevent: it weighs. */
  rhythm: string[];
};

function periodOverlapMinutes(window: AvailabilityWindow, period: Moment): number {
  const bounds = PERIOD_BOUNDS[period];
  const start = Math.max(timeToMinutes(window.start), timeToMinutes(bounds.start));
  const end = Math.min(timeToMinutes(window.end), timeToMinutes(bounds.end));
  return end > start ? end - start : 0;
}

function intervalTouchesPeriod(entry: { start: string; end: string }, period: Moment): boolean {
  const bounds = PERIOD_BOUNDS[period];
  return (
    timeToMinutes(entry.start) < timeToMinutes(bounds.end) && timeToMinutes(entry.end) > timeToMinutes(bounds.start)
  );
}

const PERIODS: Moment[] = ["manha", "tarde", "noite"];

/**
 * Week occupancy in 21 cells (7 days × 3 periods). Deterministic: the model receives this ready and only chooses
 * among the cells, which already come sorted.
 */
export function summarizeHabitPlacement(days: readonly HabitPlacementDay[]): HabitPeriodLoad[] {
  const cells = new Map<string, HabitPeriodLoad>();
  for (const day of days) {
    const weekday = new Date(`${day.date}T12:00:00Z`).getUTCDay();
    for (const period of PERIODS) {
      const key = `${weekday}:${period}`;
      const free = day.free_windows.reduce((total, window) => total + periodOverlapMinutes(window, period), 0);
      const fixed = day.hard_busy.filter((entry) => intervalTouchesPeriod(entry, period)).map((entry) => entry.title);
      const rhythm = day.soft_load.filter((entry) => entry.period === period).map((entry) => entry.title);
      const existing = cells.get(key);
      if (!existing) {
        cells.set(key, { weekday, period, days_sampled: 1, free_minutes: free, fixed, rhythm });
        continue;
      }
      existing.days_sampled += 1;
      existing.free_minutes = Math.min(existing.free_minutes, free);
      for (const title of fixed) if (!existing.fixed.includes(title)) existing.fixed.push(title);
      for (const title of rhythm) if (!existing.rhythm.includes(title)) existing.rhythm.push(title);
    }
  }
  return [...cells.values()];
}

/**
 * The best cells, with an explicit bar, because choosing on one's own is the job.
 *
 *  1. what NOTHING blocks first (class, event);
 *  2. then the period they have not yet promised to something else;
 *  3. then the DAY they have not yet loaded: running Monday afternoon when the gym is Monday evening is stacking
 *     two things on the same day, and that is how a new habit dies;
 *  4. only then the window size.
 *
 *  And the chosen days are SPACED OUT. A habit needs days, not three suggestions glued together:
 *  Sunday/Monday/Tuesday is a single recommendation repeated three times. When spacing is impossible, the second
 *  pass accepts what is left: better an adjacent day than one suggestion fewer.
 */
export function rankHabitPlacement(cells: HabitPeriodLoad[], limit = 3): HabitPeriodLoad[] {
  const dayLoad = new Map<number, number>();
  for (const cell of cells) dayLoad.set(cell.weekday, (dayLoad.get(cell.weekday) ?? 0) + cell.rhythm.length);
  const ranked = [...cells]
    .filter((cell) => cell.free_minutes >= 30)
    .sort(
      (a, b) =>
        a.fixed.length - b.fixed.length ||
        a.rhythm.length - b.rhythm.length ||
        (dayLoad.get(a.weekday) ?? 0) - (dayLoad.get(b.weekday) ?? 0) ||
        b.free_minutes - a.free_minutes ||
        a.weekday - b.weekday ||
        PERIODS.indexOf(a.period) - PERIODS.indexOf(b.period),
    );
  const chosen: HabitPeriodLoad[] = [];
  const adjacent = (weekday: number) =>
    chosen.some(
      (entry) =>
        entry.weekday === weekday || (entry.weekday + 1) % 7 === weekday || (weekday + 1) % 7 === entry.weekday,
    );
  for (const cell of ranked) {
    if (chosen.length >= limit) break;
    if (adjacent(cell.weekday)) continue;
    chosen.push(cell);
  }
  for (const cell of ranked) {
    if (chosen.length >= limit) break;
    if (chosen.some((entry) => entry.weekday === cell.weekday)) continue;
    chosen.push(cell);
  }
  return chosen.sort((a, b) => a.weekday - b.weekday);
}
